import type { VercelRequest, VercelResponse } from '@vercel/node';
import { authoritativeRole } from '../lib/auth.js';
import {
  OutcomeCatalogueError,
  createOfficialOutcomeCatalogue,
  type CatalogueSearchResult,
  type OfficialOutcomeCatalogue,
} from '../lib/official-outcome-catalogue.js';
import {
  catalogueCourseYear,
  resolveOutcomeCatalogueSelector,
  type OutcomeCatalogueSelectorResult,
} from '../lib/outcome-catalogue-config.js';
import { withHandler } from '../lib/with-handler.js';

/**
 * Permission-gated, teacher-only read/search boundary.
 *
 * GET /api/outcome-catalogue?syllabus_id=<official-system-uuid>&q=<optional>&limit=<1..50>
 * GET /api/outcome-catalogue?course=<exact-canonical-course>&q=<optional>&limit=<1..50>
 *
 * Exactly one selector is mandatory. Course resolution uses only the bounded
 * server-owned NESA_OUTCOME_SYLLABUS_MAP; this endpoint never enumerates that
 * map, infers a syllabus, or fuzzy-matches a course. Every successful read
 * remains scoped to one syllabus and is never cached.
 */

export function canReadOutcomeCatalogue(
  user: { app_metadata?: Record<string, unknown> | null } | null | undefined,
): boolean {
  return authoritativeRole(user) === 'teacher';
}

function singleQueryValue(value: string | string[] | undefined): string {
  return Array.isArray(value) ? String(value[0] || '') : String(value || '');
}

interface ConfiguredCatalogueSearchInput {
  syllabusId?: unknown;
  course?: unknown;
  query: string;
  limit: number;
}

interface ConfiguredCatalogueSearchOptions {
  env?: Record<string, string | undefined>;
  catalogue?: Pick<OfficialOutcomeCatalogue, 'searchSyllabus'>;
}

export interface ConfiguredCatalogueSearchResult {
  selector: OutcomeCatalogueSelectorResult;
  catalogueResult?: CatalogueSearchResult;
}

/**
 * Small injectable orchestration boundary used by the endpoint and fixtures.
 * Non-resolved selectors return before a provider is created or called.
 */
export async function searchConfiguredOutcomeCatalogue(
  input: ConfiguredCatalogueSearchInput,
  options: ConfiguredCatalogueSearchOptions = {},
): Promise<ConfiguredCatalogueSearchResult> {
  const selector = resolveOutcomeCatalogueSelector(
    { syllabusId: input.syllabusId, course: input.course },
    options.env ?? process.env,
  );
  if (selector.status !== 'resolved') return { selector };
  const catalogue = options.catalogue ?? createOfficialOutcomeCatalogue();
  return {
    selector,
    catalogueResult: await catalogue.searchSyllabus(
      selector.syllabusId,
      input.query,
      input.limit,
      {
        courseYear: selector.source === 'course'
          ? catalogueCourseYear(selector.course)
          : null,
      },
    ),
  };
}

export default withHandler(
  { methods: ['GET'], label: 'outcome-catalogue' },
  async (req: VercelRequest, res: VercelResponse, ctx) => {
    if (!canReadOutcomeCatalogue(ctx.user)) {
      return res.status(403).json({ error: 'Teacher access is required.' });
    }

    const syllabusId = singleQueryValue(req.query.syllabus_id).trim();
    const course = singleQueryValue(req.query.course).trim();
    const query = singleQueryValue(req.query.q).trim();
    if (query.length > 120) {
      return res.status(400).json({
        error: 'q must be at most 120 characters.',
        code: 'INVALID_CATALOGUE_QUERY',
      });
    }
    const rawLimit = singleQueryValue(req.query.limit).trim();
    const parsedLimit = rawLimit ? Number(rawLimit) : 20;
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 50) {
      return res.status(400).json({
        error: 'limit must be an integer between 1 and 50.',
        code: 'INVALID_CATALOGUE_LIMIT',
      });
    }

    try {
      const configured = await searchConfiguredOutcomeCatalogue({
        syllabusId,
        course,
        query,
        limit: parsedLimit,
      });
      const selector = configured.selector;
      if (selector.status === 'disabled') {
        return res.status(503).json({
          status: 'disabled',
          code: selector.code,
          message: 'Official outcome catalogue use has not been approved for this deployment.',
          outcomes: [],
        });
      }
      if (selector.status === 'invalid') {
        return res.status(400).json({
          status: 'invalid',
          code: selector.code,
          message: selector.error,
          outcomes: [],
        });
      }
      if (selector.status === 'mapping_invalid') {
        return res.status(503).json({
          status: 'unavailable',
          code: selector.code,
          message: selector.error,
          outcomes: [],
        });
      }
      if (selector.status === 'unconfigured') {
        return res.status(422).json({
          status: 'unconfigured',
          code: selector.code,
          message: selector.error,
          outcomes: [],
        });
      }
      const result = configured.catalogueResult!;
      if (result.status === 'disabled') {
        return res.status(503).json({
          status: 'disabled',
          code: 'CATALOGUE_DISABLED',
          message: 'Official outcome catalogue use has not been approved for this deployment.',
          outcomes: [],
        });
      }
      if (result.status === 'not_found') {
        return res.status(404).json({
          status: 'not_found',
          code: 'SYLLABUS_NOT_FOUND',
          message: 'The selected official syllabus could not be found.',
          outcomes: [],
        });
      }
      if (result.status === 'unsupported') {
        return res.status(200).json({
          status: 'unsupported',
          reason: result.reason,
          syllabus_ref: result.syllabus,
          outcomes: [],
        });
      }
      return res.status(200).json({
        status: 'available',
        syllabus_ref: result.syllabus,
        outcomes: result.outcomes,
        total_matching: result.total_matching,
        truncated: result.truncated,
      });
    } catch (error) {
      const code = error instanceof OutcomeCatalogueError
        ? 'CATALOGUE_UNAVAILABLE'
        : 'CATALOGUE_ERROR';
      return res.status(503).json({
        status: 'unavailable',
        code,
        message: 'The official outcome catalogue is temporarily unavailable.',
        outcomes: [],
      });
    }
  },
);
