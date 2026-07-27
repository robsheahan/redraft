import { createHash } from 'node:crypto';
import {
  normaliseTaskOutcomes,
  validateTaskOutcomes,
  type TaskOutcome,
  type TaskOutcomeIssue,
} from './task-outcomes.js';
import {
  OFFICIAL_OUTCOME_CATALOGUE_PROVIDER,
  OutcomeCatalogueError,
  createOfficialOutcomeCatalogue,
  officialOutcomeIdFromTaskId,
  officialOutcomeMatchesCourseYear,
  untrustedSyllabusSystemId,
  type OfficialOutcomeCatalogue,
  type OfficialCatalogueOutcome,
  type TaskSyllabusRef,
} from './official-outcome-catalogue.js';
import { catalogueCourseYear } from './outcome-catalogue-config.js';

export type TaskOutcomeSaveErrorCode =
  | 'INVALID_TASK_OUTCOMES'
  | 'INVALID_SYLLABUS_REF'
  | 'SYLLABUS_COURSE_MISMATCH'
  | 'SYLLABUS_REF_REQUIRED'
  | 'CATALOGUE_DISABLED'
  | 'CATALOGUE_UNAVAILABLE'
  | 'SYLLABUS_NOT_FOUND'
  | 'SYLLABUS_CATALOGUE_UNSUPPORTED'
  | 'OUTCOME_NOT_IN_SYLLABUS'
  | 'OUTCOME_COURSE_SCOPE_MISMATCH';

export interface TaskOutcomeSaveSuccess {
  ok: true;
  outcomes: TaskOutcome[];
  syllabusRef: TaskSyllabusRef | null;
  issues: TaskOutcomeIssue[];
  warnings: string[];
}

export interface TaskOutcomeSaveFailure {
  ok: false;
  status: 400 | 503;
  code: TaskOutcomeSaveErrorCode;
  error: string;
  issues: TaskOutcomeIssue[];
}

export type TaskOutcomeSaveResult =
  | TaskOutcomeSaveSuccess
  | TaskOutcomeSaveFailure;

export interface ValidateTaskOutcomesForSaveOptions {
  expectedCourse?: string | null;
  /**
   * Server-resolved syllabus id for the exact selected course. When official
   * outcomes are present, this prevents a client from pairing a valid outcome
   * catalogue with a different course.
   */
  expectedSyllabusId?: string | null;
  syllabusRef?: unknown;
  catalogue?: OfficialOutcomeCatalogue;
}

function failure(
  code: TaskOutcomeSaveErrorCode,
  error: string,
  status: 400 | 503 = 400,
  issues: TaskOutcomeIssue[] = [],
): TaskOutcomeSaveFailure {
  return { ok: false, status, code, error, issues };
}

function protectedCustomId(outcome: TaskOutcome): string {
  if (outcome.code) return outcome.code;
  const stable = createHash('sha256')
    .update(String(outcome.descriptor || '').trim().toLowerCase())
    .digest('hex')
    .slice(0, 16);
  return `custom-${stable}`;
}

/**
 * Client-supplied provenance is never retained on a teacher/custom outcome.
 * The protected `nesa:` id namespace is also reserved for server-resolved
 * official records.
 */
function canonicalCustomOutcome(outcome: TaskOutcome): TaskOutcome {
  const id = outcome.id.toLowerCase().startsWith('nesa:')
    ? protectedCustomId(outcome)
    : outcome.id;
  return {
    id,
    ...(outcome.code ? { code: outcome.code } : {}),
    ...(outcome.descriptor ? { descriptor: outcome.descriptor } : {}),
    ...(outcome.syllabus ? { syllabus: outcome.syllabus } : {}),
    source: outcome.source === 'legacy' ? 'legacy' : 'teacher',
  };
}

