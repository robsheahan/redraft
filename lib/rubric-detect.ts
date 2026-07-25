/**
 * Server-side detection + cleanup for band/grade-style rubrics.
 *
 * Why this exists:
 * The model occasionally quoted teacher-supplied band labels back at the
 * student ("Grade C (13–16 marks): Sound knowledge…"), violating the
 * "no band/mark judgements in feedback" rule. The fix is structural —
 *   1. Skip Pass 2 (per-criterion strengths/improvements) for band rubrics,
 *      because each band is a quality level of the overall response, not
 *      a separable criterion.
 *   2. Strip the labels themselves from the criteria text passed to Pass 1,
 *      so the model has no concrete band/mark string to copy. Descriptor
 *      language is preserved, which keeps the quality-calibration signal.
 */

const NUMBER_RANGE_SOURCE = String.raw`\d{1,3}\s*[–—-]\s*\d{1,3}`;
const PAREN_RANGE_SOURCE = String.raw`\(\s*${NUMBER_RANGE_SOURCE}\s*(?:marks?)?\s*\)`;

/**
 * A range counts as a band marker only when it leads a line (optionally after
 * an A–G label). Criterion allocations usually put their marks after the
 * criterion name, for example "Analysis (3–5 marks)", and must not turn a
 * criterion list into a band rubric.
 */
function lineStartsWithBandMarker(line: string): boolean {
  const value = line.trim().replace(/^[•*]\s*/, '');
  if (!value) return false;

  if (/^(?:Band|Grade)\s+(?:[A-G]|\d{1,2})\b/i.test(value)) return true;

  const labelledParen = new RegExp(
    String.raw`^[A-G]\s*${PAREN_RANGE_SOURCE}(?:\s*(?:marks?)?)?\s*(?::|[–—-]|\s|$)`,
    'i',
  );
  if (labelledParen.test(value)) return true;

  const leadingParen = new RegExp(
    String.raw`^${PAREN_RANGE_SOURCE}\s*(?::|[–—-]|\s|$)`,
    'i',
  );
  if (leadingParen.test(value)) return true;

  const leadingBare = new RegExp(
    String.raw`^${NUMBER_RANGE_SOURCE}\s*(?:marks?)?\s*(?::|[–—-]|\s|$)`,
    'i',
  );
  return leadingBare.test(value);
}

/**
 * Heuristic: a rubric is "band-style" if at least two lines begin with a
 * band/grade label or mark range. This covers "(13–15 marks)" and the common
 * bare form "13–15 marks: Effective analysis", while avoiding ordinary
 * criterion allocations such as "Use of evidence (3–5 marks)".
 */
export function looksLikeBandRubric(text: string | null | undefined): boolean {
  if (!text) return false;
  const normalised = text
    .replace(/(\d{1,3})\s*-{2,}\s*(\d{1,3})/g, '$1–$2')
    .replace(/\r\n?/g, '\n');
  const markerCount = normalised
    .split('\n')
    .filter(lineStartsWithBandMarker)
    .length;
  return markerCount >= 2;
}

/**
 * Remove band/grade label prefixes and mark ranges from rubric text,
 * leaving the descriptor language intact. Output uses "- " bullets so
 * the model still sees a list of quality levels (highest to lowest as
 * teacher pasted), without any concrete label to quote back.
 *
 * Examples:
 *   "Grade A (21–25 marks): Extensive knowledge…"  → "- Extensive knowledge…"
 *   "Band 5 (17-20) Sophisticated evaluation…"     → "- Sophisticated evaluation…"
 *   "A (17–20): Strong response…"                  → "- Strong response…"
 *   "(13–15) Effective…"                           → "- Effective…"
 */
export function stripBandLabels(text: string): string {
  if (!text) return '';
  let out = text;

  // Normalise multi-hyphen ranges before pattern matching
  out = out.replace(/(\d{1,3})\s*-{2,}\s*(\d{1,3})/g, '$1–$2');

  // Drop a "Marking Criteria" / "Marking Rubric" header up top (the system
  // prompt already labels this section, so the redundant header just
  // confuses the model).
  out = out.replace(/^\s*marking\s*(rubric|criteria|guidelines?)\s*:?\s*\n?/i, '');

  // Strip band/grade labels that are followed by a mark-range paren:
  //   "Grade A (21–25 marks):" / "Band 5 (17-20)" / "A (17–20):"
  // These are the labels the model copy-pastes. Replace with "\n- " so
  // the descriptor that follows becomes a clean bullet.
  out = out.replace(
    /(?:(?:Band|Grade)\s+)?(?:[A-G]|\d{1,3})?\s*\(\s*\d{1,3}\s*[–—-]\s*\d{1,3}\s*(?:marks?)?\s*\)\s*(?:marks?)?\s*[:–—-]?\s*/gi,
    '\n- ',
  );

  // Strip a bare line-leading mark range:
  //   "17–20 marks: Analyses perceptively" / "13-16: Explains clearly"
  // The line-start requirement deliberately leaves criterion allocations such
  // as "Use of evidence (3–5 marks)" untouched.
  out = out.replace(
    /(?:^|\n)\s*[•*]?\s*\d{1,3}\s*[–—-]\s*\d{1,3}\s*(?:marks?)?\s*[:–—-]?\s*/gi,
    '\n- ',
  );

  // Strip any remaining bare "Grade X" / "Band X" prefixes (no parens),
  // e.g. "Grade A: Extensive…"
  out = out.replace(/(?:^|\n)\s*(?:Band|Grade)\s+(?:[A-G]|\d{1,2})\s*[:\-]?\s*/gi, '\n- ');

  // Tidy
  out = out
    .replace(/^[\s\n]+/, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^-\s*$/gm, '')
    .trim();

  return out;
}
