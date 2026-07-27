/**
 * Syllabus-outcome normalisation and validation.
 *
 * The tasks table historically stored `outcomes` as unconstrained jsonb:
 * usually `string[]`, occasionally structured objects, and sometimes a whole
 * pasted outcomes table in one string. This module is the compatibility
 * boundary for that data. It deliberately contains no official descriptors:
 * callers may provide a catalogue resolver, but an unresolved code is never
 * assigned a model-invented meaning.
 *
 * Canonical storage shape:
 *   {
 *     id: "SC5-WS-01",
 *     code: "SC5-WS-01",
 *     descriptor: "selects and uses ...",
 *     syllabus: {
 *       id: "science-7-10-2023",
 *       title: "Science 7–10",
 *       version: "2023",
 *       year: 2023,
 *       stage: "5",
 *       course: "Science",
 *       source_url: "https://..."
 *     },
 *     source: "catalogue"
 *   }
 *
 * `code`, `descriptor`, `syllabus` and `source` are optional for backwards
 * compatibility, but every accepted outcome has at least a code or descriptor
 * and always receives a stable `id`.
 */

export const MAX_TASK_OUTCOMES = 12;
export const MAX_OUTCOMES_PER_QUESTION = 12;
export const MAX_OUTCOME_CODE_LENGTH = 64;
export const MAX_OUTCOME_DESCRIPTOR_LENGTH = 1000;
export const MAX_OUTCOME_ID_LENGTH = 96;
export const MAX_SYLLABUS_TEXT_LENGTH = 200;
export const MAX_SYLLABUS_URL_LENGTH = 1000;

/**
 * Covers both older NSW codes (PDHPE12-1, MA5.3-1, SC5-7WS) and current
 * segmented forms (SC5-WS-01, MAO-WM-01, MST-12-S1-01, PW-LSWS-01).
 *
 * This validates shape only. It does not claim that a syntactically valid code
 * exists in a particular syllabus; that is the catalogue resolver's job.
 */
export const NSW_OUTCOME_CODE_RE =
  /^[A-Z][A-Z0-9]{1,11}(?:\.\d{1,2})?(?:-[A-Z0-9]{1,12}){1,4}$/;

export type OutcomeSource = 'catalogue' | 'teacher' | 'legacy';
export type OutcomeCourseFamily =
  | 'English'
  | 'Mathematics'
  | 'Science'
  | 'HSIE'
  | 'Creative Arts'
  | 'PDHPE'
  | 'TAS'
  | 'Languages'
  | 'VET';

export interface OutcomeSyllabusRef {
  id?: string;
  title?: string;
  version?: string;
  year?: number;
  stage?: string;
  course?: string;
  source_url?: string;
}

/**
 * Trusted server-assigned provenance for an official catalogue selection.
 * Normalisation intentionally does not accept this object from client input;
 * save paths reattach it only after resolving the outcome against the selected
 * syllabus.
 */
export interface OutcomeCatalogueProvenance {
  provider: 'nesa_nsw_curriculum_kontent';
  official_outcome_id: string;
  syllabus_system_id: string;
  syllabus_taxonomy_codename: string;
  workflow_step: 'published';
  last_modified: string;
  fetched_at: string;
}

export interface TaskOutcome {
  /** Stable reference used by per-question mappings and structured AI output. */
  id: string;
  code?: string;
  descriptor?: string;
  syllabus?: OutcomeSyllabusRef;
  /**
   * Provenance only. A `catalogue` value is not itself proof that a descriptor
   * is official; write paths should pass a trusted catalogue resolver when
   * they need that guarantee.
   */
  source?: OutcomeSource;
  /** Present only on an official outcome canonicalised by the server. */
  catalogue?: OutcomeCatalogueProvenance;
}

export interface OutcomeCatalogueEntry {
  id?: string;
  code: string;
  descriptor: string;
  syllabus?: OutcomeSyllabusRef;
  /** Optional exact/course-family validation data supplied by a future catalogue. */
  courses?: string[];
}

export type OutcomeCatalogueResolver =
  (normalisedCode: string) => OutcomeCatalogueEntry | null | undefined;

export interface CourseMatchContext {
  expectedCourse: string;
  expectedFamily: OutcomeCourseFamily | null;
  outcome: TaskOutcome;
  resolved: OutcomeCatalogueEntry | null;
}

export type OutcomeCourseMatcher =
  (context: CourseMatchContext) =>
    | boolean
    | null
    | undefined
    | { matches: boolean; reason?: string };

export type TaskOutcomeIssueSeverity = 'error' | 'warning';

