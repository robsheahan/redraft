/**
 * AI-powered rubric parser.
 *
 * Replaces the brittle regex-based client parser for the storage path:
 * a teacher pastes their rubric in any reasonable shape, the model returns
 * a normalised structure, and we cache it on the task row. The renderer
 * uses this directly — no parsing on every page load, no failure when a
 * new format shows up.
 *
 * Returns null on any failure so the caller can fall back to the
 * client-side regex parser. Never throws.
 */

import Anthropic from '@anthropic-ai/sdk';
import { callTool } from './anthropic-tool-call.js';
import { RUBRIC_PARSE_TOOL } from './feedback-tools.js';

export interface StructuredBand {
  range: string;
  criteria: string[];
  /** Optional performance-level metadata, kept out of descriptor bullets. */
  letter?: string | null;
  label?: string | null;
}

export interface StructuredCriterion {
  /** Preserve an author-supplied stable ID (for example C1); never invent one. */
  id?: string;
  name: string;
  range: string;
  details: string[];
}

export interface StructuredRubric {
  format: 'band' | 'criterion';
  bands?: StructuredBand[];
  criteria?: StructuredCriterion[];
}

const SYSTEM_PROMPT = `You parse marking rubrics that NSW HSC teachers paste from various sources (Word, PDFs, Google Docs, websites). Pasted text often has lost its formatting — table cells glued together, line breaks missing, multi-hyphens in ranges. Your job is to recover the structure faithfully.

Rules:
1. PRESERVE the teacher's wording exactly. Do not paraphrase, summarise, or rewrite. Each descriptor must be verbatim from the input.
2. Choose 'band' format when the rubric organises descriptors by overall quality level with mark ranges (e.g. "17-20", "Band 5", "Grade A").
3. Choose 'criterion' format when the rubric lists separable assessment criteria (e.g. Knowledge, Analysis, Communication).
4. For band format, list bands HIGHEST range first. Put an author-supplied band letter (for example A) in "letter", a named performance level (for example Highly Developed) in "label", and marks only in "range". Do not mix either label into descriptor bullets. Each band's "criteria" array holds the descriptor points for that band — SPLIT each distinct point/sentence into its own array entry. If the teacher wrote a band's descriptor as a continuous paragraph that covers multiple separable qualities (e.g. one sentence about analysis, one about evidence, one about communication), split those into separate entries. The renderer shows each entry as a bullet, so multi-point descriptors must be multi-entry arrays. Only collapse into a single entry if the descriptor is genuinely one indivisible idea. Preserve the teacher's exact wording — split, don't paraphrase.
5. For criterion format, preserve the teacher's order. Preserve an explicit criterion identifier such as C1 in "id"; leave "id" absent if the input has no identifier. Each criterion's "details" array holds bullet/detail points (empty array if none).
6. Drop pure header rows like "Marks | Criteria", "Range | Descriptor", "Marking Criteria" — these are table headers, not content.
7. Normalise mark ranges so the dash is "–" (en-dash) — accept any of "21-25", "21–25", "21--25", "21 to 25" and output "21–25".
8. If the rubric is genuinely unstructured prose, choose the format that fits best and put the prose into a single band/criterion.`;

export const RUBRIC_LIMITS = {
  rawCharacters: 50_000,
  rows: 12,
  detailsPerRow: 12,
  totalDetails: 72,
  nameCharacters: 300,
  rangeCharacters: 40,
  labelCharacters: 100,
  detailCharacters: 1_500,
} as const;

function cleanString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normaliseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function isVerbatimSpan(rawText: string, value: string): boolean {
  const candidate = normaliseWhitespace(value);
  return !!candidate && normaliseWhitespace(rawText).includes(candidate);
}

function rangeNumbers(value: string): number[] {
  return Array.from(value.matchAll(/\d+(?:\.\d+)?/g), (match) => Number(match[0]));
}

/**
 * Ranges are the sole field the parser may normalise. Accept a range only when
 * the same one or two numeric endpoints occur as a range/allocation in the
 * teacher's source; all semantic wording is checked as a verbatim source span.
 */
function isGroundedRange(rawText: string, range: string): boolean {
  if (!range) return true;
  if (!/^\s*\(?\s*\d+(?:\.\d+)?(?:\s*(?:to|[-–—]{1,2})\s*\d+(?:\.\d+)?)?\s*(?:marks?)?\s*\)?\s*(?:marks?)?\s*$/i.test(range)) {
    return false;
  }
  const numbers = rangeNumbers(range);
  if (numbers.length < 1 || numbers.length > 2 || numbers.some(Number.isNaN)) return false;
  const escaped = numbers.map((number) => String(number).replace('.', '\\.'));
  const sourcePattern = numbers.length === 2
    ? new RegExp(`\\b${escaped[0]}\\s*(?:to|[-–—]{1,2})\\s*${escaped[1]}\\b`, 'i')
    : new RegExp(`\\b${escaped[0]}\\s*(?:marks?)?\\b`, 'i');
  return sourcePattern.test(rawText);
}

