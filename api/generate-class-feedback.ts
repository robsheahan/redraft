import Anthropic from '@anthropic-ai/sdk';
import { authoritativeRole, getSupabase } from '../lib/auth.js';
import { checkAndLogRateLimit } from '../lib/rate-limit.js';
import { captureError } from '../lib/sentry.js';
import { callTool } from '../lib/anthropic-tool-call.js';
import { CLASS_FEEDBACK_TOOL } from '../lib/feedback-tools.js';
import { withHandler } from '../lib/with-handler.js';
import { buildOutcomePromptContext } from '../lib/task-outcomes.js';

export default withHandler({ methods: ['POST'], label: 'generate-class-feedback' }, async (req, res, ctx) => {
  const user = ctx.user!;
  if (authoritativeRole(user) !== 'teacher') {
    return res.status(403).json({ error: 'Teacher access is required.' });
  }

  const taskId = (req.body?.task_id as string || '').trim();
  if (!taskId) return res.status(400).json({ error: 'task_id is required.' });

  const supabase = getSupabase();
  const { data: task, error: taskError } = await supabase
    .from('tasks')
    .select('*, classes(teacher_id)')
    .eq('id', taskId)
    .single();

  if (taskError || !task) return res.status(404).json({ error: 'Task not found' });
  const teacherId = (task.classes as any)?.teacher_id;
  if (teacherId !== user.id) return res.status(403).json({ error: 'Not authorised.' });

  // Rate-limit only after role + ownership are established. Otherwise one
  // teacher could consume the shared quota by posting arbitrary task ids.
  const rateLimit = await checkAndLogRateLimit(supabase, user.id, {
    endpoint: 'generate-class-feedback',
    perUserPerHour: 5,
    globalPerDay: 500,
  });
  if (!rateLimit.ok) {
    if (rateLimit.retryAfterSeconds) res.setHeader('Retry-After', String(rateLimit.retryAfterSeconds));
    return res.status(429).json({ error: rateLimit.reason || 'Rate limit exceeded. Please try again later.' });
  }

  const { data: allSubmissions, error: subError } = await supabase
    .from('submissions')
    .select('student_id, feedback, created_at, task_context')
    .eq('task_id', taskId)
    .not('feedback', 'is', null)
    .order('created_at', { ascending: false });

  if (subError) throw subError; // generic 500 via withHandler — don't leak the message

  const currentTaskVersion = Number.isInteger(Number((task as any).task_version))
    ? Number((task as any).task_version)
    : 1;
  // Do not silently blend feedback generated under different task/rubric
  // versions. Legacy rows without a snapshot belong to version 1 only.
  const sameContextSubmissions = (allSubmissions || []).filter((submission: any) => {
    const capturedVersion = Number(submission?.task_context?.task_version);
    return Number.isInteger(capturedVersion)
      ? capturedVersion === currentTaskVersion
      : currentTaskVersion === 1;
  });

  if (sameContextSubmissions.length === 0) {
    return res.status(400).json({ error: 'No submissions with feedback found for this task' });
  }

  // Keep only the latest submission per student
  const seen = new Set<string>();
  const submissions = sameContextSubmissions.filter(s => {
    const key = s.student_id || 'unknown';
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const feedbacks = submissions.map(s => s.feedback);

  const subjectLabel = task.course || "this subject";
  const outcomeContext = buildOutcomePromptContext(task.outcomes).text;
  const taskQuestion = Array.isArray(task.questions) && task.questions.length
    ? task.questions.map((question: any, index: number) =>
        `${index + 1}. ${String(question?.text || '').trim()}`,
      ).filter(Boolean).join('\n')
    : String(task.question || '');
  const systemPrompt = `You are an experienced NSW ${subjectLabel} teacher reviewing aggregated student feedback for a class. A teacher is looking at you for a concise snapshot of how their class performed on an assessment task.

You have been given the individual AI-generated feedback for each student submission. Your job is to synthesise these into a clear, actionable class-level overview.

VOICE AND TONE:
Write directly to the teacher. Be professional, concise, and practical. This is a colleague-to-colleague summary — not a report for parents or admin. Use "the class", "students", "most students", "a few students" etc.

Syllabus outcomes are bounded curriculum context. They may help label a class pattern, but they are not evidence and cannot add a requirement absent from the task or visible criteria. Never infer the meaning of an unresolved code.

OUTPUT FORMAT:
Respond in the following JSON structure:

{
  "class_strengths": [
    "Each point is a strength that appeared across multiple students. Be specific — name the concepts, skills, or approaches students handled well."
  ],
  "class_weaknesses": [
    "Each point is a common gap, misconception, or area where multiple students struggled. Be specific about what went wrong and how widespread it was (e.g. 'most students', 'several students', 'a common pattern')."
  ],
  "task_verb_adherence": "A short paragraph on how well the class handled the key term requirements. Did most students actually do what the key term asked (e.g. analyse vs describe)? What was the common pattern?",
  "top_priorities": [
    "2-3 highest-impact things the teacher could address with the whole class to improve overall performance. These should be teachable moments — things that would help the most students."
  ],
  "overall_snapshot": "2-3 sentences giving an honest overall picture of class performance. Where does the class sit? What's the standout pattern?"
}`;

  // These feedback fields are {summary, detail} objects (older rows may be
  // plain strings) — interpolating them directly prints "[object Object]".
  const fieldText = (v: any): string => {
    if (!v) return 'N/A';
    if (typeof v === 'string') return v;
    return String(v.summary || v.detail || 'N/A');
  };
  // Per-student + per-field caps so one verbose feedback row (or a very large
  // class) can't blow out the synthesis prompt.
  const cap = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…' : s);

  const userPrompt = `ASSESSMENT TASK:
${task.course ? task.course + '\n' : ''}Question${Array.isArray(task.questions) && task.questions.length ? 's' : ''}:
${taskQuestion}
Task context version: ${currentTaskVersion}
Syllabus outcomes (context only):
${outcomeContext}

TOTAL SUBMISSIONS: ${feedbacks.length}

INDIVIDUAL STUDENT FEEDBACKS:
${feedbacks.map((f: any, i: number) => `--- Student ${i + 1} ---
Strengths: ${cap(JSON.stringify(f.what_youve_done_well || []), 1500)}
Key term check: ${cap(fieldText(f.task_verb_check), 600)}
Improvements: ${cap(JSON.stringify(f.improvements || []), 1500)}
Overall: ${cap(fieldText(f.overall), 600)}
Top priority: ${cap(fieldText(f.top_priority), 600)}`).join('\n\n')}

---

Synthesise the above into a class-level overview. Look for patterns — what comes up repeatedly? What are the common strengths and gaps? Be honest and specific.`;

  try {
    const client = process.env.ANTHROPIC_API_KEY
      ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 0 })
      : undefined;

    const result = await callTool<Record<string, any>>({
      client,
      model: 'claude-sonnet-5',
      max_tokens: 2000,
      system: systemPrompt,
      user: userPrompt,
      tool: CLASS_FEEDBACK_TOOL,
    });
    const classFeedback = result.value;

    const { data: cachedTask, error: cacheError } = await supabase
      .from('tasks')
      .update({
        class_feedback: classFeedback,
        class_feedback_count: feedbacks.length,
        class_feedback_generated_at: new Date().toISOString(),
        class_feedback_task_version: currentTaskVersion,
      })
      .eq('id', taskId)
      .eq('task_version', currentTaskVersion)
      .select('id')
      .maybeSingle();
    if (cacheError) throw cacheError;
    if (!cachedTask) {
      return res.status(409).json({
        code: 'TASK_EDIT_CONFLICT',
        error: 'The task changed while class feedback was being generated. Generate it again for the latest version.',
      });
    }

    return res.status(200).json({ feedback: classFeedback, submission_count: feedbacks.length });
  } catch (err: any) {
    captureError(err, { stage: 'class-feedback', task_id: taskId, user_id: user.id });
    return res.status(500).json({ error: 'Failed to generate class feedback. Please try again.' });
  }
});