export interface TaskOutcomeIssue {
  severity: TaskOutcomeIssueSeverity;
  code:
    | 'invalid_container'
    | 'invalid_entry'
    | 'too_many_outcomes'
    | 'invalid_code'
    | 'invalid_id'
    | 'missing_outcome'
    | 'descriptor_required'
    | 'descriptor_too_long'
    | 'metadata_truncated'
    | 'invalid_source_url'
    | 'catalogue_error'
    | 'catalogue_code_mismatch'
    | 'catalogue_descriptor_replaced'
    | 'duplicate_outcome'
    | 'conflicting_descriptor'
    | 'course_mismatch'
    | 'invalid_mapping'
    | 'unknown_question'
    | 'unknown_outcome_reference'
    | 'too_many_question_outcomes';
  message: string;
  index?: number;
  outcome_id?: string;
  question_id?: string;
}

export interface NormaliseTaskOutcomesOptions {
  maxOutcomes?: number;
  /**
   * When true, a bare code remains in the result for safe legacy display but
   * makes `ok=false`. Editors should use true; read paths may use false.
   */
  requireDescriptors?: boolean;
  expectedCourse?: string | null;
  expectedCourseFamily?: OutcomeCourseFamily | null;
  catalogueResolver?: OutcomeCatalogueResolver;
  courseMatcher?: OutcomeCourseMatcher;
  courseMismatchSeverity?: TaskOutcomeIssueSeverity;
}

export interface TaskOutcomesResult {
  ok: boolean;
  outcomes: TaskOutcome[];
  issues: TaskOutcomeIssue[];
  truncated: boolean;
}

interface LocatedCode {
  code: string;
  start: number;
  end: number;
}

interface ParsedEntry {
  id?: string;
  code?: string;
  descriptor?: string;
  syllabus?: OutcomeSyllabusRef;
  source: OutcomeSource;
}

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/;
const CODE_SCAN_RE =
  /[A-Z][A-Z0-9]{1,11}(?:\.\d{1,2})?(?:\s*[-–—]\s*[A-Z0-9]{1,12}(?![a-z])){1,4}/g;
const LEADING_CODE_FALLBACK_RE =
  /^([A-Za-z][A-Za-z0-9]{1,11}(?:\.\d{1,2})?(?:\s*[-–—]\s*[A-Za-z0-9]{1,12}){1,4})(?=$|[\s:|–—-])/;

function issue(
  issues: TaskOutcomeIssue[],
  value: Omit<TaskOutcomeIssue, 'severity'> & { severity?: TaskOutcomeIssueSeverity },
): void {
  issues.push({ severity: value.severity || 'error', ...value });
}

function cleanWhitespace(value: unknown): string {
  return typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
    : '';
}

function cleanCodeCandidate(value: unknown): string {
  return cleanWhitespace(value)
    .toUpperCase()
    .replace(/[–—]/g, '-')
    .replace(/\s*-\s*/g, '-');
}

export function normaliseOutcomeCode(value: unknown): string | null {
  const code = cleanCodeCandidate(value);
  if (
    !code
    || code.length > MAX_OUTCOME_CODE_LENGTH
    || !/\d/.test(code)
    || !NSW_OUTCOME_CODE_RE.test(code)
  ) {
    return null;
  }
  return code;
}

export function isOutcomeCode(value: unknown): boolean {
  return normaliseOutcomeCode(value) !== null;
}

function scanOutcomeCodes(text: string): LocatedCode[] {
  const matches: LocatedCode[] = [];
  for (const match of text.matchAll(CODE_SCAN_RE)) {
    const raw = match[0];
    const start = match.index ?? -1;
    if (start < 0) continue;
    const previous = start > 0 ? text[start - 1] : '';
    const next = text[start + raw.length] || '';
    if (previous && /[A-Z0-9]/.test(previous)) continue;
    // Lowercase immediately after a match means the regex consumed part of a
    // glued descriptor. Backtracking in CODE_SCAN_RE normally avoids it; retain
    // this belt-and-braces boundary check.
    if (next && /[a-z0-9]/.test(next)) continue;
    const code = normaliseOutcomeCode(raw);
    if (code) matches.push({ code, start, end: start + raw.length });
  }
  return matches;
}

function isNoiseLine(line: string): boolean {
  const stripped = line
    .replace(/nesa/gi, '')
    .replace(/syllabus\s+outcomes?(\s+assessed)?:?/gi, '')
    .replace(/^outcomes?(\s+assessed)?:?$/gi, '')
    .replace(/outcome\s+code:?/gi, '')
    .replace(/descriptors?:?/gi, '')
    .replace(/[\s:|.\-–—]+/g, '')
    .trim();
  return stripped.length === 0;
}

function stripEntryDecoration(value: string): string {
  return value
    .replace(/^\s*[-*•]\s*/, '')
    .replace(/\s+$/, '')
    .trim();
}

/**
 * Split a legacy textarea/blob into outcome entries, including flat clipboard
 * text where line breaks between current NSW codes were lost.
 */
