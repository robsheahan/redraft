import {
  MAX_OUTCOME_DESCRIPTOR_LENGTH,
  normaliseOutcomeCode,
  type OutcomeCatalogueProvenance,
  type TaskOutcome,
} from './task-outcomes.js';

/**
 * Permission-gated access to the machine-readable feed that backs the official
 * NSW Curriculum site.
 *
 * This is deliberately an on-demand adapter, not a local catalogue. It keeps no
 * cache and never fills gaps with model output or scraped search results. The
 * feed is an undocumented implementation detail, so callers must fail closed
 * when its schema changes.
 */

export const OFFICIAL_OUTCOME_CATALOGUE_PROVIDER =
  'nesa_nsw_curriculum_kontent' as const;
export const OFFICIAL_OUTCOME_CATALOGUE_ENV =
  'NESA_OUTCOME_CATALOGUE_APPROVED' as const;
export const OFFICIAL_CURRICULUM_ROOT = 'https://curriculum.nsw.edu.au/';
export const OFFICIAL_KONTENT_PROJECT_ID =
  '341419dc-8ec2-0289-7225-6db7f2d751ef';

const DELIVERY_ROOT =
  `https://deliver.kontent.ai/${OFFICIAL_KONTENT_PROJECT_ID}/items`;
const MAX_CATALOGUE_OUTCOMES_PER_SYLLABUS = 250;
const MAX_SEARCH_RESULTS = 50;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SYSTEM_CODENAME_RE = /^[a-z0-9][a-z0-9_-]{0,199}$/i;
// Kontent taxonomy terms may receive a generated leading underscore.
const TAXONOMY_CODENAME_RE = /^[a-z0-9_][a-z0-9_-]{0,199}$/i;

export type SyllabusLifecycle =
  | 'current'
  | 'transition'
  | 'future'
  | 'in_development'
  | 'outgoing'
  | 'legacy_external'
  | 'unknown';

export interface TaskSyllabusRef {
  schema_version: 1;
  provider: typeof OFFICIAL_OUTCOME_CATALOGUE_PROVIDER;
  system_id: string;
  system_codename: string;
  taxonomy_codename: string | null;
  title: string;
  publication_year: number | null;
  official_status: {
    name: string;
    codename: string;
    year: number | null;
  };
  lifecycle: SyllabusLifecycle;
  source_url: string;
  workflow_step: 'published';
  last_modified: string;
  fetched_at: string;
}

export interface OfficialCatalogueOutcome extends TaskOutcome {
  id: string;
  code: string;
  descriptor: string;
  source: 'catalogue';
  catalogue: OutcomeCatalogueProvenance;
}

export interface OfficialOutcomeSelection {
  official_id?: string;
  code?: string;
}

export interface OfficialOutcomeSearchScope {
  courseYear?: number | null;
}

export type UnsupportedCatalogueReason =
  | 'legacy_external'
  | 'future'
  | 'in_development'
  | 'outgoing'
  | 'unknown';

export type SyllabusReadResult =
  | { status: 'disabled' }
  | { status: 'not_found' }
  | {
      status: 'available';
      syllabus: TaskSyllabusRef;
    }
  | {
      status: 'unsupported';
      reason: UnsupportedCatalogueReason;
      syllabus: TaskSyllabusRef;
    };

export type CatalogueSearchResult =
  | { status: 'disabled'; outcomes: [] }
  | { status: 'not_found'; outcomes: [] }
  | {
      status: 'unsupported';
      reason: UnsupportedCatalogueReason;
      syllabus: TaskSyllabusRef;
      outcomes: [];
    }
  | {
      status: 'available';
      syllabus: TaskSyllabusRef;
      outcomes: OfficialCatalogueOutcome[];
      total_matching: number;
      truncated: boolean;
    };

export type CatalogueResolveResult =
  | { status: 'disabled'; outcomes: [] }
  | { status: 'not_found'; outcomes: [] }
  | {
      status: 'unsupported';
      reason: UnsupportedCatalogueReason;
      syllabus: TaskSyllabusRef;
      outcomes: [];
    }
  | {
      status: 'available';
      syllabus: TaskSyllabusRef;
      outcomes: Array<OfficialCatalogueOutcome | null>;
      errors: Array<{
        index: number;
        reason: 'invalid_reference' | 'not_in_syllabus' | 'code_mismatch' | 'ambiguous_code';
      }>;
    };

