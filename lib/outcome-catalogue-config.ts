import { NESA_COURSES } from '../data/nesa-courses.js';
import {
  catalogueEnabledFromEnvironment,
  normaliseOfficialCatalogueUuid,
} from './official-outcome-catalogue.js';

/**
 * Exact, server-owned bridge from the app's canonical course names to official
 * syllabus ids. This configuration is deliberately not an API: callers can ask
 * about one course, but can never enumerate the map.
 */

export const OUTCOME_SYLLABUS_MAP_ENV = 'NESA_OUTCOME_SYLLABUS_MAP' as const;

const MAX_MAP_JSON_LENGTH = 32_000;
const MAX_MAP_ENTRIES = 200;
const MAX_COURSE_NAME_LENGTH = 200;
const CANONICAL_COURSE_NAMES = new Set(NESA_COURSES.map((course) => course.name));
const COURSE_YEAR_RE = /^Year (7|8|9|10) /;

type CatalogueSelectorErrorCode =
  | 'SYLLABUS_SELECTOR_REQUIRED'
  | 'AMBIGUOUS_SYLLABUS_SELECTOR'
  | 'INVALID_SYLLABUS_ID'
  | 'INVALID_CANONICAL_COURSE';

export type OutcomeCatalogueSelectorResult =
  | {
      status: 'disabled';
      code: 'CATALOGUE_DISABLED';
    }
  | {
      status: 'invalid';
      code: CatalogueSelectorErrorCode;
      error: string;
    }
  | {
      status: 'mapping_invalid';
      code: 'CATALOGUE_MAPPING_INVALID';
      error: string;
    }
  | {
      status: 'unconfigured';
      code: 'COURSE_CATALOGUE_UNCONFIGURED';
      course: string;
      error: string;
    }
  | {
      status: 'resolved';
      source: 'syllabus_id';
      syllabusId: string;
    }
  | {
      status: 'resolved';
      source: 'course';
      course: string;
      syllabusId: string;
    };

export interface OutcomeCatalogueSelectorInput {
  syllabusId?: unknown;
  course?: unknown;
}

type CatalogueEnvironment = Record<string, string | undefined>;

function boundedQueryText(value: unknown): string {
  return typeof value === 'string' && value.length <= MAX_COURSE_NAME_LENGTH
    ? value.trim()
    : '';
}

/**
 * Return the explicit school year carried by a canonical Years 7–10 course.
 * Stage 6 course names do not encode a cohort year and therefore return null.
 */
export function catalogueCourseYear(value: unknown): number | null {
  const course = boundedQueryText(value);
  if (!CANONICAL_COURSE_NAMES.has(course)) return null;
  const match = COURSE_YEAR_RE.exec(course);
  return match ? Number(match[1]) : null;
}

function parseConfiguredMap(
  raw: string | undefined,
): Map<string, string> | null {
  if (raw === undefined || raw.trim() === '') return new Map();
  if (raw.length > MAX_MAP_JSON_LENGTH) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length > MAX_MAP_ENTRIES) return null;
  const result = new Map<string, string>();
  for (const [course, syllabusId] of entries) {
    if (
      course.length > MAX_COURSE_NAME_LENGTH
      || !CANONICAL_COURSE_NAMES.has(course)
      || typeof syllabusId !== 'string'
    ) {
      return null;
    }
    const canonicalId = normaliseOfficialCatalogueUuid(syllabusId);
    if (!canonicalId) return null;
    result.set(course, canonicalId);
  }
  return result;
}

/**
 * Resolve one request selector without inference. Permission is checked before
 * the map is parsed, preserving the disabled provider's zero-fetch/default-safe
 * behavior. Explicit syllabus ids remain compatible and never depend on the
 * course map.
 */
export function resolveOutcomeCatalogueSelector(
  input: OutcomeCatalogueSelectorInput,
  env: CatalogueEnvironment = process.env,
): OutcomeCatalogueSelectorResult {
  const syllabusId = boundedQueryText(input.syllabusId);
  const course = boundedQueryText(input.course);
  if (!syllabusId && !course) {
    return {
      status: 'invalid',
      code: 'SYLLABUS_SELECTOR_REQUIRED',
      error: 'Either syllabus_id or an exact canonical course is required.',
    };
  }
  if (syllabusId && course) {
    return {
      status: 'invalid',
      code: 'AMBIGUOUS_SYLLABUS_SELECTOR',
      error: 'Provide syllabus_id or course, not both.',
    };
  }
  if (!catalogueEnabledFromEnvironment(env)) {
    return { status: 'disabled', code: 'CATALOGUE_DISABLED' };
  }
  if (syllabusId) {
    const canonicalId = normaliseOfficialCatalogueUuid(syllabusId);
    return canonicalId
      ? {
          status: 'resolved',
          source: 'syllabus_id',
          syllabusId: canonicalId,
        }
      : {
          status: 'invalid',
          code: 'INVALID_SYLLABUS_ID',
          error: 'syllabus_id must be an official syllabus UUID.',
        };
  }
  if (!CANONICAL_COURSE_NAMES.has(course)) {
    return {
      status: 'invalid',
      code: 'INVALID_CANONICAL_COURSE',
      error: 'course must exactly match a canonical course name.',
    };
  }
  const configuredMap = parseConfiguredMap(env[OUTCOME_SYLLABUS_MAP_ENV]);
  if (!configuredMap) {
    return {
      status: 'mapping_invalid',
      code: 'CATALOGUE_MAPPING_INVALID',
      error: 'The server course-to-syllabus catalogue mapping is invalid.',
    };
  }
  const configuredId = configuredMap.get(course);
  if (!configuredId) {
    return {
      status: 'unconfigured',
      code: 'COURSE_CATALOGUE_UNCONFIGURED',
      course,
      error: 'No official outcome catalogue is configured for this course.',
    };
  }
  return {
    status: 'resolved',
    source: 'course',
    course,
    syllabusId: configuredId,
  };
}