export function splitOutcomeText(raw: unknown): string[] {
  const text = typeof raw === 'string' ? raw.replace(/\r\n?/g, '\n').trim() : '';
  if (!text) return [];
  const codes = scanOutcomeCodes(text);
  const entries: string[] = [];

  if (codes.length > 0) {
    const prefix = stripEntryDecoration(text.slice(0, codes[0].start));
    if (prefix) {
      prefix
        .split('\n')
        .map(stripEntryDecoration)
        .filter((line) => line && !isNoiseLine(line))
        .forEach((line) => entries.push(line));
    }
    codes.forEach((located, index) => {
      const nextStart = index + 1 < codes.length ? codes[index + 1].start : text.length;
      const segment = stripEntryDecoration(text.slice(located.start, nextStart));
      if (segment && !isNoiseLine(segment)) entries.push(segment);
    });
    return entries;
  }

  return text
    .split('\n')
    .map(stripEntryDecoration)
    .filter((line) => line && !isNoiseLine(line));
}

function extractLeadingCode(value: string): { code: string; rest: string } | null {
  const exact = scanOutcomeCodes(value).find((match) => match.start === 0);
  if (exact) {
    return {
      code: exact.code,
      rest: value.slice(exact.end).replace(/^[\s:|–—-]+/, '').trim(),
    };
  }

  // Accept a lowercase/manually typed code when it has an ordinary delimiter.
  // The strict normaliser still decides whether the candidate is a valid shape.
  const fallback = value.match(LEADING_CODE_FALLBACK_RE);
  const code = fallback ? normaliseOutcomeCode(fallback[1]) : null;
  if (!fallback || !code) return null;
  return {
    code,
    rest: value.slice(fallback[0].length).replace(/^[\s:|–—-]+/, '').trim(),
  };
}

function cleanLimitedText(
  raw: unknown,
  max: number,
  issues: TaskOutcomeIssue[],
  index: number,
  label: string,
): string | undefined {
  const text = cleanWhitespace(raw);
  if (!text) return undefined;
  if (text.length <= max) return text;
  issue(issues, {
    severity: label === 'descriptor' ? 'error' : 'warning',
    code: label === 'descriptor' ? 'descriptor_too_long' : 'metadata_truncated',
    message: `${label[0].toUpperCase()}${label.slice(1)} is longer than ${max} characters.`,
    index,
  });
  return text.slice(0, max).trim();
}

function cleanSourceUrl(
  raw: unknown,
  issues: TaskOutcomeIssue[],
  index: number,
): string | undefined {
  const text = cleanLimitedText(raw, MAX_SYLLABUS_URL_LENGTH, issues, index, 'source URL');
  if (!text) return undefined;
  try {
    const url = new URL(text);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Unsupported protocol');
    return url.toString();
  } catch {
    issue(issues, {
      severity: 'warning',
      code: 'invalid_source_url',
      message: 'Outcome source URL must be an absolute HTTP(S) URL.',
      index,
    });
    return undefined;
  }
}

function cleanYear(raw: unknown): number | undefined {
  const year = Number(raw);
  return Number.isInteger(year) && year >= 1900 && year <= 2200 ? year : undefined;
}

function normaliseSyllabus(
  raw: Record<string, any>,
  issues: TaskOutcomeIssue[],
  index: number,
): OutcomeSyllabusRef | undefined {
  const nested = raw.syllabus && typeof raw.syllabus === 'object' && !Array.isArray(raw.syllabus)
    ? raw.syllabus as Record<string, unknown>
    : {};
  const syllabusText = typeof raw.syllabus === 'string' ? raw.syllabus : undefined;
  const syllabus: OutcomeSyllabusRef = {};

  syllabus.id = cleanLimitedText(
    nested.id ?? raw.syllabus_id,
    MAX_SYLLABUS_TEXT_LENGTH,
    issues,
    index,
    'syllabus id',
  );
  syllabus.title = cleanLimitedText(
    nested.title ?? syllabusText ?? raw.syllabus_title,
    MAX_SYLLABUS_TEXT_LENGTH,
    issues,
    index,
    'syllabus title',
  );
  syllabus.version = cleanLimitedText(
    nested.version ?? raw.syllabus_version,
    MAX_SYLLABUS_TEXT_LENGTH,
    issues,
    index,
    'syllabus version',
  );
  syllabus.year = cleanYear(nested.year ?? raw.syllabus_year);
  syllabus.stage = cleanLimitedText(
    nested.stage ?? raw.stage,
    MAX_SYLLABUS_TEXT_LENGTH,
    issues,
    index,
    'stage',
  );
  syllabus.course = cleanLimitedText(
    nested.course ?? raw.course,
    MAX_SYLLABUS_TEXT_LENGTH,
    issues,
    index,
    'course',
  );
  syllabus.source_url = cleanSourceUrl(
    nested.source_url ?? nested.sourceUrl ?? raw.source_url ?? raw.sourceUrl,
    issues,
    index,
  );

  Object.keys(syllabus).forEach((key) => {
    if (syllabus[key as keyof OutcomeSyllabusRef] === undefined) {
      delete syllabus[key as keyof OutcomeSyllabusRef];
    }
  });
  return Object.keys(syllabus).length > 0 ? syllabus : undefined;
}