function groundedText(rawText: string, value: unknown, maxLength: number): string | null {
  const text = cleanString(value);
  if (!text || text.length > maxLength || !isVerbatimSpan(rawText, text)) return null;
  return text;
}

/**
 * Validate and trim the untrusted model result before it can be persisted.
 * Returning null is intentional: the caller then retains the raw teacher text
 * and uses the deterministic client fallback instead of storing invented copy.
 */
export function validateParsedRubric(
  rawText: string,
  value: unknown,
): StructuredRubric | null {
  if (!rawText.trim() || rawText.length > RUBRIC_LIMITS.rawCharacters) return null;
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Record<string, unknown>;

  if (candidate.format === 'band') {
    if (!Array.isArray(candidate.bands)
      || candidate.bands.length < 1
      || candidate.bands.length > RUBRIC_LIMITS.rows) return null;
    let totalDetails = 0;
    const bands: StructuredBand[] = [];
    for (const rawBand of candidate.bands) {
      if (!rawBand || typeof rawBand !== 'object') return null;
      const band = rawBand as Record<string, unknown>;
      const range = cleanString(band.range);
      if (!range || range.length > RUBRIC_LIMITS.rangeCharacters || !isGroundedRange(rawText, range)) {
        return null;
      }
      if (!Array.isArray(band.criteria)
        || band.criteria.length > RUBRIC_LIMITS.detailsPerRow) return null;
      const criteria: string[] = [];
      for (const rawDetail of band.criteria) {
        const detail = groundedText(rawText, rawDetail, RUBRIC_LIMITS.detailCharacters);
        if (!detail) return null;
        criteria.push(detail);
      }
      totalDetails += criteria.length;
      if (totalDetails > RUBRIC_LIMITS.totalDetails) return null;

      const letter = band.letter == null || cleanString(band.letter) === ''
        ? null
        : groundedText(rawText, band.letter, 20);
      const label = band.label == null || cleanString(band.label) === ''
        ? null
        : groundedText(rawText, band.label, RUBRIC_LIMITS.labelCharacters);
      if ((band.letter != null && cleanString(band.letter) && !letter)
        || (band.label != null && cleanString(band.label) && !label)) return null;
      bands.push({ range, criteria, ...(letter ? { letter } : {}), ...(label ? { label } : {}) });
    }
    return { format: 'band', bands };
  }

  if (candidate.format !== 'criterion'
    || !Array.isArray(candidate.criteria)
    || candidate.criteria.length < 1
    || candidate.criteria.length > RUBRIC_LIMITS.rows) return null;
  let totalDetails = 0;
  const criteria: StructuredCriterion[] = [];
  for (const rawCriterion of candidate.criteria) {
    if (!rawCriterion || typeof rawCriterion !== 'object') return null;
    const criterion = rawCriterion as Record<string, unknown>;
    const name = groundedText(rawText, criterion.name, RUBRIC_LIMITS.nameCharacters);
    const range = cleanString(criterion.range);
    if (!name
      || range.length > RUBRIC_LIMITS.rangeCharacters
      || !isGroundedRange(rawText, range)
      || !Array.isArray(criterion.details)
      || criterion.details.length > RUBRIC_LIMITS.detailsPerRow) return null;
    const details: string[] = [];
    for (const rawDetail of criterion.details) {
      const detail = groundedText(rawText, rawDetail, RUBRIC_LIMITS.detailCharacters);
      if (!detail) return null;
      details.push(detail);
    }
    totalDetails += details.length;
    if (totalDetails > RUBRIC_LIMITS.totalDetails) return null;

    const id = criterion.id == null || cleanString(criterion.id) === ''
      ? ''
      : groundedText(rawText, criterion.id, 30);
    if (criterion.id != null && cleanString(criterion.id) && !id) return null;
    criteria.push({ ...(id ? { id } : {}), name, range, details });
  }
  return { format: 'criterion', criteria };
}

export async function parseRubricWithAI(rawText: string): Promise<StructuredRubric | null> {
  if (!rawText || !rawText.trim() || rawText.length > RUBRIC_LIMITS.rawCharacters) return null;
  const client = process.env.ANTHROPIC_API_KEY
    ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 0 })
    : undefined;

  try {
    const result = await callTool<StructuredRubric>({
      client,
      model: 'claude-sonnet-5',
      max_tokens: 4000,
      system: SYSTEM_PROMPT,
      user: `Parse this marking rubric:\n\n${rawText}`,
      tool: RUBRIC_PARSE_TOOL,
    });
    const validated = validateParsedRubric(rawText, result.value);
    if (!validated) console.warn('[parse-rubric] rejected ungrounded or over-complex parse');
    return validated;
  } catch (err: any) {
    console.warn('[parse-rubric] AI parse failed:', err?.message || err);
    return null;
  }
}
