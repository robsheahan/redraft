import Anthropic from '@anthropic-ai/sdk';
import { callTool } from '../lib/anthropic-tool-call.js';
import { getSupabase, authoritativeRole } from '../lib/auth.js';
import {
  CRITERIA_GENERATION_TOOL,
  buildCriteriaSystemPrompt,
  buildCriteriaUserPrompt,
  inferCriteriaKind,
  validateCriteriaGenerationInput,
  validateGeneratedCriteria,
} from '../lib/criteria-generation.js';
import { checkAndLogRateLimit } from '../lib/rate-limit.js';
import { captureError } from '../lib/sentry.js';
import { getDisciplineForCourse } from '../data/nesa-courses.js';
import { withHandler } from '../lib/with-handler.js';

const MODEL = 'claude-sonnet-5';

export default withHandler({ methods: ['POST'], label: 'generate-criteria' }, async (req, res, ctx) => {
  const user = ctx.user!;
  // Teacher-only: students could otherwise generate a marking view of their
  // own question — a soft bypass of "students never see the criteria".
  if (authoritativeRole(user) !== 'teacher') {
    return res.status(403).json({ error: 'Only teachers can generate marking criteria.' });
  }

  const inputResult = validateCriteriaGenerationInput(req.body);
  if (!inputResult.ok) return res.status(400).json({ error: inputResult.error });
  const input = inputResult.value;

  // Rate limit — teacher action, generous cap.
  const supabase = getSupabase();
  const rateLimit = await checkAndLogRateLimit(supabase, user.id, {
    endpoint: 'generate-criteria',
    perUserPerHour: 30,
    globalPerDay: 500,
  });
  if (!rateLimit.ok) {
    if (rateLimit.retryAfterSeconds) res.setHeader('Retry-After', String(rateLimit.retryAfterSeconds));
    return res.status(429).json({ error: rateLimit.reason || 'Rate limit exceeded. Please try again later.' });
  }

  const kind = inferCriteriaKind(input.totalMarks, input.question);
  const discipline = input.course ? getDisciplineForCourse(input.course) : null;
  const systemPrompt = buildCriteriaSystemPrompt({
    course: input.course,
    discipline,
    totalMarks: input.totalMarks,
    kind,
  });
  const baseUserPrompt = buildCriteriaUserPrompt(input, kind);

  const client = process.env.ANTHROPIC_API_KEY
    ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 0 })
    : undefined;

  try {
    let lastValidationError: Error | null = null;

    // A forced tool schema prevents most drift. One bounded regeneration
    // handles semantically invalid allocations (for example, criteria that
    // total 11 marks for a 10-mark task) without ever returning them to a
    // teacher.
    for (let generationAttempt = 1; generationAttempt <= 2; generationAttempt++) {
      const userPrompt = generationAttempt === 1
        ? baseUserPrompt
        : [
            baseUserPrompt,
            '',
            'Your previous structured result failed server validation.',
            `Validation issue: ${lastValidationError?.message || 'invalid criteria structure'}.`,
            'Return a fresh complete result that corrects the issue. Do not explain the correction.',
          ].join('\n');
      const result = await callTool({
        client,
        model: MODEL,
        max_tokens: 2600,
        system: systemPrompt,
        user: userPrompt,
        tool: CRITERIA_GENERATION_TOOL,
        requiredKeys: ['schema_version', 'rubric_kind', 'task_requirements', 'criteria'],
        label: generationAttempt === 1 ? 'criteria:generate' : 'criteria:generate-repair',
      });

      try {
        const validated = validateGeneratedCriteria(
          result.value,
          kind,
          input.totalMarks,
          input.outcomes,
          input.question,
        );
        return res.status(200).json({
          criteria_text: validated.criteria_text,
          criteria_structured: validated.criteria_structured,
          rubric_kind: validated.rubric_kind,
          criteria_generation: {
            schema_version: validated.schema_version,
            rubric_kind: validated.rubric_kind,
            task_requirements: validated.task_requirements,
            criteria: validated.criteria,
          },
          generation_meta: {
            source: 'generated',
            total_marks: input.totalMarks,
          },
        });
      } catch (err) {
        lastValidationError = err instanceof Error ? err : new Error(String(err));
      }
    }

    throw lastValidationError || new Error('Generated criteria failed validation');
  } catch (err: any) {
    captureError(err, { stage: 'generate-criteria', user_id: user.id });
    return res.status(502).json({
      error: 'The generated criteria did not pass the quality checks. Please try again.',
    });
  }
});