function parseStringEntry(
  raw: string,
  issues: TaskOutcomeIssue[],
  index: number,
): ParsedEntry | null {
  const value = stripEntryDecoration(raw);
  if (!value || isNoiseLine(value)) return null;
  const leading = extractLeadingCode(value);
  const descriptor = cleanLimitedText(
    leading ? leading.rest : value,
    MAX_OUTCOME_DESCRIPTOR_LENGTH,
    issues,
    index,
    'descriptor',
  );
  return {
    code: leading?.code,
    descriptor,
    source: 'legacy',
  };
}

function parseObjectEntry(
  raw: Record<string, any>,
  issues: TaskOutcomeIssue[],
  index: number,
): ParsedEntry | null {
  const rawCode = cleanWhitespace(raw.code ?? raw.outcome_code ?? raw.outcomeCode);
  let code: string | undefined;
  if (rawCode) {
    code = normaliseOutcomeCode(rawCode) || undefined;
    if (!code) {
      issue(issues, {
        code: 'invalid_code',
        message: `Outcome code “${rawCode.slice(0, 80)}” is not a supported NSW-style code.`,
        index,
      });
    }
  }

  const descriptor = cleanLimitedText(
    raw.descriptor ?? raw.description ?? raw.text,
    MAX_OUTCOME_DESCRIPTOR_LENGTH,
    issues,
    index,
    'descriptor',
  );
  const providedId = cleanWhitespace(raw.id);
  let id: string | undefined;
  if (providedId) {
    if (providedId.length <= MAX_OUTCOME_ID_LENGTH && SAFE_ID_RE.test(providedId)) {
      id = providedId;
    } else {
      issue(issues, {
        severity: 'warning',
        code: 'invalid_id',
        message: 'Outcome id was invalid and has been replaced with a stable derived id.',
        index,
      });
    }
  }

  if (!code && !descriptor) {
    issue(issues, {
      code: 'missing_outcome',
      message: 'Each outcome needs a valid code, a descriptor, or both.',
      index,
    });
    return null;
  }

  const storedSource: OutcomeSource | undefined =
    raw.source === 'catalogue' || raw.source === 'teacher' || raw.source === 'legacy'
      ? raw.source
      : undefined;

  return {
    id,
    code,
    descriptor,
    syllabus: normaliseSyllabus(raw, issues, index),
    // Preserve recognised provenance on a structured round-trip. Catalogue
    // resolution below still replaces a descriptor only when a trusted
    // resolver confirms the code.
    source: storedSource || 'teacher',
  };
}

function flattenRawEntries(
  raw: unknown,
  issues: TaskOutcomeIssue[],
): Array<string | Record<string, any>> {
  if (raw === null || raw === undefined || raw === '') return [];
  const values = Array.isArray(raw) ? raw : [raw];
  if (!Array.isArray(raw) && typeof raw !== 'string' && (typeof raw !== 'object' || !raw)) {
    issue(issues, {
      code: 'invalid_container',
      message: 'Outcomes must be an array, a structured outcome, or pasted text.',
    });
    return [];
  }

  const flattened: Array<string | Record<string, any>> = [];
  values.forEach((value, index) => {
    if (typeof value === 'string') {
      flattened.push(...splitOutcomeText(value));
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      flattened.push(value as Record<string, any>);
    } else {
      issue(issues, {
        code: 'invalid_entry',
        message: `Outcome ${index + 1} must be text or a structured object.`,
        index,
      });
    }
  });
  return flattened;
}

function fnv1a(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function derivedOutcomeId(entry: Pick<ParsedEntry, 'code' | 'descriptor'>): string {
  if (entry.code) return entry.code;
  return `custom-${fnv1a(cleanWhitespace(entry.descriptor).toLowerCase())}`;
}

function mergeSyllabus(
  first?: OutcomeSyllabusRef,
  second?: OutcomeSyllabusRef,
): OutcomeSyllabusRef | undefined {
  if (!first && !second) return undefined;
  return { ...(second || {}), ...(first || {}) };
}

function normaliseCourseName(value: string): string {
  return value
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^(?:hsc|preliminary|year\s+\d{1,2})\s+/, '')
    .trim();
}

function courseNamesMatch(expected: string, allowed: string): boolean {
  return normaliseCourseName(expected) === normaliseCourseName(allowed);
}

/** Conservative family inference used only for mismatch warnings. */
export function inferOutcomeCourseFamily(codeValue: unknown): OutcomeCourseFamily | null {
  const code = normaliseOutcomeCode(codeValue);
  if (!code) return null;
  if (/^(?:MA[A-Z0-9.]*-|MST-)/.test(code)) return 'Mathematics';
  if (/^EN[A-Z0-9.]*-/.test(code)) return 'English';
  if (/^SC[A-Z0-9.]*-/.test(code)) return 'Science';
  if (/^(?:PD[A-Z0-9.]*-|HMS-)/.test(code)) return 'PDHPE';
  return null;
}