function uniqueIssues(issues: TaskOutcomeIssue[]): TaskOutcomeIssue[] {
  const seen = new Set<string>();
  return issues.filter((item) => {
    const key = [
      item.severity,
      item.code,
      item.index ?? '',
      item.outcome_id ?? '',
      item.message,
    ].join('|');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function officialDescriptorReplacementIssue(
  incoming: TaskOutcome,
  official: OfficialCatalogueOutcome,
  index: number,
): TaskOutcomeIssue | null {
  const supplied = incoming.descriptor?.replace(/\s+/g, ' ').trim().toLowerCase();
  const canonical = official.descriptor.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!supplied || supplied === canonical) return null;
  return {
    severity: 'warning',
    code: 'catalogue_descriptor_replaced',
    message: `The supplied descriptor for ${official.code} was replaced by the official catalogue descriptor.`,
    index,
    outcome_id: official.id,
  };
}

function finaliseOutcomes(
  candidates: TaskOutcome[],
  expectedCourse: string | null | undefined,
  inheritedIssues: TaskOutcomeIssue[],
  syllabusRef: TaskSyllabusRef | null,
  warnings: string[] = [],
): TaskOutcomeSaveResult {
  const trustedProvenance = new Map(
    candidates.flatMap((outcome) =>
      outcome.source === 'catalogue' && outcome.catalogue
        ? [[outcome.id, outcome.catalogue] as const]
        : []),
  );
  const validation = validateTaskOutcomes(candidates, {
    expectedCourse,
    requireDescriptors: true,
  });
  const issues = uniqueIssues([
    ...inheritedIssues.filter((item) => item.code !== 'descriptor_required'),
    ...validation.issues,
  ]);
  if (!validation.ok) {
    return failure(
      'INVALID_TASK_OUTCOMES',
      issues
        .filter((item) => item.severity === 'error')
        .slice(0, 3)
        .map((item) => item.message)
        .join(' ') || 'One or more syllabus outcomes is invalid.',
      400,
      issues,
    );
  }
  const outcomes = validation.outcomes.map((outcome) => {
    const provenance = trustedProvenance.get(outcome.id);
    return provenance ? { ...outcome, catalogue: provenance } : outcome;
  });
  return {
    ok: true,
    outcomes,
    syllabusRef,
    issues,
    warnings,
  };
}

/**
 * Canonical write boundary for task outcomes.
 *
 * Teacher/custom outcomes are validated locally and remain clearly marked as
 * teacher or legacy input. Anything claiming `source:"catalogue"` is resolved
 * again against the explicitly selected syllabus; client ids, descriptions,
 * syllabus labels and provenance are never trusted.
 */
export async function validateTaskOutcomesForSave(
  rawOutcomes: unknown,
  options: ValidateTaskOutcomesForSaveOptions = {},
): Promise<TaskOutcomeSaveResult> {
  const initial = normaliseTaskOutcomes(rawOutcomes, {
    expectedCourse: options.expectedCourse,
    requireDescriptors: false,
  });
  const initialErrors = initial.issues.filter((item) => item.severity === 'error');
  if (initialErrors.length) {
    return failure(
      'INVALID_TASK_OUTCOMES',
      initialErrors.slice(0, 3).map((item) => item.message).join(' ')
        || 'One or more syllabus outcomes is invalid.',
      400,
      initial.issues,
    );
  }

  const hasSyllabusRef =
    options.syllabusRef !== null
    && options.syllabusRef !== undefined
    && options.syllabusRef !== '';
  const syllabusSystemId = hasSyllabusRef
    ? untrustedSyllabusSystemId(options.syllabusRef)
    : null;
  if (hasSyllabusRef && !syllabusSystemId) {
    return failure(
      'INVALID_SYLLABUS_REF',
      `syllabus_ref must identify one official ${OFFICIAL_OUTCOME_CATALOGUE_PROVIDER} syllabus.`,
    );
  }

  const catalogueIndexes = initial.outcomes.flatMap((outcome, index) =>
    outcome.source === 'catalogue' ? [index] : []);
  if (catalogueIndexes.length && !syllabusSystemId) {
    return failure(
      'SYLLABUS_REF_REQUIRED',
      'Official catalogue outcomes require an explicit syllabus_ref.',
    );
  }
  if (catalogueIndexes.length && options.expectedSyllabusId) {
    const expectedSyllabusId = untrustedSyllabusSystemId({
      provider: OFFICIAL_OUTCOME_CATALOGUE_PROVIDER,
      system_id: options.expectedSyllabusId,
    });
    if (!expectedSyllabusId || syllabusSystemId !== expectedSyllabusId) {
      return failure(
        'SYLLABUS_COURSE_MISMATCH',
        'The selected official syllabus does not match the task course.',
      );
    }
  }

  if (!syllabusSystemId) {
    return finaliseOutcomes(
      initial.outcomes.map(canonicalCustomOutcome),
      options.expectedCourse,
      initial.issues,
      null,
    );
  }

  const catalogue = options.catalogue ?? createOfficialOutcomeCatalogue();
  try {
    if (catalogueIndexes.length === 0) {
      const syllabus = await catalogue.readSyllabus(syllabusSystemId);
      if (syllabus.status === 'disabled') {
        return failure(
          'CATALOGUE_DISABLED',
          'Official outcome catalogue use has not been approved for this deployment.',
          503,
        );
      }
      if (syllabus.status === 'not_found') {
        return failure(
          'SYLLABUS_NOT_FOUND',
          'The selected official syllabus could not be found.',
        );
      }
      const warnings = syllabus.status === 'unsupported'
        ? [
            `The selected syllabus is ${syllabus.reason.replace(/_/g, ' ')}; ` +
            'its outcomes are not available from the approved catalogue source. ' +
            'Teacher-authored outcomes remain supported.',
          ]
        : [];
      return finaliseOutcomes(
        initial.outcomes.map(canonicalCustomOutcome),
        options.expectedCourse,
        initial.issues,
        syllabus.syllabus,
        warnings,
      );
    }

    const selections = catalogueIndexes.map((index) => {
      const outcome = initial.outcomes[index];
      return {
        official_id: officialOutcomeIdFromTaskId(outcome.id) || undefined,
        code: outcome.code,
      };
    });
    const resolved = await catalogue.resolveSelections(syllabusSystemId, selections);
    if (resolved.status === 'disabled') {
      return failure(
        'CATALOGUE_DISABLED',
        'Official outcome catalogue use has not been approved for this deployment.',
        503,
      );
    }
    if (resolved.status === 'not_found') {
      return failure(
        'SYLLABUS_NOT_FOUND',
        'The selected official syllabus could not be found.',
      );
    }
    if (resolved.status === 'unsupported') {
      return failure(
        'SYLLABUS_CATALOGUE_UNSUPPORTED',
        `The selected syllabus is ${resolved.reason.replace(/_/g, ' ')} and has no supported official outcome catalogue.`,
      );
    }
    if (resolved.errors.length) {
      const first = resolved.errors[0];
      const incoming = initial.outcomes[catalogueIndexes[first.index]];
      return failure(
        'OUTCOME_NOT_IN_SYLLABUS',
        `Outcome ${incoming?.code || incoming?.id || first.index + 1} could not be resolved within the selected syllabus.`,
      );
    }
    const courseYear = catalogueCourseYear(options.expectedCourse);
    const outOfScope = courseYear === null
      ? null
      : resolved.outcomes.find((outcome) =>
          outcome && !officialOutcomeMatchesCourseYear(outcome, courseYear));
    if (outOfScope) {
      return failure(
        'OUTCOME_COURSE_SCOPE_MISMATCH',
        `Outcome ${outOfScope.code} is not published for Year ${courseYear}.`,
      );
    }

    const replacementIssues: TaskOutcomeIssue[] = [];
    let resolvedIndex = 0;
    const candidates = initial.outcomes.map((outcome, index) => {
      if (outcome.source !== 'catalogue') return canonicalCustomOutcome(outcome);
      const official = resolved.outcomes[resolvedIndex++];
      if (!official) return canonicalCustomOutcome(outcome);
      const replacement = officialDescriptorReplacementIssue(outcome, official, index);
      if (replacement) replacementIssues.push(replacement);
      return official;
    });
    return finaliseOutcomes(
      candidates,
      options.expectedCourse,
      [...initial.issues, ...replacementIssues],
      resolved.syllabus,
    );
  } catch (error) {
    const safeMessage = error instanceof OutcomeCatalogueError
      ? 'The official outcome catalogue is temporarily unavailable or returned an unsupported schema.'
      : 'The official outcome catalogue could not be checked.';
    return failure('CATALOGUE_UNAVAILABLE', safeMessage, 503);
  }
}
