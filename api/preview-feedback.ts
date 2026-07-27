import Anthropic from '@anthropic-ai/sdk';
import { authoritativeRole } from '../lib/auth.js';
import { withHandler } from '../lib/with-handler.js';
import { checkAndLogRateLimit } from '../lib/rate-limit.js';
import { captureError } from '../lib/sentry.js';
import {
  generateQuestionFeedback,
} from '../lib/multi-question-feedback.js';
import type { FeedbackQuestion } from '../lib/feedback-questions.js';
import { buildSystemPrompt } from '../prompts/feedback-system.js';
import { buildFeedbackOutcomeContext } from '../lib/feedback-outcome-context.js';
import { getDisciplineForCourse } from '../data/nesa-courses.js';

const MAX_SAMPLE_CHARACTERS = 50_000;

export function samplePreviewQuestion(task: Record<string, any>, questionId: string): {
  question: FeedbackQuestion;
  sharedInstructions: string | null;
} | { error: string } {
  if (Array.isArray(task.questions) && task.questions.length) {
    const found = task.questions.find((question: any) => question?.id === questionId);
    if (!found) return { error: 'Choose a written question to preview.' };
    if (found.type !== 'text') {
      return { error: 'Multiple-choice questions are checked deterministically and do not need an AI sample preview.' };
    }
    return {
      question: {
        ...found,
        criteria_text: task.hide_criteria_from_students
          ? undefined
          : found.criteria_text,
        criteria_structured: task.hide_criteria_from_students
          ? undefined
          : found.criteria_structured,
      },
      sharedInstructions: typeof task.instructions === 'string'
        ? task.instructions
        : null,
    };
  }

  const text = typeof task.question === 'string' ? task.question.trim() : '';
  if (!text) return { error: 'This task does not have a written question to preview.' };
  const marks = Number(task.total_marks);
  return {
    question: {
      id: 'task-question',
      type: 'text',
      text,
      marks: Number.isFinite(marks) && marks > 0 ? marks : 1,
      attachments: [],
      criteria_text: task.hide_criteria_from_students
        ? undefined
        : task.criteria_text || undefined,
      criteria_structured: task.hide_criteria_from_students
        ? undefined
        : task.criteria_structured || undefined,
      outcome_ids: Array.isArray(task.outcomes)
        ? task.outcomes.map((outcome: any) => outcome?.id).filter(Boolean)
        : [],
    },
    sharedInstructions: typeof task.instructions === 'string'
      ? task.instructions
      : null,
  };
}

export default withHandler(
  { methods: ['POST'], label: 'preview-feedback' },
  async (req, res, { user, supabase }) => {
    if (authoritativeRole(user) !== 'teacher') {
      return res.status(403).json({ error: 'Teacher access is required.' });
    }

    const taskId = typeof req.body?.task_id === 'string'
      ? req.body.task_id.trim()
      : '';
    const draftText = typeof req.body?.draft_text === 'string'
      ? req.body.draft_text.replace(/\r\n?/g, '\n').trim()
      : '';
    const questionId = typeof req.body?.question_id === 'string'
      ? req.body.question_id.trim()
      : '';
    if (!taskId) return res.status(400).json({ error: 'task_id is required.' });
    if (!draftText) return res.status(400).json({ error: 'Add a sample student response first.' });
    if (draftText.length > MAX_SAMPLE_CHARACTERS) {
      return res.status(400).json({
        error: `The sample response must be ${MAX_SAMPLE_CHARACTERS.toLocaleString('en-AU')} characters or fewer.`,
      });
    }

    const { data: task } = await supabase
      .from('tasks')
      .select('*, classes(teacher_id)')
      .eq('id', taskId)
      .maybeSingle();
    if (!task) return res.status(404).json({ error: 'Task not found.' });
    if ((task.classes as any)?.teacher_id !== user!.id) {
      return res.status(403).json({ error: 'You can only preview feedback for your own tasks.' });
    }
    if (task.task_mode !== 'feedback_task' || task.subject_type !== 'essay') {
      return res.status(400).json({
        error: 'Sample feedback preview is currently available for written take-home feedback tasks.',
      });
    }

    const selected = samplePreviewQuestion(task as Record<string, any>, questionId);
    if ('error' in selected) return res.status(400).json({ error: selected.error });

    const rateLimit = await checkAndLogRateLimit(supabase, user!.id, {
      endpoint: 'preview-feedback',
      perUserPerHour: 12,
      globalPerDay: 1000,
    });
    if (!rateLimit.ok) {
      if (rateLimit.retryAfterSeconds) {
        res.setHeader('Retry-After', String(rateLimit.retryAfterSeconds));
      }
      return res.status(429).json({
        error: rateLimit.reason || 'Preview limit reached. Please try again later.',
      });
    }

    const allOutcomes = buildFeedbackOutcomeContext(task.outcomes);
    const mappedIds = Array.isArray(selected.question.outcome_ids)
      ? new Set(selected.question.outcome_ids)
      : null;
    const outcomeContext = buildFeedbackOutcomeContext(
      mappedIds
        ? allOutcomes.outcomes.filter((outcome) => mappedIds.has(outcome.id))
        : allOutcomes.outcomes,
    );
    const course = typeof task.course === 'string' ? task.course : null;
    const discipline = course ? getDisciplineForCourse(course) : null;
    const client = process.env.ANTHROPIC_API_KEY
      ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 0 })
      : undefined;

    const errors: string[] = [];
    try {
      const result = await generateQuestionFeedback({
        client,
        question: selected.question,
        answerText: draftText,
        course,
        discipline,
        yearLevel: null,
        outcomes: outcomeContext.lines,
        outcomeIds: outcomeContext.traceIds,
        sharedInstructions: selected.sharedInstructions,
        unavailableAttachmentCount:
          (Array.isArray(task.teacher_attachments) ? task.teacher_attachments.length : 0)
          + (Array.isArray(selected.question.attachments)
            ? selected.question.attachments.length
            : 0),
        teacherNotes: null,
        feedbackGuidance: task.feedback_guidance ?? task.notes ?? null,
        taskType: task.task_type || null,
        priorDrafts: [],
        draftVersion: 1,
        holisticSystem: buildSystemPrompt(
          course || undefined,
          discipline || undefined,
          undefined,
        ),
        // Preview is deliberately neutral. It must not read or mutate a real
        // student's longitudinal profile.
        readiness: [],
        onError: (error, stage) => {
          errors.push(`${stage}: ${error instanceof Error ? error.message : String(error)}`);
        },
      });
      if (!result.ok) {
        throw new Error(errors[0] || 'Preview feedback failed validation.');
      }
      const {
        skill_assessment: _skillAssessment,
        _teacher_trace: teacherTrace,
        ...studentFeedback
      } = result;
      return res.status(200).json({
        feedback: studentFeedback,
        teacher_trace: teacherTrace || null,
        preview: true,
        persisted: false,
      });
    } catch (error) {
      captureError(error, {
        stage: 'preview-feedback',
        task_id: taskId,
        user_id: user!.id,
      });
      return res.status(502).json({
        error: 'Could not generate a reliable sample preview. Please try again.',
      });
    }
  },
);