/** Conservative course-family inference; ambiguous course names return null. */
export function inferCourseFamily(courseValue: unknown): OutcomeCourseFamily | null {
  const course = cleanWhitespace(courseValue).toLowerCase();
  if (!course) return null;
  if (
    /\b(?:pdhpe|health and movement science|community and family studies)\b/.test(course)
  ) return 'PDHPE';
  if (/\b(?:mathematics|maths)\b/.test(course)) return 'Mathematics';
  if (/\benglish\b/.test(course)) return 'English';
  if (/\b(?:science|biology|chemistry|physics|earth and environmental science)\b/.test(course)) {
    return 'Science';
  }
  if (/\b(?:history|geography|economics|business studies|legal studies)\b/.test(course)) {
    return 'HSIE';
  }
  if (/\b(?:visual arts|music|drama|dance)\b/.test(course)) return 'Creative Arts';
  return null;
}

function resolvedCourseMismatch(
  expectedCourse: string,
  expectedFamily: OutcomeCourseFamily | null,
  outcome: TaskOutcome,
  resolved: OutcomeCatalogueEntry | null,
  matcher?: OutcomeCourseMatcher,
): string | null {
  const expectedLabel = expectedCourse || expectedFamily || 'the selected course';
  if (matcher) {
    const verdict = matcher({ expectedCourse, expectedFamily, outcome, resolved });
    if (typeof verdict === 'boolean') {
      return verdict ? null : `Outcome ${outcome.id} does not match ${expectedLabel}.`;
    }
    if (verdict && !verdict.matches) {
      return verdict.reason || `Outcome ${outcome.id} does not match ${expectedLabel}.`;
    }
    if (verdict && verdict.matches) return null;
  }

  if (expectedCourse && resolved?.courses?.length) {
    return resolved.courses.some((course) => courseNamesMatch(expectedCourse, course))
      ? null
      : `Outcome ${outcome.id} belongs to ${resolved.courses.join(', ')}, not ${expectedCourse}.`;
  }

  const outcomeFamily =
    inferOutcomeCourseFamily(outcome.code)
    || inferCourseFamily(outcome.syllabus?.course);
  if (expectedFamily && outcomeFamily && expectedFamily !== outcomeFamily) {
    return `Outcome ${outcome.id} appears to be ${outcomeFamily}, but the selected course is ${expectedLabel}.`;
  }
  return null;
}

function applyCatalogue(
  parsed: ParsedEntry,
  resolver: OutcomeCatalogueResolver | undefined,
  issues: TaskOutcomeIssue[],
  index: number,
): { entry: ParsedEntry; resolved: OutcomeCatalogueEntry | null } {
  if (!parsed.code || !resolver) return { entry: parsed, resolved: null };
  let resolved: OutcomeCatalogueEntry | null = null;
  try {
    resolved = resolver(parsed.code) || null;
  } catch {
    issue(issues, {
      severity: 'warning',
      code: 'catalogue_error',
      message: `The outcome catalogue could not resolve ${parsed.code}.`,
      index,
    });
    return { entry: parsed, resolved: null };
  }
  if (!resolved) return { entry: parsed, resolved: null };

  const resolvedCode = normaliseOutcomeCode(resolved.code);
  if (!resolvedCode || resolvedCode !== parsed.code) {
    issue(issues, {
      severity: 'warning',
      code: 'catalogue_code_mismatch',
      message: `Catalogue result for ${parsed.code} returned a different or invalid code and was ignored.`,
      index,
    });
    return { entry: parsed, resolved: null };
  }
  const descriptor = cleanWhitespace(resolved.descriptor).slice(0, MAX_OUTCOME_DESCRIPTOR_LENGTH);
  if (!descriptor) {
    issue(issues, {
      severity: 'warning',
      code: 'catalogue_error',
      message: `Catalogue result for ${parsed.code} did not include a descriptor.`,
      index,
    });
    return { entry: parsed, resolved: null };
  }
  if (
    parsed.descriptor
    && cleanWhitespace(parsed.descriptor).toLowerCase() !== descriptor.toLowerCase()
  ) {
    issue(issues, {
      severity: 'warning',
      code: 'catalogue_descriptor_replaced',
      message: `The supplied descriptor for ${parsed.code} was replaced by the catalogue descriptor.`,
      index,
    });
  }

  const cleanResolvedSyllabus = normaliseSyllabus(
    { syllabus: resolved.syllabus || {} },
    issues,
    index,
  );
  return {
    entry: {
      ...parsed,
      id: resolved.id || parsed.id,
      descriptor,
      syllabus: mergeSyllabus(cleanResolvedSyllabus, parsed.syllabus),
      source: 'catalogue',
    },
    resolved,
  };
}