export interface OfficialOutcomeCatalogueOptions {
  /**
   * Defaults to the explicit approved-use environment flag. Tests may inject a
   * value; production callers should not bypass the flag.
   */
  enabled?: boolean;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

interface KontentSystem {
  id: string;
  codename: string;
  type: string;
  workflow_step: string;
  last_modified: string;
}

interface ParsedSyllabus {
  kind: 'reform' | 'external';
  ref: TaskSyllabusRef;
}

export class OutcomeCatalogueError extends Error {
  constructor(
    public readonly kind: 'upstream' | 'schema',
    message: string,
  ) {
    super(message);
    this.name = 'OutcomeCatalogueError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function boundedText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text && text.length <= max ? text : null;
}

function elementValue(
  elements: Record<string, unknown>,
  key: string,
): unknown {
  const element = elements[key];
  return isRecord(element) ? element.value : undefined;
}

function numberElement(
  elements: Record<string, unknown>,
  key: string,
): number | null {
  const numeric = Number(elementValue(elements, key));
  return Number.isFinite(numeric) && numeric >= 1900 && numeric <= 2200
    ? numeric
    : null;
}

function taxonomyValues(
  elements: Record<string, unknown>,
  key: string,
): Array<{ name: string; codename: string }> {
  const value = elementValue(elements, key);
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!isRecord(item)) return [];
    const name = boundedText(item.name, 200);
    const codename = boundedText(item.codename, 200);
    return name && codename && TAXONOMY_CODENAME_RE.test(codename)
      ? [{ name, codename }]
      : [];
  });
}

function parseSystem(raw: unknown, expectedType: string): KontentSystem | null {
  if (!isRecord(raw)) return null;
  const id = boundedText(raw.id, 64);
  const codename = boundedText(raw.codename, 200);
  const type = boundedText(raw.type, 80);
  const workflowStep = boundedText(raw.workflow_step, 40);
  const lastModified = boundedText(raw.last_modified, 80);
  if (
    !id
    || !UUID_RE.test(id)
    || !codename
    || !SYSTEM_CODENAME_RE.test(codename)
    || type !== expectedType
    || workflowStep !== 'published'
    || !lastModified
    || !Number.isFinite(Date.parse(lastModified))
  ) {
    return null;
  }
  return {
    id: id.toLowerCase(),
    codename,
    type,
    workflow_step: workflowStep,
    last_modified: new Date(lastModified).toISOString(),
  };
}

export function lifecycleForSyllabusStatus(
  statusName: unknown,
  kind: 'reform' | 'external' = 'reform',
): SyllabusLifecycle {
  if (kind === 'external') return 'legacy_external';
  const status = boundedText(statusName, 200)?.toLowerCase() || '';
  if (status === 'in development') return 'in_development';
  if (status === 'outgoing') return 'outgoing';
  if (status.startsWith('new from')) return 'future';
  if (/^teach in year\s+\d{1,2}$/.test(status)) return 'transition';
  if (status.startsWith('teach in ')) return 'current';
  return 'unknown';
}

function officialSourceUrl(elements: Record<string, unknown>): string {
  for (const key of ['source_url', 'syllabus_url', 'redirect_url', 'url']) {
    const value = boundedText(elementValue(elements, key), 1000);
    if (!value) continue;
    try {
      const url = new URL(value);
      const host = url.hostname.toLowerCase();
      if (
        url.protocol === 'https:'
        && (
          host === 'curriculum.nsw.edu.au'
          || host === 'nsw.gov.au'
          || host.endsWith('.nsw.gov.au')
        )
      ) {
        return url.toString();
      }
    } catch {
      // Ignore malformed optional links and use the stable official site root.
    }
  }
  return OFFICIAL_CURRICULUM_ROOT;
}

