import type { StructuredRubric } from './parse-rubric-with-ai.js';

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Converts the cached authoring-time rubric parse into stable feedback context.
 * Level/mark labels are deliberately omitted. For a levelled rubric we use the
 * strongest target descriptor only; mixing high-to-low descriptors invites
 * contradictory advice and accidental performance-level disclosure.
 */
export function formatStructuredRubricForFeedback(
  value: unknown,
): { text: string; kind: 'band' | 'criterion' } | null {
  const rubric = value as StructuredRubric | null;
  if (!rubric || (rubric.format !== 'band' && rubric.format !== 'criterion')) return null;

  if (rubric.format === 'criterion') {
    const criteria = Array.isArray(rubric.criteria) ? rubric.criteria : [];
    const lines = criteria
      .map((criterion, index) => {
        const name = clean(criterion?.name);
        const details = Array.isArray(criterion?.details)
          ? criterion.details.map(clean).filter(Boolean)
          : [];
        if (!name && !details.length) return '';
        return [
          `C${index + 1}. ${name || `Criterion ${index + 1}`}`,
          ...details.map((detail) => `   - ${detail}`),
        ].join('\n');
      })
      .filter(Boolean);
    return lines.length
      ? { kind: 'criterion', text: lines.join('\n') }
      : null;
  }

  const bands = Array.isArray(rubric.bands) ? rubric.bands : [];
  const strongest = bands.find((band) =>
    Array.isArray(band?.criteria) && band.criteria.some((item) => clean(item)),
  );
  const descriptors = strongest?.criteria?.map(clean).filter(Boolean) || [];
  if (!descriptors.length) return null;
  return {
    kind: 'band',
    text: [
      'TARGET QUALITY DIMENSIONS (performance labels and mark ranges removed):',
      ...descriptors.map((descriptor, index) => `D${index + 1}. ${descriptor}`),
    ].join('\n'),
  };
}

/**
 * Ensure every visible criterion has a stable identifier that the model must
 * copy back. This gives the server a deterministic way to prove that every
 * supplied criterion was covered exactly once.
 *
 * A raw levelled rubric is kept as one D1 reference unless it has already been
 * parsed into distinct target dimensions. Treating each performance level as a
 * separate criterion would produce repetitive and contradictory feedback.
 */
export function addStableCriterionIds(
  text: string | null | undefined,
  kind: 'band' | 'criterion',
): { text: string; ids: string[] } | null {
  const source = clean(text);
  if (!source) return null;

  const existing = Array.from(source.matchAll(/^\s*([CD]\d{1,2})\.\s+/gmi))
    .map((match) => match[1].toUpperCase());
  if (existing.length) {
    return { text: source, ids: Array.from(new Set(existing)) };
  }

  if (kind === 'band') {
    return {
      text: `D1. Target quality dimensions described in the supplied rubric:\n${source}`,
      ids: ['D1'],
    };
  }

  const lines = source.split(/\r?\n/).map(clean).filter(Boolean);
  const criteria = lines.length ? lines : [source];
  return {
    text: criteria.map((line, index) => `C${index + 1}. ${line}`).join('\n'),
    ids: criteria.map((_, index) => `C${index + 1}`),
  };
}

/**
 * Recover the canonical student-visible wording for each stable criterion ID.
 * The model judges status and writes feedback, but it does not get to rename a
 * teacher criterion. Continuation bullets are retained so structured rubrics
 * stay meaningful; the tool's 400-character field limit is applied here too.
 */
export function stableCriterionRequirements(
  text: string | null | undefined,
): Record<string, string> {
  const source = clean(text);
  if (!source) return {};

  const requirements: Record<string, string> = {};
  let currentId = '';
  let currentParts: string[] = [];
  const flush = () => {
    if (!currentId) return;
    const value = currentParts
      .map((part) => part.replace(/^\s*[-*•]\s*/, '').trim())
      .filter(Boolean)
      .join(' — ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 400)
      .trim();
    if (value) requirements[currentId] = value;
  };

  for (const line of source.split(/\r?\n/)) {
    const match = line.match(/^\s*([CD]\d{1,2})\.\s*(.*)$/i);
    if (match) {
      flush();
      currentId = match[1].toUpperCase();
      currentParts = [match[2]];
    } else if (currentId && line.trim()) {
      currentParts.push(line);
    }
  }
  flush();
  return requirements;
}