/**
 * Tolerantly normalise legacy and structured task outcomes. Invalid entries
 * produce issues rather than throwing. Callers decide whether `ok=false`
 * blocks a write; read paths can still render the safe, bounded result.
 */
export function normaliseTaskOutcomes(
  raw: unknown,
  options: NormaliseTaskOutcomesOptions = {},
): TaskOutcomesResult {
  const issues: TaskOutcomeIssue[] = [];
  const requestedMax = Number.isFinite(options.maxOutcomes)
    ? Math.floor(options.maxOutcomes!)
    : MAX_TASK_OUTCOMES;
  const maxOutcomes = Math.max(1, Math.min(50, requestedMax));
  const flattened = flattenRawEntries(raw, issues);
  const outcomes: TaskOutcome[] = [];
  const seen = new Map<string, number>();
  const seenIds = new Map<string, string>();
  const resolvedByIndex = new Map<number, OutcomeCatalogueEntry | null>();
  const expectedCourse = cleanWhitespace(options.expectedCourse);
  const expectedFamily = options.expectedCourseFamily
    ?? (expectedCourse ? inferCourseFamily(expectedCourse) : null);

  flattened.forEach((value, index) => {
    let parsed = typeof value === 'string'
      ? parseStringEntry(value, issues, index)
      : parseObjectEntry(value, issues, index);
    if (!parsed) return;

    const applied = applyCatalogue(parsed, options.catalogueResolver, issues, index);
    parsed = applied.entry;
    if (!parsed.code && !parsed.descriptor) return;

    let id = parsed.id && SAFE_ID_RE.test(parsed.id) && parsed.id.length <= MAX_OUTCOME_ID_LENGTH
      ? parsed.id
      : derivedOutcomeId(parsed);
    const outcome: TaskOutcome = {
      id,
      ...(parsed.code ? { code: parsed.code } : {}),
      ...(parsed.descriptor ? { descriptor: parsed.descriptor } : {}),
      ...(parsed.syllabus ? { syllabus: parsed.syllabus } : {}),
      source: parsed.source,
    };

    const key = outcome.code
      ? `code:${outcome.code}`
      : `descriptor:${cleanWhitespace(outcome.descriptor).toLowerCase()}`;
    const existingIndex = seen.get(key);
    if (existingIndex !== undefined) {
      const existing = outcomes[existingIndex];
      issue(issues, {
        severity: 'warning',
        code: 'duplicate_outcome',
        message: `Duplicate outcome ${outcome.code || outcome.id} was merged.`,
        index,
        outcome_id: existing.id,
      });
      if (!existing.descriptor && outcome.descriptor) {
        existing.descriptor = outcome.descriptor;
        existing.source = outcome.source;
      } else if (
        existing.descriptor
        && outcome.descriptor
        && cleanWhitespace(existing.descriptor).toLowerCase()
          !== cleanWhitespace(outcome.descriptor).toLowerCase()
      ) {
        issue(issues, {
          severity: 'warning',
          code: 'conflicting_descriptor',
          message: `Duplicate outcome ${outcome.code || outcome.id} had conflicting descriptors; the first was kept.`,
          index,
          outcome_id: existing.id,
        });
      }
      existing.syllabus = mergeSyllabus(existing.syllabus, outcome.syllabus);
      if (applied.resolved) resolvedByIndex.set(existingIndex, applied.resolved);
      return;
    }

    const idOwner = seenIds.get(id.toLowerCase());
    if (idOwner && idOwner !== key) {
      issue(issues, {
        severity: 'warning',
        code: 'invalid_id',
        message: `Outcome id “${id}” was already in use and has been replaced with a stable derived id.`,
        index,
      });
      id = derivedOutcomeId(parsed);
      outcome.id = id;
    }

    seen.set(key, outcomes.length);
    seenIds.set(outcome.id.toLowerCase(), key);
    outcomes.push(outcome);
    resolvedByIndex.set(outcomes.length - 1, applied.resolved);
  });

  let truncated = false;
  if (outcomes.length > maxOutcomes) {
    truncated = true;
    issue(issues, {
      code: 'too_many_outcomes',
      message: `A task can have at most ${maxOutcomes} outcomes.`,
    });
    outcomes.splice(maxOutcomes);
  }

  outcomes.forEach((outcome, index) => {
    if (outcome.descriptor) return;
    issue(issues, {
      severity: options.requireDescriptors ? 'error' : 'warning',
      code: 'descriptor_required',
      message:
        `Outcome ${outcome.code || outcome.id} has no descriptor. ` +
        `Do not ask a feedback model to infer meaning from a bare code.`,
      index,
      outcome_id: outcome.id,
    });
  });

  if (expectedCourse || expectedFamily) {
    outcomes.forEach((outcome, index) => {
      const mismatch = resolvedCourseMismatch(
        expectedCourse,
        expectedFamily,
        outcome,
        resolvedByIndex.get(index) || null,
        options.courseMatcher,
      );
      if (mismatch) {
        issue(issues, {
          severity: options.courseMismatchSeverity || 'warning',
          code: 'course_mismatch',
          message: mismatch,
          index,
          outcome_id: outcome.id,
        });
      }
    });
  }

  return {
    ok: !issues.some((item) => item.severity === 'error'),
    outcomes,
    issues,
    truncated,
  };
}

