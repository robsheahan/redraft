import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  canReadOutcomeCatalogue,
  searchConfiguredOutcomeCatalogue,
} from '../api/outcome-catalogue.js';
import { expectedCourseSyllabus } from '../api/task.js';
import {
  OFFICIAL_OUTCOME_CATALOGUE_PROVIDER,
  OfficialOutcomeCatalogue,
  OutcomeCatalogueError,
  catalogueEnabledFromEnvironment,
  lifecycleForSyllabusStatus,
  officialOutcomeMatchesCourseYear,
} from '../lib/official-outcome-catalogue.js';
import {
  OUTCOME_SYLLABUS_MAP_ENV,
  catalogueCourseYear,
  resolveOutcomeCatalogueSelector,
} from '../lib/outcome-catalogue-config.js';
import { validateTaskOutcomesForSave } from '../lib/task-outcome-save.js';
import {
  buildTaskContextSnapshot,
  taskForSubmissionContext,
} from '../lib/task-context.js';

const SYLLABUS_A = '11111111-1111-4111-8111-111111111111';
const SYLLABUS_B = '22222222-2222-4222-8222-222222222222';
const SYLLABUS_TRANSITION = '33333333-3333-4333-8333-333333333333';
const SYLLABUS_FUTURE = '44444444-4444-4444-8444-444444444444';
const SYLLABUS_LEGACY = '55555555-5555-4555-8555-555555555555';
const OUTCOME_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OUTCOME_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const STAGE_4_OUTCOME = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const STAGE_5_OUTCOME = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const LAST_MODIFIED = '2026-06-01T00:00:00.000Z';
const FETCHED_AT = new Date('2026-07-27T02:03:04.000Z');

function syllabusItem(options: {
  id: string;
  codename: string;
  title: string;
  status: string;
  statusCodename: string;
  taxonomy?: string;
  type?: 'syllabus' | 'syllabus_external';
}) {
  const type = options.type || 'syllabus';
  return {
    system: {
      id: options.id,
      codename: options.codename,
      type,
      workflow_step: 'published',
      last_modified: LAST_MODIFIED,
    },
    elements: {
      title: { type: 'text', value: options.title },
      publication_year: { type: 'number', value: 2024 },
      status: {
        type: 'taxonomy',
        value: [{ name: options.status, codename: options.statusCodename }],
      },
      status_year: { type: 'number', value: 2026 },
      syllabus: {
        type: 'taxonomy',
        value: options.taxonomy
          ? [{ name: options.title, codename: options.taxonomy }]
          : [],
      },
    },
  };
}

