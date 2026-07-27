/**
 * Maths feedback endpoint — typed-input.
 *
 * Inputs are the student's structured working: an ordered array of { math }
 * lines. Two shapes:
 *   - single-question: `working_lines` (the task has no `parts`)
 *   - multi-part:      `part_working` (the task carries `tasks.parts`) — see
 *                      docs/maths-overhaul-plan.md §#2.
 *
 * Per question (or per part), two provider-routed model passes:
 *   Pass B — per-line diagnostic (load-bearing). Typed chips per line + step_gaps.
 *   Pass C — holistic marker comment (load-bearing). done-well / top-priority /
 *            improvements + a skill_assessment.
 * Pass C consumes Pass B. For multi-part, every part runs B→C; parts run in
 * parallel, each seeing the earlier parts (text + the student's working + their
 * worked solution) as "Hence" context.
 */

import Anthropic from '@anthropic-ai/sdk';
import { getSupabase } from '../lib/auth.js';
import { withHandler } from '../lib/with-handler.js';
import { checkAndLogRateLimit } from '../lib/rate-limit.js';
import { captureError } from '../lib/sentry.js';
import { callTool } from '../lib/anthropic-tool-call.js';
import {
  MATHS_PER_LINE_DIAGNOSTIC_TOOL,
  MATHS_HOLISTIC_TOOL,
  MATHS_CHECK_EQUIVALENCE_TOOL,
} from '../lib/feedback-tools.js';
import { checkEquivalence } from '../lib/maths-verify.js';
import {
  buildMathsPerLineDiagnosticSystem,
  buildMathsHolisticSystem,
  buildMathsPerLineUserPrompt,
  buildMathsHolisticUserPrompt,
} from '../prompts/maths-system.js';
import { studentPartsView, type MathsPart } from '../lib/maths-parts.js';
import { currentYearLevelFromGraduationYear } from '../data/nesa-reference.js';
import { skillDiscipline } from '../data/nesa-courses.js';
import { postCompletionIfLinked } from '../lib/lti/ags.js';
import { recordSkillSignals } from '../lib/skill-profile.js';
import { aggregateSkillAssessments } from '../lib/multi-question-feedback.js';
import {
  buildMathsDiagnosticRepairInstruction,
  buildMathsHolisticRepairInstruction,
  type ValidatedMathsHolistic,
  validateMathsDiagnostic,
  validateMathsHolistic,
} from '../lib/maths-feedback-validation.js';
import {
  compileFeedbackGuidance,
  type FeedbackGuidanceInput,
} from '../lib/feedback-guidance.js';
import {
  buildFeedbackOutcomeContext,
  type FeedbackOutcomeContext,
} from '../lib/feedback-outcome-context.js';
import {
  buildFeedbackTraceEnvelope,
  extractTeacherTrace,
  validateTeacherTraceContract,
  type SanitisedTeacherTrace,
  type TeacherTraceContract,
} from '../lib/feedback-trace.js';
import {
  buildTaskContextSnapshot,
  taskContextPublicMeta,
  type TaskContextSnapshot,
} from '../lib/task-context.js';
import { generateInsightsSignals } from '../lib/insights-signals-feedback.js';
import { resolveGuidanceIndependentSkillAssessment } from '../lib/guidance-independent-skills.js';

const MAX_DRAFTS = 3;
const MAX_LINES_SINGLE = 60;
const MAX_LINES_MULTIPART = 120; // summed across all parts
const MATHS_PROMPT_VERSION = 'maths-gold-v2-2026-07-25';

type StoredMathsFeedbackTaskRoute = {
  task_mode?: unknown;
  subject_type?: unknown;
  questions?: unknown;
};

/** Restrict the maths generator to its take-home-feedback route family. */
export function mathsFeedbackTaskRouteError(task: StoredMathsFeedbackTaskRoute): string | null {
  if (task.task_mode !== 'feedback_task') {
    return 'AI draft feedback is only available for take-home feedback tasks.';
  }
  if (task.subject_type !== 'maths') {
    return 'This task is not a maths task. Use the written feedback route instead.';
  }
  if (Array.isArray(task.questions) && task.questions.length > 0) {
    return 'This task uses a written multi-question format. Use the multi-question feedback route instead.';
  }
  return null;
}

interface MathsPassGeneration {
  provider: 'anthropic' | 'openai';
  model: string;
  quality_attempts: number;
  fallback_from: 'anthropic' | 'openai' | null;
  /** Transport/soft-output attempts used by the accepted structured call. */
  transport_attempts?: number;
  /** Pass B agent-loop turns and deterministic equivalence checks. */
  turns?: number;
  equivalence_checks?: number;
  /** Provider/model lineage for each semantic Pass C attempt. */
  attempt_history?: Array<{
    quality_attempt: number;
    provider: 'anthropic' | 'openai';
    model: string;
    transport_attempts: number;
    fallback_from: 'anthropic' | 'openai' | null;
    outcome: 'provider_failed' | 'quality_rejected' | 'accepted';
    accepted: boolean;
  }>;
}

type WorkingLine = { math: string; reasoning?: string };
type PartWorking = { part_id: string; working_lines: WorkingLine[]; input_mode: string };

function sanitiseLines(input: any): WorkingLine[] {
  if (!Array.isArray(input)) return [];
  return input
    .map((raw): WorkingLine | null => {
      if (!raw || typeof raw !== 'object') return null;
      const math = typeof raw.math === 'string' ? raw.math.trim() : '';
      const reasoning = typeof raw.reasoning === 'string'
        ? raw.reasoning.trim().slice(0, 1500)
        : '';
      if (!math && !reasoning) return null;
      return { math, ...(reasoning ? { reasoning } : {}) };
    })
    .filter((l): l is WorkingLine => l !== null);
}

