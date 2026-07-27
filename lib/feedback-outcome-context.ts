import {
  buildOutcomePromptContext,
  type NormaliseTaskOutcomesOptions,
  type TaskOutcome,
} from './task-outcomes.js';

export interface FeedbackOutcomeReference {
  promptId: string;
  sourceOutcomeId: string;
  code: string | null;
  descriptor: string | null;
  resolved: boolean;
}

export interface FeedbackOutcomeContext {
  text: string;
  lines: string[];
  promptIds: string[];
  /** O# references with supplied descriptors, safe for assessable trace claims. */
  traceIds: string[];
  references: FeedbackOutcomeReference[];
  outcomes: TaskOutcome[];
  warnings: string[];
}

/**
 * Give feedback models short O# handles while retaining a deterministic map to
 * the canonical task outcome ID. This keeps tool traces compact without making
 * array position part of persisted curriculum data.
 */
export function buildFeedbackOutcomeContext(
  raw: unknown,
  options: NormaliseTaskOutcomesOptions = {},
): FeedbackOutcomeContext {
  const context = buildOutcomePromptContext(raw, options);
  const references = context.outcomes.map((outcome, index) => ({
    promptId: `O${index + 1}`,
    sourceOutcomeId: outcome.id,
    code: outcome.code || null,
    descriptor: outcome.descriptor || null,
    resolved: !!outcome.descriptor,
  }));
  const lines = references.map((reference) => {
    const code = reference.code ? ` [${reference.code}]` : '';
    const descriptor = reference.descriptor
      || '(descriptor not supplied — do not infer requirements from this code alone)';
    return `- ${reference.promptId}${code}: ${descriptor}`;
  });
  return {
    text: lines.length ? lines.join('\n') : 'Not specified',
    lines,
    promptIds: references.map((reference) => reference.promptId),
    traceIds: references
      .filter((reference) => reference.resolved)
      .map((reference) => reference.promptId),
    references,
    outcomes: context.outcomes,
    warnings: context.issues
      .filter((item) => item.severity === 'warning')
      .map((item) => item.message),
  };
}