/** Strict write/editor validation: descriptors are required by default. */
export function validateTaskOutcomes(
  raw: unknown,
  options: NormaliseTaskOutcomesOptions = {},
): TaskOutcomesResult {
  return normaliseTaskOutcomes(raw, {
    ...options,
    requireDescriptors: options.requireDescriptors ?? true,
  });
}

function syllabusLabel(syllabus?: OutcomeSyllabusRef): string {
  if (!syllabus) return '';
  const title = syllabus.title || syllabus.id || syllabus.course || '';
  const version = syllabus.version || (syllabus.year ? String(syllabus.year) : '');
  const stage = syllabus.stage ? `Stage ${syllabus.stage}` : '';
  return [title, version, stage].filter(Boolean).join(' · ');
}

export interface OutcomePromptContext extends TaskOutcomesResult {
  text: string;
  /** Every stable outcome id, for persistence/mapping validation. */
  references: string[];
  /** Safe for generated alignment references because a descriptor is present. */
  resolvedReferences: string[];
  /** Display-only legacy codes whose meaning must not be inferred. */
  unresolvedReferences: string[];
}

/**
 * Build a deterministic prompt block with stable references and descriptors.
 * Bare legacy codes are explicitly labelled unresolved; this function never
 * invents or expands their meaning.
 */
export function buildOutcomePromptContext(
  raw: unknown,
  options: NormaliseTaskOutcomesOptions = {},
): OutcomePromptContext {
  const result = normaliseTaskOutcomes(raw, options);
  const lines = result.outcomes.map((outcome) => {
    const display = outcome.code || 'Custom outcome';
    const descriptor = outcome.descriptor
      || '(descriptor not supplied — do not infer requirements from this code alone)';
    const syllabus = syllabusLabel(outcome.syllabus);
    return (
      `- [outcome_id="${outcome.id}"] ${display}: ${descriptor}` +
      `${syllabus ? ` (${syllabus})` : ''}`
    );
  });
  return {
    ...result,
    text: lines.length > 0 ? lines.join('\n') : 'Not specified',
    references: result.outcomes.map((outcome) => outcome.id),
    resolvedReferences: result.outcomes
      .filter((outcome) => !!outcome.descriptor)
      .map((outcome) => outcome.id),
    unresolvedReferences: result.outcomes
      .filter((outcome) => !outcome.descriptor)
      .map((outcome) => outcome.id),
  };
}

export function formatOutcomesForPrompt(
  raw: unknown,
  options: NormaliseTaskOutcomesOptions = {},
): string {
  return buildOutcomePromptContext(raw, options).text;
}

export interface QuestionOutcomeMapping {
  question_id: string;
  outcome_ids: string[];
}

export interface QuestionOutcomeMappingsResult {
  ok: boolean;
  mappings: QuestionOutcomeMapping[];
  issues: TaskOutcomeIssue[];
}

export interface NormaliseQuestionOutcomeMappingsOptions {
  questionIds?: string[];
  maxOutcomesPerQuestion?: number;
}

function outcomeReferenceKeys(outcome: TaskOutcome): string[] {
  return [
    outcome.id.toLowerCase(),
    outcome.code?.toLowerCase(),
  ].filter((value): value is string => !!value);
}

function mappingRef(value: unknown): string {
  if (typeof value === 'string') return cleanWhitespace(value);
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const object = value as Record<string, unknown>;
    return cleanWhitespace(object.id ?? object.code);
  }
  return '';
}

function rawMappingsAsArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) {
    return raw;
  }
  if (raw && typeof raw === 'object') {
    return Object.entries(raw as Record<string, unknown>).map(([questionId, refs]) => ({
      question_id: questionId,
      outcome_ids: refs,
    }));
  }
  return [];
}

/**
 * Validate explicit question → outcome references. Mappings may be either:
 *   [{ question_id, outcome_ids: [...] }]
 * or:
 *   { "question-1": ["SC5-WS-01"] }
 */