function sanitisePartWorking(input: any): PartWorking[] {
  if (!Array.isArray(input)) return [];
  return input
    .map((pw: any): PartWorking => ({
      part_id: typeof pw?.part_id === 'string' ? pw.part_id : '',
      working_lines: sanitiseLines(pw?.working_lines),
      input_mode: (pw?.input_mode === 'freeform' || pw?.input_mode === 'talkthrough') ? pw.input_mode : 'structured',
    }))
    .filter((pw) => pw.part_id);
}

function sameWorking(next: unknown, previous: unknown): boolean {
  return JSON.stringify(sanitiseLines(next)) === JSON.stringify(sanitiseLines(previous));
}

function samePartWorking(next: unknown, previous: unknown): boolean {
  const contentOnly = (value: unknown) => sanitisePartWorking(value).map((part) => ({
    part_id: part.part_id,
    working_lines: part.working_lines,
  }));
  return JSON.stringify(contentOnly(next)) === JSON.stringify(contentOnly(previous));
}

function composePartQuestion(stem: string, part: { label: string; text: string }): string {
  const head = stem ? stem.trim() + '\n\n' : '';
  return `${head}${part.label} ${part.text}`.trim();
}

function flattenWorkingLine(line: WorkingLine, index: number): string {
  const math = line.math || '(no symbolic line)';
  return `Line ${index + 1}: ${math}${line.reasoning ? `\nReasoning: ${line.reasoning}` : ''}`;
}

export function buildNotAttemptedMathsPartFeedback(
  part: Pick<MathsPart, 'id' | 'label'>,
  isRevision: boolean,
): Record<string, any> {
  return {
    part_id: part.id,
    label: part.label,
    line_annotations: [],
    step_gaps: [],
    what_youve_done_well: [],
    top_priority: 'This part has not been attempted. Start by identifying what the question asks you to find or show and record your first justified line of working.',
    improvements: [],
    self_check: 'Have you shown enough working for someone else to follow how you began this part?',
    revision_progress: isRevision
      ? {
          is_revision: true,
          resolved: [],
          still_working: [
            'This part has no working in the current draft, so the earlier feedback cannot yet be checked as resolved.',
          ],
        }
      : {
          is_revision: false,
          resolved: [],
          still_working: [],
        },
    skill_assessment: [],
    generation: {
      feedback_version: 2,
      prompt_version: MATHS_PROMPT_VERSION,
      status: 'not_attempted',
      quality_gate_passed: null,
      deterministic: true,
    },
  };
}

export function buildMultipartMathsFeedback(
  partResults: Array<Record<string, any>>,
  authoredParts: MathsPart[],
): Record<string, any> {
  return {
    kind: 'maths_multipart',
    parts: partResults.map(({
      skill_assessment,
      generation,
      _teacher_trace,
      _trace_context,
      ...shown
    }) => shown),
    task_parts: studentPartsView(authoredParts, { isGraded: false }),
    generation: {
      feedback_version: 2,
      prompt_version: MATHS_PROMPT_VERSION,
      quality_gate_passed: true,
      parts: partResults.map((part) => ({
        part_id: part.part_id,
        generation: part.generation,
      })),
    },
  };
}

