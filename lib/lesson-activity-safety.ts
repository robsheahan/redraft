/**
 * Deterministic safety checks for student-facing Lesson Differentiator output.
 *
 * Model prompts and the maths verifier carry the semantic judgement. These
 * helpers enforce the mechanical boundaries that should never depend on a
 * model: bounded text, bounded list sizes, no deficit labels, and no no-op or
 * runaway-length maths "re-skins".
 */

const DEFICIT_FRAMING_RE =
  /\bbecause you\b|\bweakness(es)?\b|\byou struggle\b|\byou'?re?\s+(weak|struggling)\b|\byou lack\b|\bdeficit\b|\bband\s*\d|\b(emerging|developing|consolidating|secure|extending)\s+level\b/i;

const MAX_FOCUS_CHARS = 240;
const MAX_SCAFFOLD_CHARS = 320;
const MAX_EXTENSION_CHARS = 600;
const MAX_RESKIN_CHARS = 5_000;

function boundedText(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (!text || text.length > maxChars) return '';
  return text;
}

export function safeStudentFocus(value: unknown): string {
  const text = boundedText(value, MAX_FOCUS_CHARS);
  return text && !DEFICIT_FRAMING_RE.test(text) ? text : '';
}

export function safeScaffolding(value: unknown, maxItems: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => boundedText(item, MAX_SCAFFOLD_CHARS))
    .filter(Boolean)
    .slice(0, maxItems);
}

export function safeExtension(value: unknown): string {
  return boundedText(value, MAX_EXTENSION_CHARS);
}

function comparableQuestion(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLocaleLowerCase('en-AU');
}

/**
 * A differentiated maths question must be a real, bounded variant. Semantic
 * equivalence and solvability are enforced separately by the verifier.
 */
export function safeMathsReskin(original: unknown, candidate: unknown): string {
  const originalText = boundedText(original, MAX_RESKIN_CHARS);
  const candidateText = boundedText(candidate, MAX_RESKIN_CHARS);
  if (!originalText || !candidateText) return '';
  if (comparableQuestion(originalText) === comparableQuestion(candidateText)) return '';

  // Re-skinning should remain recognisably close to the teacher's question.
  // Allow ample room for a changed context, while rejecting a model that turns
  // a short prompt into a worksheet or explanation.
  const relativeLimit = Math.max(originalText.length * 3, originalText.length + 1_000);
  if (candidateText.length > relativeLimit) return '';
  return candidateText;
}
