import {
  normaliseFeedbackGuidance,
  type FeedbackGuidanceInput,
} from './feedback-guidance.js';

/**
 * Teacher guidance is allowed to steer student-facing feedback, but it must not
 * alter the longitudinal proficiency record. A task with any guidance therefore
 * needs a separate model pass whose inputs contain only the published task,
 * bounded outcomes and the student's work.
 */
export function guidanceNeedsIndependentSkillPass(
  guidance: FeedbackGuidanceInput,
): boolean {
  const normalised = normaliseFeedbackGuidance(guidance).guidance;
  return normalised.safe_to_mention.length > 0
    || normalised.private_anchors.length > 0;
}

export async function resolveGuidanceIndependentSkillAssessment(options: {
  guidance: FeedbackGuidanceInput;
  coupledAssessment: unknown;
  generateIndependent: () => Promise<unknown>;
  onIndependentError?: (error: unknown) => void;
}): Promise<unknown[] | null> {
  if (!guidanceNeedsIndependentSkillPass(options.guidance)) {
    return Array.isArray(options.coupledAssessment)
      ? options.coupledAssessment
      : null;
  }

  try {
    const independent = await options.generateIndependent();
    return Array.isArray(independent) ? independent : null;
  } catch (error) {
    options.onIndependentError?.(error);
    // Never fall back to the guidance-exposed assessment. Missing data is safer
    // than silently recording a teacher-requested emphasis as student ability.
    return null;
  }
}