function parseSyllabusItem(
  raw: unknown,
  expectedType: 'syllabus' | 'syllabus_external',
  fetchedAt: string,
): ParsedSyllabus | null {
  if (!isRecord(raw) || !isRecord(raw.system) || !isRecord(raw.elements)) return null;
  const system = parseSystem(raw.system, expectedType);
  if (!system) return null;
  const title = boundedText(elementValue(raw.elements, 'title'), 200);
  if (!title) return null;
  const status = taxonomyValues(raw.elements, 'status')[0] || {
    name: 'Unknown',
    codename: 'unknown',
  };
  const kind = expectedType === 'syllabus' ? 'reform' : 'external';
  const syllabusTaxonomy = taxonomyValues(raw.elements, 'syllabus')[0] || null;
  if (kind === 'reform' && !syllabusTaxonomy) return null;
  const publicationYear = numberElement(raw.elements, 'publication_year');
  const statusYear = numberElement(raw.elements, 'status_year');
  const ref: TaskSyllabusRef = {
    schema_version: 1,
    provider: OFFICIAL_OUTCOME_CATALOGUE_PROVIDER,
    system_id: system.id,
    system_codename: system.codename,
    taxonomy_codename: syllabusTaxonomy?.codename || null,
    title,
    publication_year: publicationYear,
    official_status: {
      name: status.name,
      codename: status.codename,
      year: statusYear,
    },
    lifecycle: lifecycleForSyllabusStatus(status.name, kind),
    source_url: officialSourceUrl(raw.elements),
    workflow_step: 'published',
    last_modified: system.last_modified,
    fetched_at: fetchedAt,
  };
  return { kind, ref };
}

function decodeHtmlEntities(value: string): string {
  const named: Record<string, string> = {
    amp: '&',
    apos: "'",
    gt: '>',
    lt: '<',
    nbsp: ' ',
    quot: '"',
  };
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === '#') {
      const hexadecimal = entity[1]?.toLowerCase() === 'x';
      const numeric = Number.parseInt(entity.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10);
      return Number.isInteger(numeric) && numeric > 0 && numeric <= 0x10ffff
        ? String.fromCodePoint(numeric)
        : match;
    }
    return named[entity.toLowerCase()] ?? match;
  });
}

export function officialRichTextToPlainText(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 20_000) return null;
  const withoutActiveContent = value
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(?:br|\/p|\/li|\/div|\/h[1-6])\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  const text = decodeHtmlEntities(withoutActiveContent)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text && text.length <= MAX_OUTCOME_DESCRIPTOR_LENGTH ? text : null;
}

function parseOutcomeItem(
  raw: unknown,
  syllabus: TaskSyllabusRef,
  fetchedAt: string,
): OfficialCatalogueOutcome | null {
  if (!isRecord(raw) || !isRecord(raw.system) || !isRecord(raw.elements)) return null;
  const system = parseSystem(raw.system, 'outcome');
  if (!system || !syllabus.taxonomy_codename) return null;
  const syllabusTaxonomies = taxonomyValues(raw.elements, 'syllabus');
  if (!syllabusTaxonomies.some((item) => item.codename === syllabus.taxonomy_codename)) {
    return null;
  }
  const code = normaliseOutcomeCode(elementValue(raw.elements, 'code'));
  const descriptor = officialRichTextToPlainText(
    elementValue(raw.elements, 'description'),
  );
  if (!code || !descriptor) return null;
  const stageNames = [
    ...taxonomyValues(raw.elements, 'stages__stage_groups'),
    ...taxonomyValues(raw.elements, 'stages__stages'),
    ...taxonomyValues(raw.elements, 'stages__stage_years'),
  ].map((item) => item.name);
  const uniqueStages = [...new Set(stageNames)];
  const catalogue: OutcomeCatalogueProvenance = {
    provider: OFFICIAL_OUTCOME_CATALOGUE_PROVIDER,
    official_outcome_id: system.id,
    syllabus_system_id: syllabus.system_id,
    syllabus_taxonomy_codename: syllabus.taxonomy_codename,
    workflow_step: 'published',
    last_modified: system.last_modified,
    fetched_at: fetchedAt,
  };
  return {
    id: `nesa:${system.id}`,
    code,
    descriptor,
    syllabus: {
      id: syllabus.system_id,
      title: syllabus.title,
      ...(syllabus.publication_year
        ? {
            version: String(syllabus.publication_year),
            year: syllabus.publication_year,
          }
        : {}),
      ...(uniqueStages.length ? { stage: uniqueStages.join(', ') } : {}),
      course: syllabus.title,
      source_url: syllabus.source_url,
    },
    source: 'catalogue',
    catalogue,
  };
}

function unsupportedReason(
  lifecycle: SyllabusLifecycle,
): UnsupportedCatalogueReason | null {
  return lifecycle === 'current' || lifecycle === 'transition'
    ? null
    : lifecycle;
}

export function normaliseOfficialCatalogueUuid(value: unknown): string | null {
  const id = boundedText(value, 64);
  return id && UUID_RE.test(id) ? id.toLowerCase() : null;
}