// Pass B as a bounded tool-use loop. The model may call check_equivalence (the
// deterministic algebra check in lib/maths-verify.ts) any number of times before
// it emits the per-line diagnostic; the final turn forces the diagnostic. Throws
// if no usable diagnostic is produced (load-bearing → top-level catch → 500, the
// student's draft isn't consumed).
export async function runPassBWithVerifier(args: {
  client: Anthropic;
  systemB: string;
  user: string;
  expectedLineCount: number;
  hiddenText?: string | null;
  visibleStudentText?: string | null;
  visibleQuestionText?: string | null;
  teacherTraceContract?: TeacherTraceContract;
}): Promise<{
  line_annotations: any[];
  step_gaps: any[];
  teacher_trace?: unknown;
  generation: MathsPassGeneration;
}> {
  const {
    client,
    systemB,
    user,
    expectedLineCount,
    hiddenText,
    visibleStudentText,
    visibleQuestionText,
    teacherTraceContract,
  } = args;
  const BASE_MAX_ITERS = 6;
  const MAX_REPAIRS = 2;
  let turnLimit = BASE_MAX_ITERS;
  let repairsRequested = 0;
  let repairPending = false;
  const tools = [MATHS_CHECK_EQUIVALENCE_TOOL, MATHS_PER_LINE_DIAGNOSTIC_TOOL];
  const messages: any[] = [{ role: 'user', content: user }];
  let checksRun = 0;

  for (let iter = 0; iter < turnLimit; iter++) {
    const lastIter = iter === turnLimit - 1;
    const resp = await client.messages.create({
      model: 'claude-sonnet-5',
      max_tokens: 4000,
      system: [{ type: 'text', text: systemB, cache_control: { type: 'ephemeral' } }] as any,
      tools: tools as any,
      tool_choice: ((lastIter || repairPending)
        ? { type: 'tool', name: MATHS_PER_LINE_DIAGNOSTIC_TOOL.name }
        : { type: 'auto' }) as any,
      messages,
    }, { maxRetries: 2 });
    repairPending = false;

    const blocks: any[] = (resp.content as any[]) || [];
    const diagnostic = blocks.find(b => b.type === 'tool_use' && b.name === MATHS_PER_LINE_DIAGNOSTIC_TOOL.name);
    if (diagnostic) {
      const validation = validateMathsDiagnostic(
        diagnostic.input,
        expectedLineCount,
        hiddenText,
        visibleStudentText,
        visibleQuestionText,
      );
      const traceValidation = teacherTraceContract
        ? validateTeacherTraceContract(
            (diagnostic.input as any)?.teacher_trace,
            teacherTraceContract,
          )
        : { ok: true as const };
      if (validation.ok && traceValidation.ok) {
        console.log('[maths:perline] diagnostic after', iter + 1, 'turn(s),', checksRun, 'equivalence check(s),', repairsRequested, 'repair(s)');
        return {
          ...validation.value,
          teacher_trace: (diagnostic.input as any)?.teacher_trace,
          generation: {
            provider: 'anthropic',
            model: typeof (resp as any).model === 'string'
              ? (resp as any).model
              : 'claude-sonnet-5',
            quality_attempts: repairsRequested + 1,
            fallback_from: null,
            turns: iter + 1,
            equivalence_checks: checksRun,
          },
        };
      }

      if (repairsRequested >= MAX_REPAIRS) {
        const errors = [
          ...(validation.ok ? [] : validation.errors),
          ...(traceValidation.ok ? [] : traceValidation.errors),
        ];
        throw new Error(`Pass B returned an invalid diagnostic after ${repairsRequested} repair attempt(s): ${errors.join('; ')}`);
      }
      repairsRequested++;
      repairPending = true;
      // If the forced final turn was malformed, reserve a bounded repair turn
      // rather than accepting it or consuming the student's draft.
      if (lastIter) turnLimit++;

      const repairInstruction = buildMathsDiagnosticRepairInstruction(
        [
          ...(validation.ok ? [] : validation.errors),
          ...(traceValidation.ok ? [] : traceValidation.errors),
        ],
        expectedLineCount,
      );
      const toolResults = blocks
        .filter((block) => block.type === 'tool_use')
        .map((block) => {
          if (block.id === diagnostic.id) {
            return {
              type: 'tool_result',
              tool_use_id: block.id,
              is_error: true,
              content: repairInstruction,
            };
          }
          if (block.name === MATHS_CHECK_EQUIVALENCE_TOOL.name) {
            checksRun += 1;
            const a = block.input && typeof block.input.expr_a === 'string' ? block.input.expr_a : '';
            const b = block.input && typeof block.input.expr_b === 'string' ? block.input.expr_b : '';
            const result = checkEquivalence(a, b);
            return {
              type: 'tool_result',
              tool_use_id: block.id,
              content: 'verdict: ' + result.verdict + (result.detail ? ' — ' + result.detail : ''),
            };
          }
          return {
            type: 'tool_result',
            tool_use_id: block.id,
            is_error: true,
            content: 'Unsupported tool call. Return the corrected maths diagnostic.',
          };
        });
      messages.push({ role: 'assistant', content: resp.content });
      messages.push({ role: 'user', content: toolResults });
      continue;
    }

    const checks = blocks.filter(b => b.type === 'tool_use' && b.name === MATHS_CHECK_EQUIVALENCE_TOOL.name);
    messages.push({ role: 'assistant', content: resp.content });
    if (checks.length === 0) {
      messages.push({ role: 'user', content: 'Use the provide_maths_diagnostic tool to return the per-line diagnostic now.' });
      continue;
    }
    const results = checks.map((c: any) => {
      checksRun += 1;
      const a = c.input && typeof c.input.expr_a === 'string' ? c.input.expr_a : '';
      const b = c.input && typeof c.input.expr_b === 'string' ? c.input.expr_b : '';
      const r = checkEquivalence(a, b);
      return { type: 'tool_result', tool_use_id: c.id, content: 'verdict: ' + r.verdict + (r.detail ? ' — ' + r.detail : '') };
    });
    messages.push({ role: 'user', content: results });
  }
  throw new Error('Pass B verifier loop exhausted without a diagnostic.');
}

// Pass C is as persistence-critical as Pass B: a valid set of line chips without
// a usable priority/action plan is incomplete feedback. One bounded semantic
// repair is allowed; a second invalid result rejects the request so no draft is
// inserted or consumed.
export async function runPassCWithValidation(args: {
  client: Anthropic;
  systemC: string;
  user: string;
  isRevision: boolean;
  provider?: 'anthropic' | 'openai';
  visibleStudentText?: string | null;
  visibleQuestionText?: string | null;
}): Promise<ValidatedMathsHolistic & { generation: MathsPassGeneration }> {
  const {
    client,
    systemC,
    user,
    isRevision,
    provider,
    visibleStudentText,
    visibleQuestionText,
  } = args;
  let holisticUser = user;
  let lastErrors: string[] = [];
  const attemptHistory: NonNullable<MathsPassGeneration['attempt_history']> = [];

  for (let qualityAttempt = 1; qualityAttempt <= 2; qualityAttempt++) {
    const passC = await callTool<unknown>({
      client,
      model: 'claude-sonnet-5',
      max_tokens: 2200,
      system: systemC,
      user: holisticUser,
      tool: MATHS_HOLISTIC_TOOL,
      cacheSystem: true,
      label: qualityAttempt === 1 ? 'maths:holistic' : 'maths:holistic:quality-repair',
      allowFallback: true,
      requiredKeys: ['top_priority', 'self_check'],
      provider,
    });
    const validated = validateMathsHolistic(
      passC.value,
      isRevision,
      visibleStudentText,
      visibleQuestionText,
    );
    if (passC.failed_primary) {
      attemptHistory.push({
        quality_attempt: qualityAttempt,
        provider: passC.failed_primary.provider,
        model: passC.failed_primary.model,
        transport_attempts: passC.failed_primary.attempts,
        fallback_from: null,
        outcome: 'provider_failed',
        accepted: false,
      });
    }
    attemptHistory.push({
      quality_attempt: qualityAttempt,
      provider: passC.provider,
      model: passC.model,
      transport_attempts: passC.attempts,
      fallback_from: passC.fallback_from || null,
      outcome: validated.ok ? 'accepted' : 'quality_rejected',
      accepted: validated.ok,
    });
    if (validated.ok) {
      return {
        ...validated.value,
        generation: {
          provider: passC.provider,
          model: passC.model,
          quality_attempts: qualityAttempt,
          fallback_from: passC.fallback_from || null,
          transport_attempts: passC.attempts,
          attempt_history: attemptHistory,
        },
      };
    }

    lastErrors = validated.errors;
    holisticUser = `${user}\n\n---\n\n${buildMathsHolisticRepairInstruction(validated.errors)}`;
  }

  throw new Error(
    `Pass C returned invalid holistic feedback after one repair: ${lastErrors.join('; ')}`,
  );
}