function outcomeItem(options: {
  id: string;
  codename: string;
  taxonomy: string;
  code: string;
  descriptor: string;
  workflowStep?: string;
  stageYears?: string[];
}) {
  return {
    system: {
      id: options.id,
      codename: options.codename,
      type: 'outcome',
      workflow_step: options.workflowStep || 'published',
      last_modified: LAST_MODIFIED,
    },
    elements: {
      code: { type: 'text', value: options.code },
      description: { type: 'rich_text', value: options.descriptor },
      syllabus: {
        type: 'taxonomy',
        value: [{ name: options.taxonomy, codename: options.taxonomy }],
      },
      stages__stage_groups: {
        type: 'taxonomy',
        value: [{ name: 'Stage 6', codename: 'stage_6' }],
      },
      stages__stages: { type: 'taxonomy', value: [] },
      stages__stage_years: {
        type: 'taxonomy',
        value: (options.stageYears || ['Year 11']).map((year) => ({
          name: year,
          codename: `year_${year.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
        })),
      },
    },
  };
}

const reformSyllabuses = [
  syllabusItem({
    id: SYLLABUS_A,
    codename: 'mathematics_a_11_12_2024',
    title: 'Mathematics A 11–12',
    status: 'Teach in 11–12',
    statusCodename: '_002664_teach_in_11_12',
    taxonomy: 'mathematics_a',
  }),
  syllabusItem({
    id: SYLLABUS_B,
    codename: 'mathematics_b_11_12_2024',
    title: 'Mathematics B 11–12',
    status: 'Teach in 11–12',
    statusCodename: 'teach_in_11_12',
    taxonomy: 'mathematics_b',
  }),
  syllabusItem({
    id: SYLLABUS_TRANSITION,
    codename: 'english_advanced_11_12_2024',
    title: 'English Advanced 11–12',
    status: 'Teach in Year 11',
    statusCodename: 'teach_in_year_11',
    taxonomy: 'english_advanced',
  }),
  syllabusItem({
    id: SYLLABUS_FUTURE,
    codename: 'future_course_2027',
    title: 'Future Course',
    status: 'New from 2027',
    statusCodename: 'new_from_2027',
    taxonomy: 'future_course',
  }),
];
const externalSyllabuses = [
  syllabusItem({
    id: SYLLABUS_LEGACY,
    codename: 'legacy_course_2017',
    title: 'Legacy Course 2017',
    status: 'Teach in Year 12',
    statusCodename: 'teach_in_year_12',
    type: 'syllabus_external',
  }),
];
const outcomesByTaxonomy: Record<string, unknown[]> = {
  mathematics_a: [
    outcomeItem({
      id: OUTCOME_A,
      codename: 'mathematics_a_working_mathematically',
      taxonomy: 'mathematics_a',
      code: 'MAO-WM-01',
      descriptor: '<p>Uses evidence &amp; reasoning.</p>',
    }),
  ],
  mathematics_b: [
    outcomeItem({
      id: OUTCOME_B,
      codename: 'mathematics_b_working_mathematically',
      taxonomy: 'mathematics_b',
      code: 'MAO-WM-01',
      descriptor: '<p>Applies reasoning in another syllabus.</p>',
    }),
  ],
  english_advanced: [
    outcomeItem({
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      codename: 'english_advanced_outcome',
      taxonomy: 'english_advanced',
      code: 'EA11-01',
      descriptor: '<p>Creates a sustained response.</p>',
    }),
  ],
  future_course: [],
};

function createFixtureFetch(options: {
  malformedOutcomeTaxonomy?: string;
  outcomesByTaxonomy?: Record<string, unknown[]>;
} = {}) {
  const requests: URL[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(
      input instanceof Request ? input.url : String(input),
    );
    requests.push(url);
    const type = url.searchParams.get('system.type');
    const id = url.searchParams.get('system.id');
    let items: unknown[] = [];
    if (type === 'syllabus') {
      items = reformSyllabuses.filter((item) => item.system.id === id);
    } else if (type === 'syllabus_external') {
      items = externalSyllabuses.filter((item) => item.system.id === id);
    } else if (type === 'outcome') {
      const taxonomy = url.searchParams.get('elements.syllabus[contains]') || '';
      items = (options.outcomesByTaxonomy || outcomesByTaxonomy)[taxonomy] || [];
      if (options.malformedOutcomeTaxonomy === taxonomy && items[0]) {
        items = [{
          ...(items[0] as any),
          system: {
            ...(items[0] as any).system,
            workflow_step: 'draft',
          },
        }];
      }
    }
    return new Response(JSON.stringify({ items }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return { fetchImpl, requests };
}

function enabledCatalogue(fixture = createFixtureFetch()) {
  return {
    fixture,
    catalogue: new OfficialOutcomeCatalogue({
      enabled: true,
      fetchImpl: fixture.fetchImpl,
      now: () => FETCHED_AT,
    }),
  };
}

assert.equal(catalogueEnabledFromEnvironment({}), false);
assert.equal(
  catalogueEnabledFromEnvironment({ NESA_OUTCOME_CATALOGUE_APPROVED: 'true' }),
  true,
);
assert.equal(
  catalogueEnabledFromEnvironment({ NESA_OUTCOME_CATALOGUE_APPROVED: 'TRUE' }),
  false,
  'the permission flag must be an explicit lower-case true',
);

const configuredCourse = 'Year 10 Science';
const configuredEnv = {
  NESA_OUTCOME_CATALOGUE_APPROVED: 'true',
  [OUTCOME_SYLLABUS_MAP_ENV]: JSON.stringify({
    [configuredCourse]: SYLLABUS_A,
  }),
};
assert.deepEqual(
  resolveOutcomeCatalogueSelector({ course: configuredCourse }, configuredEnv),
  {
    status: 'resolved',
    source: 'course',
    course: configuredCourse,
    syllabusId: SYLLABUS_A,
  },
);
assert.deepEqual(
  expectedCourseSyllabus(
    [{ source: 'catalogue', code: 'SC5-WS-01' }],
    configuredCourse,
    configuredEnv,
  ),
  { expectedSyllabusId: SYLLABUS_A },
  'official task writes must use the exact server-mapped syllabus for their course',
);
assert.deepEqual(
  expectedCourseSyllabus(
    [{ source: 'teacher', code: 'SC5-WS-01' }],
    configuredCourse,
    {},
  ),
  { expectedSyllabusId: null },
  'custom outcomes must remain usable when official catalogue access is disabled',
);

let configuredSearchCalls = 0;
const configuredSearch = await searchConfiguredOutcomeCatalogue({
  course: configuredCourse,
  query: 'evidence',
  limit: 5,
}, {
  env: configuredEnv,
  catalogue: {
    async searchSyllabus(syllabusId, query, limit, scope) {
      configuredSearchCalls += 1;
      assert.equal(syllabusId, SYLLABUS_A);
      assert.equal(query, 'evidence');
      assert.equal(limit, 5);
      assert.deepEqual(scope, { courseYear: 10 });
      return { status: 'not_found', outcomes: [] };
    },
  },
});
assert.equal(configuredSearch.selector.status, 'resolved');
assert.equal(configuredSearchCalls, 1);
assert.equal(catalogueCourseYear(configuredCourse), 10);
assert.equal(catalogueCourseYear('English Advanced'), null);

const yearScopedFixture = enabledCatalogue(createFixtureFetch({
  outcomesByTaxonomy: {
    ...outcomesByTaxonomy,
    mathematics_a: [
      outcomeItem({
        id: STAGE_4_OUTCOME,
        codename: 'stage_4_outcome',
        taxonomy: 'mathematics_a',
        code: 'MA4-SCP-01',
        descriptor: '<p>Applies Stage 4 reasoning.</p>',
        stageYears: ['7', '8'],
      }),
      outcomeItem({
        id: STAGE_5_OUTCOME,
        codename: 'stage_5_outcome',
        taxonomy: 'mathematics_a',
        code: 'MA5-SCP-01',
        descriptor: '<p>Applies Stage 5 reasoning.</p>',
        stageYears: ['9', '10'],
      }),
    ],
  },
}));
const yearSevenSearch = await yearScopedFixture.catalogue.searchSyllabus(
  SYLLABUS_A,
  '',
  20,
  { courseYear: 7 },
);
assert.equal(yearSevenSearch.status, 'available');
if (yearSevenSearch.status !== 'available') {
  throw new Error('the scoped fixture syllabus should be available');
}
assert.deepEqual(
  yearSevenSearch.outcomes.map((outcome) => outcome.id),
  [`nesa:${STAGE_4_OUTCOME}`],
  'a Year 7 search must not expose Stage 5 outcomes from the same syllabus',
);
assert.equal(
  officialOutcomeMatchesCourseYear(yearSevenSearch.outcomes[0], 7),
  true,
);
assert.equal(
  officialOutcomeMatchesCourseYear(yearSevenSearch.outcomes[0], 9),
  false,
);
const inScopeSave = await validateTaskOutcomesForSave([
  {
    id: `nesa:${STAGE_4_OUTCOME}`,
    code: 'MA4-SCP-01',
    descriptor: 'Untrusted client descriptor.',
    source: 'catalogue',
  },
], {
  expectedCourse: 'Year 7 Mathematics',
  expectedSyllabusId: SYLLABUS_A,
  syllabusRef: yearSevenSearch.syllabus,
  catalogue: yearScopedFixture.catalogue,
});
assert.equal(inScopeSave.ok, true);

const crossStageSave = await validateTaskOutcomesForSave([
  {
    id: `nesa:${STAGE_5_OUTCOME}`,
    code: 'MA5-SCP-01',
    descriptor: 'Attempted cross-stage selection.',
    source: 'catalogue',
  },
], {
  expectedCourse: 'Year 7 Mathematics',
  expectedSyllabusId: SYLLABUS_A,
  syllabusRef: yearSevenSearch.syllabus,
  catalogue: yearScopedFixture.catalogue,
});
assert.equal(crossStageSave.ok, false);
assert.equal(
  !crossStageSave.ok ? crossStageSave.code : null,
  'OUTCOME_COURSE_SCOPE_MISMATCH',
  'the save boundary must reject another stage from the same official syllabus',
);

for (const malformedMap of [
  '{not-json',
  JSON.stringify({ [configuredCourse]: 'not-a-uuid' }),
  JSON.stringify({ 'year 10 science': SYLLABUS_A }),
]) {
  const malformed = await searchConfiguredOutcomeCatalogue({
    course: configuredCourse,
    query: '',
    limit: 20,
  }, {
    env: {
      NESA_OUTCOME_CATALOGUE_APPROVED: 'true',
      [OUTCOME_SYLLABUS_MAP_ENV]: malformedMap,
    },
    catalogue: {
      async searchSyllabus() {
        throw new Error('malformed configuration must not call the provider');
      },
    },
  });
  assert.equal(malformed.selector.status, 'mapping_invalid');
}

const unknownCourse = await searchConfiguredOutcomeCatalogue({
  course: 'year 10 science',
  query: '',
  limit: 20,
}, {
  env: configuredEnv,
  catalogue: {
    async searchSyllabus() {
      throw new Error('non-canonical course must not call the provider');
    },
  },
});
assert.equal(unknownCourse.selector.status, 'invalid');
assert.equal(
  unknownCourse.selector.status === 'invalid' ? unknownCourse.selector.code : null,
  'INVALID_CANONICAL_COURSE',
);

const unmappedCourse = await searchConfiguredOutcomeCatalogue({
  course: 'Mathematics Advanced',
  query: '',
  limit: 20,
}, {
  env: configuredEnv,
  catalogue: {
    async searchSyllabus() {
      throw new Error('unmapped course must not call the provider');
    },
  },
});
assert.equal(unmappedCourse.selector.status, 'unconfigured');
assert.equal(
  unmappedCourse.selector.status === 'unconfigured'
    ? unmappedCourse.selector.code
    : null,
  'COURSE_CATALOGUE_UNCONFIGURED',
);
assert.deepEqual(
  expectedCourseSyllabus(
    [{ source: 'catalogue', code: 'MAO-WM-01' }],
    'Mathematics Advanced',
    configuredEnv,
  ),
  {
    status: 400,
    code: 'COURSE_CATALOGUE_UNCONFIGURED',
    error: 'No official outcome catalogue is configured for this course.',
  },
);

const noPermission = await searchConfiguredOutcomeCatalogue({
  course: configuredCourse,
  query: '',
  limit: 20,
}, {
  env: {
    [OUTCOME_SYLLABUS_MAP_ENV]: '{malformed-but-never-parsed',
  },
  catalogue: {
    async searchSyllabus() {
      throw new Error('disabled catalogue must not call the provider');
    },
  },
});
assert.equal(noPermission.selector.status, 'disabled');

let explicitIdCalls = 0;
const explicitId = await searchConfiguredOutcomeCatalogue({
  syllabusId: SYLLABUS_B,
  query: '',
  limit: 20,
}, {
  env: {
    NESA_OUTCOME_CATALOGUE_APPROVED: 'true',
    [OUTCOME_SYLLABUS_MAP_ENV]: '{malformed-but-irrelevant',
  },
  catalogue: {
    async searchSyllabus(syllabusId) {
      explicitIdCalls += 1;
      assert.equal(syllabusId, SYLLABUS_B);
      return { status: 'not_found', outcomes: [] };
    },
  },
});
assert.deepEqual(explicitId.selector, {
  status: 'resolved',
  source: 'syllabus_id',
  syllabusId: SYLLABUS_B,
});
assert.equal(explicitIdCalls, 1);

let disabledFetchCalls = 0;
const disabledCatalogue = new OfficialOutcomeCatalogue({
  enabled: false,
  fetchImpl: (async () => {
    disabledFetchCalls += 1;
    throw new Error('disabled catalogue must not fetch');
  }) as typeof fetch,
});
assert.deepEqual(
  await disabledCatalogue.searchSyllabus(SYLLABUS_A),
  { status: 'disabled', outcomes: [] },
);
assert.equal(disabledFetchCalls, 0);

const searchFixture = enabledCatalogue();
const search = await searchFixture.catalogue.searchSyllabus(
  SYLLABUS_A,
  'evidence',
  10,
);
assert.equal(search.status, 'available');
if (search.status !== 'available') throw new Error('fixture syllabus should be available');
assert.equal(search.syllabus.system_id, SYLLABUS_A);
assert.equal(search.syllabus.taxonomy_codename, 'mathematics_a');
assert.equal(search.syllabus.lifecycle, 'current');
assert.equal(search.syllabus.official_status.codename, '_002664_teach_in_11_12');
assert.equal(search.syllabus.workflow_step, 'published');
assert.equal(search.syllabus.fetched_at, FETCHED_AT.toISOString());
assert.equal(search.outcomes.length, 1);
assert.equal(search.outcomes[0].id, `nesa:${OUTCOME_A}`);
assert.equal(search.outcomes[0].descriptor, 'Uses evidence & reasoning.');
assert.equal(search.outcomes[0].catalogue.syllabus_system_id, SYLLABUS_A);
const outcomeRequests = searchFixture.fixture.requests.filter(
  (url) => url.searchParams.get('system.type') === 'outcome',
);
assert.equal(outcomeRequests.length, 1);
assert.equal(
  outcomeRequests[0].searchParams.get('elements.syllabus[contains]'),
  'mathematics_a',
  'every outcome read must be scoped to one syllabus taxonomy',
);
assert.equal(
  outcomeRequests[0].searchParams.get('depth'),
  '0',
  'catalogue reads must not expand linked content',
);

const duplicateFixture = enabledCatalogue();
const resolvedA = await duplicateFixture.catalogue.resolveSelections(
  SYLLABUS_A,
  [{ code: 'MAO-WM-01' }],
);
const resolvedB = await duplicateFixture.catalogue.resolveSelections(
  SYLLABUS_B,
  [{ code: 'MAO-WM-01' }],
);
assert.equal(resolvedA.status, 'available');
assert.equal(resolvedB.status, 'available');
if (resolvedA.status !== 'available' || resolvedB.status !== 'available') {
  throw new Error('both fixture syllabuses should resolve');
}
assert.equal(resolvedA.outcomes[0]?.catalogue.official_outcome_id, OUTCOME_A);
assert.equal(resolvedB.outcomes[0]?.catalogue.official_outcome_id, OUTCOME_B);
assert.notEqual(
  resolvedA.outcomes[0]?.descriptor,
  resolvedB.outcomes[0]?.descriptor,
  'a duplicate code in another syllabus must never win resolution',
);

const wrongSyllabus = await duplicateFixture.catalogue.resolveSelections(
  SYLLABUS_A,
  [{ official_id: OUTCOME_B, code: 'MAO-WM-01' }],
);
assert.equal(wrongSyllabus.status, 'available');
if (wrongSyllabus.status !== 'available') throw new Error('fixture syllabus should resolve');
assert.deepEqual(wrongSyllabus.outcomes, [null]);
assert.equal(wrongSyllabus.errors[0]?.reason, 'not_in_syllabus');

const transitionFixture = enabledCatalogue();
const transition = await transitionFixture.catalogue.searchSyllabus(
  SYLLABUS_TRANSITION,
);
assert.equal(transition.status, 'available');
if (transition.status !== 'available') throw new Error('transition should be explicit but usable');
assert.equal(transition.syllabus.lifecycle, 'transition');
assert.equal(lifecycleForSyllabusStatus('Teach in Year 12'), 'transition');
assert.equal(lifecycleForSyllabusStatus('New from Term 4'), 'future');
assert.equal(lifecycleForSyllabusStatus('In development'), 'in_development');
assert.equal(lifecycleForSyllabusStatus('Outgoing'), 'outgoing');
assert.equal(lifecycleForSyllabusStatus('Unexpected status'), 'unknown');

const unsupportedFixture = enabledCatalogue();
const future = await unsupportedFixture.catalogue.searchSyllabus(SYLLABUS_FUTURE);
const legacy = await unsupportedFixture.catalogue.searchSyllabus(SYLLABUS_LEGACY);
assert.equal(future.status, 'unsupported');
assert.equal(future.status === 'unsupported' ? future.reason : null, 'future');
assert.equal(legacy.status, 'unsupported');
assert.equal(
  legacy.status === 'unsupported' ? legacy.reason : null,
  'legacy_external',
);
assert.equal(
  unsupportedFixture.fixture.requests.filter(
    (url) => url.searchParams.get('system.type') === 'outcome',
  ).length,
  0,
  'unsupported and legacy syllabus reads must not request descriptors',
);

const malformedFixture = enabledCatalogue(
  createFixtureFetch({ malformedOutcomeTaxonomy: 'mathematics_a' }),
);
await assert.rejects(
  malformedFixture.catalogue.searchSyllabus(SYLLABUS_A),
  (error: unknown) =>
    error instanceof OutcomeCatalogueError && error.kind === 'schema',
  'non-published or malformed feed records must fail closed',
);

const saveFixture = enabledCatalogue();
const forgedSave = await validateTaskOutcomesForSave([
  {
    id: `nesa:${OUTCOME_A}`,
    code: 'MAO-WM-01',
    descriptor: 'Forged client descriptor.',
    source: 'catalogue',
    syllabus: {
      id: SYLLABUS_B,
      title: 'Forged syllabus',
      source_url: 'https://example.invalid/not-official',
    },
    catalogue: {
      provider: OFFICIAL_OUTCOME_CATALOGUE_PROVIDER,
      official_outcome_id: OUTCOME_B,
      syllabus_system_id: SYLLABUS_B,
    },
  },
], {
  expectedCourse: 'Mathematics',
  syllabusRef: {
    provider: OFFICIAL_OUTCOME_CATALOGUE_PROVIDER,
    system_id: SYLLABUS_A,
    title: 'Untrusted client title',
  },
  catalogue: saveFixture.catalogue,
});
assert.equal(forgedSave.ok, true);
assert.equal(forgedSave.syllabusRef?.title, 'Mathematics A 11–12');
assert.equal(forgedSave.outcomes[0].id, `nesa:${OUTCOME_A}`);
assert.equal(forgedSave.outcomes[0].descriptor, 'Uses evidence & reasoning.');
assert.equal(forgedSave.outcomes[0].source, 'catalogue');
assert.equal(forgedSave.outcomes[0].syllabus?.id, SYLLABUS_A);
assert.equal(forgedSave.outcomes[0].catalogue?.official_outcome_id, OUTCOME_A);
assert.equal(
  forgedSave.issues.some((item) => item.code === 'catalogue_descriptor_replaced'),
  true,
);

const saveWrongSyllabus = await validateTaskOutcomesForSave([
  {
    id: `nesa:${OUTCOME_B}`,
    code: 'MAO-WM-01',
    descriptor: 'Attempted cross-syllabus descriptor.',
    source: 'catalogue',
  },
], {
  syllabusRef: {
    provider: OFFICIAL_OUTCOME_CATALOGUE_PROVIDER,
    system_id: SYLLABUS_A,
  },
  catalogue: saveFixture.catalogue,
});
assert.equal(saveWrongSyllabus.ok, false);
assert.equal(
  !saveWrongSyllabus.ok ? saveWrongSyllabus.code : null,
  'OUTCOME_NOT_IN_SYLLABUS',
);

const wrongCourseSyllabus = await validateTaskOutcomesForSave([
  {
    id: `nesa:${OUTCOME_A}`,
    code: 'MAO-WM-01',
    descriptor: 'Claimed official descriptor.',
    source: 'catalogue',
  },
], {
  expectedCourse: 'Mathematics',
  expectedSyllabusId: SYLLABUS_B,
  syllabusRef: {
    provider: OFFICIAL_OUTCOME_CATALOGUE_PROVIDER,
    system_id: SYLLABUS_A,
  },
  catalogue: saveFixture.catalogue,
});
assert.equal(wrongCourseSyllabus.ok, false);
assert.equal(
  !wrongCourseSyllabus.ok ? wrongCourseSyllabus.code : null,
  'SYLLABUS_COURSE_MISMATCH',
  'a valid official syllabus must still be rejected when it is not the server-mapped syllabus for the selected course',
);

const missingSyllabusRef = await validateTaskOutcomesForSave([
  {
    id: `nesa:${OUTCOME_A}`,
    code: 'MAO-WM-01',
    descriptor: 'Claimed official descriptor.',
    source: 'catalogue',
  },
]);
assert.equal(missingSyllabusRef.ok, false);
assert.equal(
  !missingSyllabusRef.ok ? missingSyllabusRef.code : null,
  'SYLLABUS_REF_REQUIRED',
);

const disabledOfficialSave = await validateTaskOutcomesForSave([
  {
    id: `nesa:${OUTCOME_A}`,
    code: 'MAO-WM-01',
    descriptor: 'Claimed official descriptor.',
    source: 'catalogue',
  },
], {
  syllabusRef: {
    provider: OFFICIAL_OUTCOME_CATALOGUE_PROVIDER,
    system_id: SYLLABUS_A,
  },
  catalogue: disabledCatalogue,
});
assert.equal(disabledOfficialSave.ok, false);
assert.equal(
  !disabledOfficialSave.ok ? disabledOfficialSave.code : null,
  'CATALOGUE_DISABLED',
);
assert.equal(disabledFetchCalls, 0);

const customSave = await validateTaskOutcomesForSave([
  {
    id: 'nesa:spoofed-custom-id',
    code: 'SC5-WS-01',
    descriptor: 'School-authored evidence outcome.',
    source: 'teacher',
    catalogue: {
      provider: OFFICIAL_OUTCOME_CATALOGUE_PROVIDER,
      official_outcome_id: OUTCOME_A,
    },
  },
], {
  syllabusRef: null,
  catalogue: disabledCatalogue,
});
assert.equal(customSave.ok, true);
assert.equal(customSave.syllabusRef, null);
assert.equal(customSave.outcomes[0].source, 'teacher');
assert.equal(customSave.outcomes[0].id, 'SC5-WS-01');
assert.equal(customSave.outcomes[0].catalogue, undefined);
assert.equal(customSave.outcomes[0].descriptor, 'School-authored evidence outcome.');

const legacyCustomFixture = enabledCatalogue();
const legacyCustomSave = await validateTaskOutcomesForSave([
  {
    code: 'LC12-01',
    descriptor: 'School-authored legacy outcome.',
    source: 'teacher',
  },
], {
  syllabusRef: {
    provider: OFFICIAL_OUTCOME_CATALOGUE_PROVIDER,
    system_id: SYLLABUS_LEGACY,
  },
  catalogue: legacyCustomFixture.catalogue,
});
assert.equal(legacyCustomSave.ok, true);
assert.equal(legacyCustomSave.syllabusRef?.lifecycle, 'legacy_external');
assert.equal(legacyCustomSave.outcomes[0].source, 'teacher');
assert.match(legacyCustomSave.warnings.join(' '), /teacher-authored outcomes remain supported/i);

assert.equal(
  canReadOutcomeCatalogue({ app_metadata: { role: 'teacher' } }),
  true,
);
assert.equal(
  canReadOutcomeCatalogue({ app_metadata: { role: 'student' } }),
  false,
);
assert.equal(
  canReadOutcomeCatalogue({ user_metadata: { role: 'teacher' } } as any),
  false,
  'user-controlled metadata must not grant catalogue access',
);

const contextSnapshot = buildTaskContextSnapshot({
  task_version: 2,
  title: 'Scoped task',
  course: 'Mathematics',
  syllabus_ref: forgedSave.syllabusRef,
  outcomes: forgedSave.outcomes,
});
assert.deepEqual(contextSnapshot.syllabus_ref, forgedSave.syllabusRef);
assert.notEqual(
  contextSnapshot.context_hash,
  buildTaskContextSnapshot({
    task_version: 2,
    title: 'Scoped task',
    course: 'Mathematics',
    syllabus_ref: null,
    outcomes: forgedSave.outcomes,
  }).context_hash,
);
const historical = taskForSubmissionContext(
  {
    task_version: 3,
    syllabus_ref: null,
    outcomes: [],
  },
  contextSnapshot,
);
assert.deepEqual(historical.syllabus_ref, forgedSave.syllabusRef);

const taskRoute = readFileSync(
  new URL('../api/task.ts', import.meta.url),
  'utf8',
);
assert.match(
  taskRoute,
  /resolveOutcomeCatalogueSelector\(\{ course \}, env\)/,
  'task writes must resolve the exact selected course through the server-owned syllabus map',
);
assert.match(
  taskRoute,
  /expectedSyllabusId:\s*expectedSyllabus\.expectedSyllabusId/,
  'task writes must pass the server-mapped syllabus id into canonical outcome validation',
);

const migration = readFileSync(
  new URL(
    '../supabase/migrations/20260727071503_task_syllabus_ref.sql',
    import.meta.url,
  ),
  'utf8',
);
assert.match(migration, /add column if not exists syllabus_ref jsonb/);
assert.match(migration, /tasks_syllabus_ref_shape_check/);
assert.match(migration, /nesa_nsw_curriculum_kontent/);
assert.match(migration, /syllabus_ref ->> 'lifecycle' in/);

const envExample = readFileSync(
  new URL('../.env.example', import.meta.url),
  'utf8',
);
assert.match(
  envExample,
  /^NESA_OUTCOME_CATALOGUE_APPROVED=true$/m,
  'the approved repository configuration must explicitly enable the catalogue',
);
const configuredMapLine = envExample.match(
  /^NESA_OUTCOME_SYLLABUS_MAP=(.+)$/m,
)?.[1]?.trim();
assert.ok(configuredMapLine, 'the approved course-to-syllabus map is required');
const configuredMapJson = configuredMapLine.startsWith("'")
  && configuredMapLine.endsWith("'")
  ? configuredMapLine.slice(1, -1)
  : configuredMapLine;
const approvedCourseMap = JSON.parse(configuredMapJson) as Record<string, string>;
assert.ok(Object.keys(approvedCourseMap).length > 0);
assert.ok(Object.keys(approvedCourseMap).length <= 200);
const approvedEnvironment = {
  NESA_OUTCOME_CATALOGUE_APPROVED: 'true',
  [OUTCOME_SYLLABUS_MAP_ENV]: JSON.stringify(approvedCourseMap),
};
for (const [course, syllabusId] of Object.entries(approvedCourseMap)) {
  assert.deepEqual(
    resolveOutcomeCatalogueSelector({ course }, approvedEnvironment),
    {
      status: 'resolved',
      source: 'course',
      course,
      syllabusId,
    },
    `the checked-in catalogue map must resolve ${course} exactly`,
  );
}
assert.equal(
  approvedCourseMap['English Advanced'],
  undefined,
  'a course spanning old and new teaching cohorts must not select one transition syllabus globally',
);
assert.equal(
  approvedCourseMap.Biology,
  undefined,
  'a future syllabus must remain on the custom-outcome path until it is current',
);
assert.equal(
  approvedCourseMap['Year 7 Mathematics'],
  undefined,
  'a syllabus with unresolved linked descriptors must remain on the custom-outcome path',
);

console.log('Permission-gated official outcome catalogue checks passed.');
