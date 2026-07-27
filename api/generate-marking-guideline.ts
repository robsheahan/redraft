/**
 * AI-generated marking guideline for one mathematics question.
 *
 * The provider returns a forced structured ladder. The server verifies every
 * cumulative mark from the task total down to one, then formats the editable
 * plain text teachers already use.
 */

import Anthropic from '@anthropic-ai/sdk';
import { callTool } from '../lib/anthropic-tool-call.js';
import { getSupabase, authoritativeRole } from '../lib/auth.js';
import { checkAndLogRateLimit } from '../lib/rate-limit.js';
import { captureError } from '../lib/sentry.js';
import {
  MARKING_GUIDELINE_TOOL,
  buildMarkingGuidelineSystemPrompt,
  buildMarkingGuidelineUserPrompt,
  inferMathsStage,
  validateMarkingGuidelineCandidate,
  validateMarkingGuidelineInput,
} from '../lib/marking-guideline-generation.js';
import { withHandler } from '../lib/with-handler.js';

const MODEL = 'claude-sonnet-5';

export default withHandler({ methods: ['POST'], label: 'generate-marking-guideline' }, async (req, res, ctx) => {
  const user = ctx.user!;
  // Teacher-only: students could otherwise generate a marking guideline for
  // their own task's question — a soft bypass of "students never see it".
  if (authoritativeRole(user) !== 'teacher') {
    return res.status(403).json({ error: 'Only teachers can generate marking guidelines.' });
  }

  const inputResult = validateMarkingGuidelineInput(req.body);
  if (!inputResult.ok) return res.status(400).json({ error: inputResult.error });
  const input = inputResult.value;

  const supabase = getSupabase();
  const rateLimit = await checkAndLogRateLimit(supabase, user.id, {
    endpoint: 'generate-marking-guideline',
    perUserPerHour: 30,
    globalPerDay: 500,
  });
  if (!rateLimit.ok) {
    if (rateLimit.retryAfterSeconds) res.setHeader('Retry-After', String(rateLimit.retryAfterSeconds));
    return res.status(429).json({ error: rateLimit.reason || 'Rate limit exceeded. Please try again later.' });
  }

  const stage = inferMathsStage(input.outcomes, input.course);
  const systemPrompt = buildMarkingGuidelineSystemPrompt({
    course: input.course,
    totalMarks: input.totalMarks,
    stage,
  });
  const baseUserPrompt = buildMarkingGuidelineUserPrompt(input);

  const client = process.env.ANTHROPIC_API_KEY
    ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 0 })
    : undefined;

  try {
    let lastValidationError: Error | null = null;
    for (let generationAttempt = 1; generationAttempt <= 2; generationAttempt++) {
      const userPrompt = generationAttempt === 1
        ? baseUserPrompt
        : [
            baseUserPrompt,
            '',
            'Your previous structured result failed server validation.',
            `Validation issue: ${lastValidationError?.message || 'invalid marking-guideline structure'}.`,
            'Return a fresh complete result that corrects the issue. Do not explain the correction.',
          ].join('\n');
      const result = await callTool({
        client,
        model: MODEL,
        max_tokens: 3200,
        system: systemPrompt,
        user: userPrompt,
        tool: MARKING_GUIDELINE_TOOL,
        requiredKeys: ['schema_version', 'lines'],
        label: generationAttempt === 1
          ? 'maths:marking-guideline'
          : 'maths:marking-guideline-repair',
      });

      try {
        const validated = validateMarkingGuidelineCandidate(result.value, input.totalMarks, stage);
        return res.status(200).json({
          marking_guideline: validated.text,
          stage,
          marking_guideline_structured: {
            schema_version: validated.schema_version,
            stage: validated.stage,
            lines: validated.lines,
          },
        });
      } catch (err) {
        lastValidationError = err instanceof Error ? err : new Error(String(err));
      }
    }

    throw lastValidationError || new Error('Generated marking guideline failed validation');
  } catch (err: any) {
    captureError(err, { stage: 'generate-marking-guideline', user_id: user.id });
    return res.status(502).json({
      error: 'The generated marking guideline did not pass the quality checks. Please try again.',
    });
  }
});

export {
  buildMarkingGuidelineSystemPrompt as buildSystemPrompt,
  buildMarkingGuidelineUserPrompt as buildUserPrompt,
};