export default withHandler({ methods: ['POST'], label: 'generate-maths-feedback' }, async (req, res, ctx) => {
  const user = ctx.user!;

  const {
    task_id,
    working_lines,
    part_working,
    input_mode,
    keystroke_count,
    paste_attempts_blocked,
    typing_session_count,
    total_typing_time_ms,
    time_to_first_keystroke_ms,
    student_attachments,
  } = req.body || {};

  if (!task_id) return res.status(400).json({ error: 'task_id is required.' });

  // Lightweight presence check before we spend a rate-limit token. Precise
  // per-shape validation happens after the task is loaded (we don't yet know
  // whether this is a single-question or multi-part task).
  const hasSingleWorking = Array.isArray(working_lines) && working_lines.length > 0;
  const hasPartWorking = Array.isArray(part_working) && part_working.length > 0;
  if (!hasSingleWorking && !hasPartWorking) {
    return res.status(400).json({ error: 'Add some working before submitting.' });
  }

  // Lock: graded or already-submitted-for-marking blocks further drafts.
  const supabase = getSupabase();
  const { data: lockRows, error: lockErr } = await supabase
    .from('submissions')
    .select('id, graded_at, submitted_for_marking')
    .eq('student_id', user.id)
    .eq('task_id', task_id)
    .or('graded_at.not.is.null,submitted_for_marking.eq.true')
    .limit(1);
  if (lockErr || !Array.isArray(lockRows)) {
    const failure = lockErr || new Error('Maths draft lock query returned an unexpected result.');
    captureError(failure, { stage: 'lock-check-maths', task_id, user_id: user.id });
    return res.status(403).json({ error: 'Could not confirm this task is still open for drafts. Please try again in a moment.' });
  }
  const locked = lockRows[0] || null;
  if (locked) {
    const reason = locked.graded_at
      ? 'This task has been marked by your teacher. You cannot submit further drafts.'
      : 'You have already submitted this task for marking. AI feedback is disabled until your teacher marks it.';
    return res.status(403).json({ error: reason });
  }

  // Load task + verify membership.
  const { data: task } = await supabase.from('tasks').select('*').eq('id', task_id).maybeSingle();
  if (!task) return res.status(404).json({ error: 'Task not found.' });
  if (!task.published_at) return res.status(400).json({ error: 'This task is a draft and not yet open for submissions.' });
  const routeError = mathsFeedbackTaskRouteError(task);
  if (routeError) return res.status(400).json({ error: routeError });
  const { data: membership } = await supabase
    .from('class_members')
    .select('student_id')
    .eq('class_id', task.class_id)
    .eq('student_id', user.id)
    .maybeSingle();
  if (!membership) return res.status(403).json({ error: 'You are not a member of this task\'s class.' });

  // Draft version + prior-draft check.
  const { data: priorSubs, error: priorErr } = await supabase
    .from('submissions')
    .select('draft_version, working_lines, part_working, feedback, task_context')
    .eq('student_id', user.id)
    .eq('task_id', task_id)
    .order('draft_version', { ascending: true });
  if (priorErr) {
    captureError(priorErr, { stage: 'prior-drafts-read-maths', task_id, user_id: user.id });
    return res.status(500).json({ error: 'Could not check your draft history. Please try again.' });
  }
  const priorCount = (priorSubs || []).length;
  if (priorCount >= MAX_DRAFTS) {
    return res.status(400).json({ error: `You've reached the maximum of ${MAX_DRAFTS} drafts for this task.` });
  }
  const draftVersion = priorCount + 1;

  const stem = String(task.question || '').trim();
  const courseName = task.course || undefined;
  const feedbackGuidance: FeedbackGuidanceInput =
    task.feedback_guidance ?? task.notes ?? null;
  const taskOutcomeContext = buildFeedbackOutcomeContext(task.outcomes);
  let taskContext: TaskContextSnapshot = buildTaskContextSnapshot(task as any);
  // Year level drives stage-appropriate voice + category filtering. Missing
  // metadata stays neutral; it must never silently activate HSC conventions.
  const graduationYear = (user.user_metadata as any)?.graduation_year;
  const yearLevel = typeof graduationYear === 'number'
    ? currentYearLevelFromGraduationYear(graduationYear)
    : null;

  const authoredParts: MathsPart[] = Array.isArray(task.parts) ? task.parts : [];
  const isMultipart = authoredParts.length > 0;
  const outcomeContextForPart = (part?: MathsPart | null) => {
    const ids = part && Array.isArray(part.outcome_ids)
      ? new Set(part.outcome_ids)
      : null;
    return buildFeedbackOutcomeContext(
      ids
        ? taskOutcomeContext.outcomes.filter((outcome) => ids.has(outcome.id))
        : taskOutcomeContext.outcomes,
    );
  };
  const priorMatchesContext = (submission: any, context: TaskContextSnapshot) => {
    const captured = submission?.task_context;
    if (captured?.context_hash) return captured.context_hash === context.context_hash;
    return context.task_version === 1;
  };

  const latest = priorCount > 0 ? priorSubs![priorCount - 1] : null;
  const unchanged = latest && (isMultipart
    ? samePartWorking(part_working, latest.part_working)
    : sameWorking(working_lines, latest.working_lines));
  if (unchanged) {
    return res.status(409).json({
      code: 'UNCHANGED_DRAFT',
      error: 'Change your working before getting new feedback. Your previous feedback is still available.',
    });
  }

  const rateLimit = await checkAndLogRateLimit(supabase, user.id, {
    endpoint: 'generate-maths-feedback',
    perUserPerHour: 10,
    globalPerDay: 5000,
  });
  if (!rateLimit.ok) {
    if (rateLimit.retryAfterSeconds) res.setHeader('Retry-After', String(rateLimit.retryAfterSeconds));
    return res.status(429).json({ error: rateLimit.reason || 'Rate limit exceeded.' });
  }

  try {
    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 0 });
    // Built once and shared across every part (cacheSystem caches the prefix).
    const systemB = buildMathsPerLineDiagnosticSystem(courseName, yearLevel);
    const systemC = buildMathsHolisticSystem(courseName, yearLevel);

    // Diagnose one question (or part): both passes are load-bearing. Any
    // exhausted validation/repair loop rejects before the insert below.
    // Closure over client/systems/teacherNotes/task_id/user.
    async function diagnoseQuestion(qArgs: {
      question: string;
      questionId?: string | null;
      partId?: string | null;
      markingGuideline: string | null;
      workedSolution: string | null;
      workingLines: WorkingLine[];
      outcomeContext: FeedbackOutcomeContext;
      priorParts?: Array<{ label: string; text: string; workingLines: WorkingLine[]; workedSolution: string | null }>;
      priorDrafts?: Array<{ draftVersion: number; workingLines: WorkingLine[]; feedback: any }>;
    }): Promise<{
      line_annotations: any[];
      step_gaps: any[];
      holistic: ValidatedMathsHolistic & { generation: MathsPassGeneration };
      generation: {
        feedback_version: 2;
        prompt_version: string;
        quality_gate_passed: true;
        passes: { per_line: MathsPassGeneration; holistic: MathsPassGeneration };
      };
      teacherTrace: SanitisedTeacherTrace | null;
      traceContext: {
        guidanceHash: string;
        guidanceReferences: ReturnType<typeof compileFeedbackGuidance>['traceItems'];
        outcomeReferences: FeedbackOutcomeContext['references'];
      };
    }> {
      const visibleStudentMath = qArgs.workingLines.map(flattenWorkingLine).join('\n');
      const guidanceScope = {
        questionId: qArgs.questionId || undefined,
        partId: qArgs.partId || undefined,
      };
      const compiledGuidance = compileFeedbackGuidance(feedbackGuidance, {
        target: guidanceScope,
        sources: {
          taskSource: qArgs.question,
          // The marking guideline is private. It can inform correctness
          // checking, but cannot make an otherwise optional method or
          // presentation feature into a student requirement.
          criteriaSource: null,
          draft: visibleStudentMath,
        },
      });
      // Pass B runs as a tool-use loop: the model can call check_equivalence
      // (deterministic, lib/maths-verify.ts) to verify algebra before judging a
      // line, then emits the diagnostic.
      const passB = await runPassBWithVerifier({
        client, systemB,
        expectedLineCount: qArgs.workingLines.length,
        visibleStudentText: visibleStudentMath,
        visibleQuestionText: qArgs.question,
        teacherTraceContract: {
          guidanceIds: compiledGuidance.guidanceIds,
          outOfScopeGuidanceIds: compiledGuidance.outOfScopeGuidanceIds,
          ignoredGuidanceIds: compiledGuidance.ignoredAuthorityDirectiveIds,
          unavailableAppliedGuidanceIds: [
            ...compiledGuidance.outOfScopeGuidanceIds,
            ...compiledGuidance.ignoredAuthorityDirectiveIds,
            ...compiledGuidance.unsupportedPriorityIds,
          ],
          outcomeIds: qArgs.outcomeContext.traceIds,
          draft: visibleStudentMath,
          privateText: compiledGuidance.privateAnchorText,
          visibleText: [qArgs.question, visibleStudentMath].filter(Boolean).join('\n'),
        },
        hiddenText: [
          qArgs.markingGuideline,
          qArgs.workedSolution,
          compiledGuidance.hiddenText,
          ...(qArgs.priorParts || []).map((part) => part.workedSolution),
        ].filter(Boolean).join('\n'),
        user: buildMathsPerLineUserPrompt({
          question: qArgs.question,
          markingGuideline: qArgs.markingGuideline,
          workedSolution: qArgs.workedSolution,
          workingLines: qArgs.workingLines,
          feedbackGuidance,
          guidanceScope,
          questionId: qArgs.questionId,
          partId: qArgs.partId,
          outcomes: qArgs.outcomeContext.lines,
          priorParts: qArgs.priorParts,
        }),
      });
      const extractedTrace = extractTeacherTrace(
        { teacher_trace: passB.teacher_trace },
        {
          guidanceIds: compiledGuidance.guidanceIds,
          outcomeIds: qArgs.outcomeContext.traceIds,
          draft: visibleStudentMath,
        },
      );
      let holistic: ValidatedMathsHolistic & { generation: MathsPassGeneration };
      try {
        const baseHolisticUser = buildMathsHolisticUserPrompt({
          question: qArgs.question,
          workingLines: qArgs.workingLines,
          perLineDiagnostic: {
            line_annotations: passB.line_annotations,
            step_gaps: passB.step_gaps,
          },
          priorDrafts: qArgs.priorDrafts,
        });
        holistic = await runPassCWithValidation({
          client,
          systemC,
          user: baseHolisticUser,
          isRevision: !!(qArgs.priorDrafts && qArgs.priorDrafts.length),
          visibleStudentText: visibleStudentMath,
          visibleQuestionText: qArgs.question,
        });
      } catch (err: any) {
        captureError(err, { stage: 'pass-c-maths', task_id, user_id: user.id });
        throw err;
      }
      return {
        line_annotations: passB.line_annotations || [],
        step_gaps: passB.step_gaps || [],
        holistic,
        generation: {
          feedback_version: 2,
          prompt_version: MATHS_PROMPT_VERSION,
          quality_gate_passed: true,
          passes: {
            per_line: passB.generation,
            holistic: holistic.generation,
          },
        },
        teacherTrace: extractedTrace.trace,
        traceContext: {
          guidanceHash: compiledGuidance.hash,
          guidanceReferences: compiledGuidance.traceItems,
          outcomeReferences: qArgs.outcomeContext.references,
        },
      };
    }

    let feedback: any;
    let feedbackTrace: Record<string, any> | null = null;
    let skillAssessment: any[] | null = null;
    let storedQuestion = stem;
    let storedWorkingLines: WorkingLine[] | null = null;
    let storedPartWorking: PartWorking[] | null = null;
    let storedInputMode = 'structured';
    let draftText = '';
    let successWorking: any = {};

    if (isMultipart) {
      // ---- Multi-part path ----
      const pw = sanitisePartWorking(part_working);
      const pwMap = new Map(pw.map((x) => [x.part_id, x]));
      const totalLines = pw.reduce((n, x) => n + x.working_lines.length, 0);
      if (totalLines === 0) {
        return res.status(400).json({ error: 'Add some working before submitting.' });
      }
      if (totalLines > MAX_LINES_MULTIPART) {
        return res.status(400).json({ error: 'That\'s a lot of working — please trim it down.' });
      }
      // Guard against a stale client whose submitted part ids don't match the
      // task's authored parts (e.g. the teacher edited parts, or a malformed
      // payload). Without this, every part takes the blank branch below: no LLM
      // calls, all-empty feedback — yet the submission still inserts, consuming
      // one of the student's 3 drafts. Require at least one authored part to
      // actually carry submitted working.
      const authoredIds = new Set(authoredParts.map((p) => p.id));
      const hasMatchedWorking = pw.some((x) => authoredIds.has(x.part_id) && x.working_lines.length > 0);
      if (!hasMatchedWorking) {
        return res.status(400).json({ error: 'This task was updated — please reload the page and re-enter your working.' });
      }

      const tM0 = Date.now();
      const partResults = await Promise.all(authoredParts.map(async (part, idx) => {
        const myWorking = pwMap.get(part.id)?.working_lines || [];
        const base = {
          part_id: part.id,
          label: part.label,
          line_annotations: [] as any[],
          step_gaps: [] as any[],
          what_youve_done_well: [] as string[],
          top_priority: '',
          improvements: [] as string[],
          self_check: '',
          revision_progress: {
            is_revision: priorCount > 0,
            resolved: [] as string[],
            still_working: [] as string[],
          },
          skill_assessment: [] as any[],
          generation: null as any,
          _teacher_trace: null as SanitisedTeacherTrace | null,
          _trace_context: null as any,
        };
        // A part the student left blank gets an empty entry — no LLM call.
        if (myWorking.length === 0) {
          return buildNotAttemptedMathsPartFeedback(part, priorCount > 0);
        }
        const priorParts = authoredParts.slice(0, idx).map((pp) => ({
          label: pp.label,
          text: pp.text,
          workingLines: pwMap.get(pp.id)?.working_lines || [],
          workedSolution: typeof pp.worked_solution === 'string' ? pp.worked_solution : null,
        }));
        const priorDrafts = (priorSubs || [])
          .filter((sub: any) => priorMatchesContext(sub, taskContext))
          .map((sub: any) => {
          const priorPart = Array.isArray(sub.part_working)
            ? sub.part_working.find((item: any) => item?.part_id === part.id)
            : null;
          const priorFeedback = Array.isArray(sub.feedback?.parts)
            ? sub.feedback.parts.find((item: any) => item?.part_id === part.id)
            : null;
          return {
            draftVersion: Number(sub.draft_version) || 1,
            workingLines: sanitiseLines(priorPart?.working_lines),
            feedback: priorFeedback || null,
          };
        }).filter((item: any) => item.workingLines.length > 0);
        const d = await diagnoseQuestion({
          question: composePartQuestion(stem, part),
          partId: part.id,
          markingGuideline: typeof part.marking_guideline === 'string' ? part.marking_guideline : null,
          workedSolution: typeof part.worked_solution === 'string' ? part.worked_solution : null,
          workingLines: myWorking,
          outcomeContext: outcomeContextForPart(part),
          priorParts,
          priorDrafts,
        });
        return {
          ...base,
          line_annotations: d.line_annotations,
          step_gaps: d.step_gaps,
          what_youve_done_well: d.holistic.what_youve_done_well,
          top_priority: d.holistic.top_priority,
          improvements: d.holistic.improvements,
          self_check: d.holistic.self_check,
          revision_progress: d.holistic.revision_progress,
          skill_assessment: Array.isArray(d.holistic.skill_assessment) ? d.holistic.skill_assessment : [],
          generation: d.generation,
          _teacher_trace: d.teacherTrace,
          _trace_context: d.traceContext,
        };
      }));
      console.log('[generate-maths-feedback] multi-part (', authoredParts.length, 'parts) in', Date.now() - tM0, 'ms');

      // feedback.parts drops skill_assessment and provenance. Per-part
      // provenance has one canonical home under feedback.generation.parts.
      feedback = buildMultipartMathsFeedback(partResults, authoredParts);
      feedbackTrace = {
        schema_version: 1,
        kind: 'maths_multipart',
        task_version: taskContext.task_version,
        parts: partResults.map((result, index) => {
          const context = result._trace_context;
          return {
            part_id: authoredParts[index]?.id || result.part_id,
            trace: buildFeedbackTraceEnvelope({
              trace: result._teacher_trace || null,
              guidanceHash: context?.guidanceHash || null,
              guidanceReferences: context?.guidanceReferences || [],
              outcomeReferences: context?.outcomeReferences
                || outcomeContextForPart(authoredParts[index]).references,
            }),
          };
        }),
      };
      // Collapse duplicate dimensions across parts into one signal each. A raw
      // flatMap produces multiple rows for the same dimension (e.g. M2 on parts
      // (a) and (b)), which then trips the (student, dimension) upsert cardinality
      // error in recordSkillSignals and silently drops the WHOLE submission's
      // skill rollup. aggregateSkillAssessments is the same collapse the essay
      // multi-question path uses.
      const merged = aggregateSkillAssessments(partResults.map((p) => p.skill_assessment || []));
      skillAssessment = merged.length > 0 ? merged : null;

      storedWorkingLines = null;
      storedPartWorking = authoredParts.map((part) => ({
        part_id: part.id,
        working_lines: pwMap.get(part.id)?.working_lines || [],
        input_mode: pwMap.get(part.id)?.input_mode || 'structured',
      }));
      storedQuestion = stem;
      draftText = authoredParts.map((part) => {
        const w = (pwMap.get(part.id)?.working_lines || []).map(flattenWorkingLine).join('\n');
        return `${part.label}\n${w || '(no working)'}`;
      }).join('\n\n');
      // Student-safe parts (this submission isn't graded yet) so the feedback
      // page can render the part text — never the worked solution.
      successWorking = { part_working: storedPartWorking, parts: studentPartsView(authoredParts, { isGraded: false }) };
    } else {
      // ---- Single-question path ----
      let question = stem;
      let questionWasReskinned = false;
      // Lesson Builder (maths): a no-guideline maths task may carry a re-skinned
      // question per student — evaluate against the version they actually answered.
      if (task.lesson_builder) {
        const { data: act } = await supabase
          .from('task_activities').select('activity, task_version')
          .eq('task_id', task_id).eq('student_id', user.id).maybeSingle();
        const activityIsCurrent = !!act
          && (Number(act.task_version) || 1) === (Number(task.task_version) || 1);
        const vq = activityIsCurrent && act.activity && typeof act.activity.question === 'string'
          ? act.activity.question.trim()
          : '';
        if (vq) { question = vq; questionWasReskinned = true; }
      }
      const markingGuideline = typeof task.marking_guideline === 'string' ? task.marking_guideline : null;
      // The worked solution is written for the BASE question; drop it if the
      // question was re-skinned for this student (it would mislead the diagnostic).
      const workedSolution = (!questionWasReskinned && typeof task.worked_solution === 'string' && task.worked_solution.trim())
        ? task.worked_solution
        : null;

      const lines = sanitiseLines(working_lines);
      if (lines.length === 0) {
        return res.status(400).json({ error: 'Add at least one line of working before submitting.' });
      }
      if (lines.length > MAX_LINES_SINGLE) {
        return res.status(400).json({ error: 'That\'s a lot of lines — please trim to under 60.' });
      }

      taskContext = buildTaskContextSnapshot({
        ...(task as any),
        question,
      });
      const priorDrafts = (priorSubs || [])
        .filter((sub: any) => priorMatchesContext(sub, taskContext))
        .map((sub: any) => ({
        draftVersion: Number(sub.draft_version) || 1,
        workingLines: sanitiseLines(sub.working_lines),
        feedback: sub.feedback || null,
      })).filter((item: any) => item.workingLines.length > 0);
      const d = await diagnoseQuestion({
        question,
        markingGuideline,
        workedSolution,
        workingLines: lines,
        outcomeContext: outcomeContextForPart(null),
        priorDrafts,
      });
      feedback = {
        kind: 'maths',
        line_annotations: d.line_annotations,
        step_gaps: d.step_gaps,
        what_youve_done_well: d.holistic.what_youve_done_well,
        top_priority: d.holistic.top_priority,
        improvements: d.holistic.improvements,
        self_check: d.holistic.self_check,
        revision_progress: d.holistic.revision_progress,
        generation: d.generation,
      };
      skillAssessment = Array.isArray(d.holistic.skill_assessment) ? d.holistic.skill_assessment : null;
      feedbackTrace = {
        schema_version: 1,
        kind: 'maths',
        task_version: taskContext.task_version,
        trace: buildFeedbackTraceEnvelope({
          trace: d.teacherTrace,
          guidanceHash: d.traceContext.guidanceHash,
          guidanceReferences: d.traceContext.guidanceReferences,
          outcomeReferences: d.traceContext.outcomeReferences,
        }),
      };

      storedQuestion = question;
      storedWorkingLines = lines;
      storedPartWorking = null;
      storedInputMode = (input_mode === 'freeform' || input_mode === 'talkthrough' || input_mode === 'photo') ? input_mode : 'structured';
      draftText = lines.map(flattenWorkingLine).join('\n');
      successWorking = { working_lines: lines };
    }

    skillAssessment = await resolveGuidanceIndependentSkillAssessment({
      guidance: feedbackGuidance,
      coupledAssessment: skillAssessment,
      generateIndependent: async () => {
        const cleanSignals = await generateInsightsSignals({
          course: task.course || null,
          question: isMultipart
            ? [
                stem,
                ...authoredParts.map((part) => `${part.label} ${part.text}`),
              ].filter(Boolean).join('\n')
            : storedQuestion,
          draft: draftText,
          family: 'maths',
          outcomes: taskOutcomeContext.text,
        });
        return cleanSignals.skill_assessment;
      },
      onIndependentError: (error) => {
        captureError(error, {
          stage: 'skill-assessment-independent-maths',
          task_id,
          user_id: user.id,
        });
      },
    });

    feedback.generation = {
      ...(feedback.generation || {}),
      task_version: taskContext.task_version,
    };

    const insertPayload: any = {
      student_id: user.id,
      task_id,
      question: storedQuestion,
      course: task.course || null,
      // draft_text is a flattened representation for markbook/insights; the
      // structured truth is in working_lines / part_working.
      draft_text: draftText,
      working_lines: storedWorkingLines,
      part_working: storedPartWorking,
      input_mode: storedInputMode,
      feedback,
      task_context: taskContext,
      feedback_trace: feedbackTrace,
      skill_assessment: skillAssessment,
      draft_version: draftVersion,
      keystroke_count: typeof keystroke_count === 'number' ? keystroke_count : null,
      paste_attempts_blocked: typeof paste_attempts_blocked === 'number' ? paste_attempts_blocked : null,
      typing_session_count: typeof typing_session_count === 'number' ? typing_session_count : null,
      total_typing_time_ms: typeof total_typing_time_ms === 'number' ? total_typing_time_ms : null,
      time_to_first_keystroke_ms: typeof time_to_first_keystroke_ms === 'number' ? time_to_first_keystroke_ms : null,
      student_attachments: Array.isArray(student_attachments) ? student_attachments.slice(0, 5) : [],
    };

    const successPayload = {
      feedback,
      ...successWorking,
      meta: {
        question: storedQuestion,
        course: task.course || null,
        title: task.title || null,
        task_id,
        draftVersion,
        maxDrafts: MAX_DRAFTS,
        taskContext: taskContextPublicMeta(taskContext),
      },
    };

    const { data: insertedSub, error: insertErr } = await supabase.from('submissions').insert(insertPayload).select('id').single();
    // 23505 = a concurrent/duplicate submit already stored this draft_version
    // (double-click). The unique index blocked the second row. Return only a
    // persisted maths-feedback winner and leave its request responsible for
    // side-effects; never run them twice from the loser.
    if (insertErr && (insertErr as any).code === '23505') {
      console.warn('[generate-maths-feedback] duplicate draft insert ignored (idempotent)', { task_id, user_id: user.id, draftVersion });
      const { data: persistedWinner, error: winnerErr } = await supabase
        .from('submissions')
        .select('feedback, working_lines, part_working, question, course, draft_version, submitted_for_marking, task_context')
        .eq('student_id', user.id)
        .eq('task_id', task_id)
        .eq('draft_version', draftVersion)
        .limit(1)
        .maybeSingle();
      if (winnerErr || !persistedWinner) {
        captureError(winnerErr || new Error('Duplicate winner not found'), {
          stage: 'submission-duplicate-read-maths',
          task_id,
          user_id: user.id,
        });
        return res.status(500).json({ error: 'Your submission was saved, but could not be reloaded. Please refresh.' });
      }
      const expectedKind = isMultipart ? 'maths_multipart' : 'maths';
      if (
        persistedWinner.submitted_for_marking === true
        || persistedWinner.feedback?.kind !== expectedKind
      ) {
        return res.status(409).json({
          code: 'SUBMISSION_STATE_CHANGED',
          error: 'This task was submitted or changed in another tab. Refresh to see its current state.',
        });
      }
      const persistedKind = persistedWinner.feedback?.kind;
      let persistedParts: any[] | null = null;
      if (persistedKind === 'maths_multipart') {
        if (Array.isArray(persistedWinner.feedback?.task_parts)) {
          persistedParts = persistedWinner.feedback.task_parts;
        } else {
          // Legacy rows do not prove which task wording the feedback saw.
          // Fail closed rather than combining a persisted winner with live
          // labels/text that a teacher may have changed while retaining IDs.
          return res.status(409).json({
            code: 'SUBMISSION_STATE_CHANGED',
            error: 'This maths task changed in another tab. Refresh to see its saved version.',
          });
        }
      }
      const persistedWorking = persistedKind === 'maths_multipart'
        ? {
            part_working: Array.isArray(persistedWinner.part_working)
              ? persistedWinner.part_working
              : [],
            parts: persistedParts || [],
          }
        : {
            working_lines: Array.isArray(persistedWinner.working_lines)
              ? persistedWinner.working_lines
              : [],
          };
      return res.status(200).json({
        feedback: persistedWinner.feedback,
        ...persistedWorking,
        meta: {
          ...successPayload.meta,
          question: persistedWinner.question ?? successPayload.meta.question,
          course: persistedWinner.course ?? successPayload.meta.course,
          draftVersion: Number(persistedWinner.draft_version) || draftVersion,
          taskContext: taskContextPublicMeta(persistedWinner.task_context),
        },
      });
    }
    if (insertErr) {
      captureError(insertErr, { stage: 'submission-insert-maths', task_id, user_id: user.id });
      return res.status(500).json({ error: 'Could not save your submission. Please try again.' });
    }

    // Post-submission side effects. Each swallows its own error so it can't
    // affect the feedback just produced, but they must finish before we respond:
    // on Vercel the instance freezes once the response is sent, tearing down any
    // in-flight socket. Collect and await in parallel rather than fire-and-forget.
    const bgWrites: PromiseLike<unknown>[] = [];

    // Fold the skill read into the student's rollup (the skill database). For a
    // multi-part submission this is the concat of every part's assessment.
    if (Array.isArray(skillAssessment) && skillAssessment.length > 0) {
      bgWrites.push(
        recordSkillSignals({
          supabase,
          studentId: user.id,
          discipline: skillDiscipline(task.course),
          family: 'maths',
          assessment: skillAssessment,
          submissionId: insertedSub?.id,
          taskId: task_id || null,
        }).catch(err => captureError(err, { stage: 'skill-rollup-maths', user_id: user.id, task_id }))
      );
    }

    // Mark longitudinal profile stale (kept, not deleted).
    bgWrites.push(
      supabase.from('student_profile_synthesis')
        .update({ stale: true })
        .eq('student_id', user.id)
        .then(({ error }) => {
          if (error) captureError(error, { stage: 'profile-cache-invalidate-maths', user_id: user.id });
        })
    );

    // Clear autosave row.
    bgWrites.push(
      supabase.from('draft_autosaves')
        .delete()
        .eq('student_id', user.id)
        .eq('task_id', task_id)
        .then(({ error }) => {
          if (error) captureError(error, { stage: 'autosave-clear-maths', task_id, user_id: user.id });
        })
    );

    // LTI AGS passback (no-op if task isn't LTI-linked).
    bgWrites.push(
      postCompletionIfLinked({
        taskId: task_id,
        studentId: user.id,
        comment: `Maths draft ${draftVersion} submitted via ProofReady`,
      }).catch(err => captureError(err, { stage: 'ags-passback-maths', task_id, user_id: user.id }))
    );

    await Promise.allSettled(bgWrites);

    return res.status(200).json(successPayload);
  } catch (err: any) {
    captureError(err, { stage: 'top-level-maths', task_id, user_id: user.id });
    return res.status(500).json({ error: 'Failed to generate maths feedback. Please try again.' });
  }
});