export function officialOutcomeMatchesCourseYear(
  outcome: OfficialCatalogueOutcome,
  courseYear: number,
): boolean {
  if (!Number.isInteger(courseYear) || courseYear < 7 || courseYear > 10) {
    return false;
  }
  const stages = outcome.syllabus?.stage;
  return typeof stages === 'string'
    && stages.split(',').map((value) => value.trim()).includes(String(courseYear));
}

export function catalogueEnabledFromEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env[OFFICIAL_OUTCOME_CATALOGUE_ENV] === 'true';
}

export class OfficialOutcomeCatalogue {
  private readonly enabled: boolean;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;

  constructor(options: OfficialOutcomeCatalogueOptions = {}) {
    this.enabled = options.enabled ?? catalogueEnabledFromEnvironment();
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.now = options.now ?? (() => new Date());
  }

  private async fetchItems(params: Record<string, string>): Promise<unknown[]> {
    const url = new URL(DELIVERY_ROOT);
    Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: 'GET',
        headers: { accept: 'application/json' },
        cache: 'no-store',
      });
    } catch {
      throw new OutcomeCatalogueError('upstream', 'Official catalogue request failed.');
    }
    if (!response.ok) {
      throw new OutcomeCatalogueError(
        'upstream',
        `Official catalogue returned HTTP ${response.status}.`,
      );
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new OutcomeCatalogueError('schema', 'Official catalogue returned invalid JSON.');
    }
    if (!isRecord(payload) || !Array.isArray(payload.items)) {
      throw new OutcomeCatalogueError(
        'schema',
        'Official catalogue response did not contain an items array.',
      );
    }
    return payload.items;
  }

  private async loadSyllabus(syllabusId: unknown): Promise<SyllabusReadResult> {
    if (!this.enabled) return { status: 'disabled' };
    const id = normaliseOfficialCatalogueUuid(syllabusId);
    if (!id) return { status: 'not_found' };
    const fetchedAt = this.now().toISOString();
    const [reformItems, externalItems] = await Promise.all([
      this.fetchItems({
        'system.type': 'syllabus',
        'system.id': id,
        elements: 'title,publication_year,status,status_year,syllabus',
        depth: '0',
        limit: '2',
      }),
      this.fetchItems({
        'system.type': 'syllabus_external',
        'system.id': id,
        elements: 'title,publication_year,status,status_year,syllabus',
        depth: '0',
        limit: '2',
      }),
    ]);
    const reform = reformItems
      .map((item) => parseSyllabusItem(item, 'syllabus', fetchedAt))
      .find((item): item is ParsedSyllabus => !!item);
    const external = externalItems
      .map((item) => parseSyllabusItem(item, 'syllabus_external', fetchedAt))
      .find((item): item is ParsedSyllabus => !!item);
    const selected = reform || external;
    if (!selected) return { status: 'not_found' };
    const reason = unsupportedReason(selected.ref.lifecycle);
    return reason
      ? { status: 'unsupported', reason, syllabus: selected.ref }
      : { status: 'available', syllabus: selected.ref };
  }

  async readSyllabus(syllabusId: unknown): Promise<SyllabusReadResult> {
    return this.loadSyllabus(syllabusId);
  }

  private async loadOutcomes(
    syllabus: TaskSyllabusRef,
  ): Promise<OfficialCatalogueOutcome[]> {
    if (!syllabus.taxonomy_codename) return [];
    const fetchedAt = this.now().toISOString();
    const items = await this.fetchItems({
      'system.type': 'outcome',
      'elements.syllabus[contains]': syllabus.taxonomy_codename,
      elements: [
        'code',
        'description',
        'syllabus',
        'stages__stage_groups',
        'stages__stages',
        'stages__stage_years',
      ].join(','),
      depth: '0',
      limit: String(MAX_CATALOGUE_OUTCOMES_PER_SYLLABUS + 1),
    });
    if (items.length > MAX_CATALOGUE_OUTCOMES_PER_SYLLABUS) {
      throw new OutcomeCatalogueError(
        'schema',
        'Official syllabus exceeded the bounded outcome limit.',
      );
    }
    const parsed = items
      .map((item) => parseOutcomeItem(item, syllabus, fetchedAt))
      .filter((item): item is OfficialCatalogueOutcome => !!item);
    if (items.length > 0 && parsed.length !== items.length) {
      throw new OutcomeCatalogueError(
        'schema',
        'One or more official outcome records failed schema validation.',
      );
    }
    return parsed;
  }

  async searchSyllabus(
    syllabusId: unknown,
    query = '',
    requestedLimit = 20,
    scope: OfficialOutcomeSearchScope = {},
  ): Promise<CatalogueSearchResult> {
    const syllabusResult = await this.loadSyllabus(syllabusId);
    if (syllabusResult.status === 'disabled') {
      return { status: 'disabled', outcomes: [] };
    }
    if (syllabusResult.status === 'not_found') {
      return { status: 'not_found', outcomes: [] };
    }
    if (syllabusResult.status === 'unsupported') {
      return { ...syllabusResult, outcomes: [] };
    }
    const outcomes = await this.loadOutcomes(syllabusResult.syllabus);
    const hasCourseYear = scope.courseYear !== undefined && scope.courseYear !== null;
    const scopedOutcomes = hasCourseYear
      ? outcomes.filter((outcome) =>
          officialOutcomeMatchesCourseYear(outcome, Number(scope.courseYear)))
      : outcomes;
    const needle = boundedText(query, 120)?.toLowerCase() || '';
    const matching = needle
      ? scopedOutcomes.filter((outcome) =>
          outcome.code.toLowerCase().includes(needle)
          || outcome.descriptor.toLowerCase().includes(needle))
      : scopedOutcomes;
    const limit = Number.isFinite(requestedLimit)
      ? Math.max(1, Math.min(MAX_SEARCH_RESULTS, Math.floor(requestedLimit)))
      : 20;
    return {
      status: 'available',
      syllabus: syllabusResult.syllabus,
      outcomes: matching.slice(0, limit),
      total_matching: matching.length,
      truncated: matching.length > limit,
    };
  }

  async resolveSelections(
    syllabusId: unknown,
    selections: OfficialOutcomeSelection[],
  ): Promise<CatalogueResolveResult> {
    const syllabusResult = await this.loadSyllabus(syllabusId);
    if (syllabusResult.status === 'disabled') {
      return { status: 'disabled', outcomes: [] };
    }
    if (syllabusResult.status === 'not_found') {
      return { status: 'not_found', outcomes: [] };
    }
    if (syllabusResult.status === 'unsupported') {
      return { ...syllabusResult, outcomes: [] };
    }
    const available = await this.loadOutcomes(syllabusResult.syllabus);
    const byId = new Map(
      available.map((outcome) => [outcome.catalogue.official_outcome_id, outcome]),
    );
    const byCode = new Map<string, OfficialCatalogueOutcome[]>();
    available.forEach((outcome) => {
      const values = byCode.get(outcome.code) || [];
      values.push(outcome);
      byCode.set(outcome.code, values);
    });
    const errors: Extract<CatalogueResolveResult, { status: 'available' }>['errors'] = [];
    const outcomes = selections.map((selection, index) => {
      const officialId = normaliseOfficialCatalogueUuid(selection.official_id);
      const code = selection.code ? normaliseOutcomeCode(selection.code) : null;
      if (!officialId && !code) {
        errors.push({ index, reason: 'invalid_reference' });
        return null;
      }
      if (officialId) {
        const outcome = byId.get(officialId);
        if (!outcome) {
          errors.push({ index, reason: 'not_in_syllabus' });
          return null;
        }
        if (code && outcome.code !== code) {
          errors.push({ index, reason: 'code_mismatch' });
          return null;
        }
        return outcome;
      }
      const matches = byCode.get(code!) || [];
      if (matches.length === 0) {
        errors.push({ index, reason: 'not_in_syllabus' });
        return null;
      }
      if (matches.length > 1) {
        errors.push({ index, reason: 'ambiguous_code' });
        return null;
      }
      return matches[0];
    });
    return {
      status: 'available',
      syllabus: syllabusResult.syllabus,
      outcomes,
      errors,
    };
  }
}

export function createOfficialOutcomeCatalogue(
  options: OfficialOutcomeCatalogueOptions = {},
): OfficialOutcomeCatalogue {
  return new OfficialOutcomeCatalogue(options);
}

export function officialOutcomeIdFromTaskId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^nesa:([0-9a-f-]{36})$/i.exec(value.trim());
  return match && UUID_RE.test(match[1]) ? match[1].toLowerCase() : null;
}

export function untrustedSyllabusSystemId(value: unknown): string | null {
  if (!isRecord(value)) return null;
  if (value.provider !== OFFICIAL_OUTCOME_CATALOGUE_PROVIDER) return null;
  return normaliseOfficialCatalogueUuid(value.system_id);
}