export function normaliseQuestionOutcomeMappings(
  raw: unknown,
  outcomesRaw: unknown,
  options: NormaliseQuestionOutcomeMappingsOptions = {},
): QuestionOutcomeMappingsResult {
  const issues: TaskOutcomeIssue[] = [];
  if (raw === null || raw === undefined || raw === '') {
    return { ok: true, mappings: [], issues };
  }
  if (!Array.isArray(raw) && (typeof raw !== 'object' || !raw)) {
    issue(issues, {
      code: 'invalid_mapping',
      message: 'Question outcome mappings must be an array or object keyed by question id.',
    });
    return { ok: false, mappings: [], issues };
  }

  const outcomes = normaliseTaskOutcomes(outcomesRaw).outcomes;
  const outcomeByRef = new Map<string, TaskOutcome>();
  outcomes.forEach((outcome) => {
    outcomeReferenceKeys(outcome).forEach((key) => outcomeByRef.set(key, outcome));
  });
  const knownQuestions = options.questionIds
    ? new Set(options.questionIds.map(cleanWhitespace).filter(Boolean))
    : null;
  const requestedMax = Number.isFinite(options.maxOutcomesPerQuestion)
    ? Math.floor(options.maxOutcomesPerQuestion!)
    : MAX_OUTCOMES_PER_QUESTION;
  const maxPerQuestion = Math.max(1, Math.min(50, requestedMax));
  const byQuestion = new Map<string, string[]>();

  rawMappingsAsArray(raw).forEach((value, index) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      issue(issues, {
        code: 'invalid_mapping',
        message: `Question outcome mapping ${index + 1} must be an object.`,
        index,
      });
      return;
    }
    const mapping = value as Record<string, unknown>;
    const questionId = cleanWhitespace(
      mapping.question_id ?? mapping.questionId ?? mapping.id,
    );
    if (!questionId) {
      issue(issues, {
        code: 'invalid_mapping',
        message: `Question outcome mapping ${index + 1} is missing a question id.`,
        index,
      });
      return;
    }
    if (knownQuestions && !knownQuestions.has(questionId)) {
      issue(issues, {
        code: 'unknown_question',
        message: `Outcome mapping references unknown question ${questionId}.`,
        index,
        question_id: questionId,
      });
      return;
    }
    const rawRefs = mapping.outcome_ids ?? mapping.outcomeIds ?? mapping.outcomes;
    if (!Array.isArray(rawRefs)) {
      issue(issues, {
        code: 'invalid_mapping',
        message: `Outcome mapping for ${questionId} must contain an outcome id array.`,
        index,
        question_id: questionId,
      });
      return;
    }
    const existing = byQuestion.get(questionId) || [];
    for (const rawRef of rawRefs) {
      const ref = mappingRef(rawRef);
      const outcome = ref ? outcomeByRef.get(ref.toLowerCase()) : null;
      if (!outcome) {
        issue(issues, {
          code: 'unknown_outcome_reference',
          message: `Question ${questionId} references unknown outcome “${ref || '(empty)'}”.`,
          index,
          question_id: questionId,
        });
        continue;
      }
      if (!existing.includes(outcome.id)) existing.push(outcome.id);
    }
    if (existing.length > maxPerQuestion) {
      issue(issues, {
        code: 'too_many_question_outcomes',
        message: `Question ${questionId} can reference at most ${maxPerQuestion} outcomes.`,
        index,
        question_id: questionId,
      });
      existing.splice(maxPerQuestion);
    }
    byQuestion.set(questionId, existing);
  });

  return {
    ok: !issues.some((item) => item.severity === 'error'),
    mappings: Array.from(byQuestion, ([question_id, outcome_ids]) => ({
      question_id,
      outcome_ids,
    })),
    issues,
  };
}

export interface OutcomesForQuestionOptions {
  /** Default true: an unmapped question inherits every task-level outcome. */
  fallbackToTaskOutcomes?: boolean;
}

export function outcomesForQuestion(
  outcomesRaw: unknown,
  mappingsRaw: unknown,
  questionIdValue: unknown,
  options: OutcomesForQuestionOptions = {},
): TaskOutcome[] {
  const outcomes = normaliseTaskOutcomes(outcomesRaw).outcomes;
  const questionId = cleanWhitespace(questionIdValue);
  const mappings = normaliseQuestionOutcomeMappings(mappingsRaw, outcomes).mappings;
  const mapping = mappings.find((item) => item.question_id === questionId);
  if (!mapping) return options.fallbackToTaskOutcomes === false ? [] : outcomes;
  const ids = new Set(mapping.outcome_ids);
  return outcomes.filter((outcome) => ids.has(outcome.id));
}

export function mapOutcomesToQuestions(
  outcomesRaw: unknown,
  mappingsRaw: unknown,
  questionIds: string[],
  options: OutcomesForQuestionOptions = {},
): Record<string, TaskOutcome[]> {
  const outcomes = normaliseTaskOutcomes(outcomesRaw).outcomes;
  const result = normaliseQuestionOutcomeMappings(mappingsRaw, outcomes, { questionIds });
  const byQuestion = new Map(
    result.mappings.map((mapping) => [mapping.question_id, new Set(mapping.outcome_ids)]),
  );
  const fallback = options.fallbackToTaskOutcomes !== false;
  return Object.fromEntries(questionIds.map((questionId) => {
    const ids = byQuestion.get(questionId);
    return [
      questionId,
      ids ? outcomes.filter((outcome) => ids.has(outcome.id)) : (fallback ? outcomes : []),
    ];
  }));
}
