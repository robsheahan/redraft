import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const browserWindow: Record<string, any> = {};
const context = {
  window: browserWindow,
  URL,
  Map,
  Set,
  Array,
  Object,
  String,
  Number,
  JSON,
  Math,
  encodeURIComponent,
};
vm.runInNewContext(
  readFileSync(new URL('../public/js/task-meta.js', import.meta.url), 'utf8'),
  context,
);
vm.runInNewContext(
  readFileSync(new URL('../public/js/outcome-selector.js', import.meta.url), 'utf8'),
  context,
);

const selector = browserWindow.OutcomeSelector;
const taskOutcomes = browserWindow.TaskOutcomes;
assert.ok(selector);

const syllabusRef = {
  schema_version: 1,
  provider: 'nesa_nsw_curriculum_kontent',
  system_id: '11111111-1111-4111-8111-111111111111',
  system_codename: 'mathematics-k-10-2022',
  taxonomy_codename: 'mathematics-k-10',
  title: 'Mathematics K–10 Syllabus (2022)',
  publication_year: 2022,
  official_status: { name: 'Current', codename: 'current', year: 2022 },
  lifecycle: 'current',
  source_url: 'https://curriculum.nsw.edu.au/learning-areas/mathematics',
  workflow_step: 'published',
  last_modified: '2026-07-01T00:00:00.000Z',
  fetched_at: '2026-07-27T00:00:00.000Z',
};
const officialOutcome = {
  id: 'nesa:22222222-2222-4222-8222-222222222222',
  code: 'MA5-ALG-C-01',
  descriptor: 'Applies algebraic techniques to solve problems.',
  syllabus: {
    id: syllabusRef.system_id,
    title: syllabusRef.title,
    version: '2022',
    stage: 'Stage 5',
    course: syllabusRef.title,
    source_url: syllabusRef.source_url,
  },
  source: 'catalogue',
  catalogue: {
    provider: 'nesa_nsw_curriculum_kontent',
    official_outcome_id: '22222222-2222-4222-8222-222222222222',
    syllabus_system_id: syllabusRef.system_id,
    syllabus_taxonomy_codename: syllabusRef.taxonomy_codename,
    workflow_step: 'published',
    last_modified: '2026-07-01T00:00:00.000Z',
    fetched_at: '2026-07-27T00:00:00.000Z',
  },
};

const officialState = {
  items: [{ kind: 'official', raw: officialOutcome }],
  maxOutcomes: 12,
  course: 'Year 10 Mathematics',
  selectionCourse: 'Year 10 Mathematics',
  selectionSyllabusRef: syllabusRef,
  activeSyllabusRef: syllabusRef,
  catalogueStatus: 'available',
};
const officialChecked = selector.validateState(officialState, taskOutcomes);
assert.equal(officialChecked.ok, true);
assert.equal(
  JSON.stringify(officialChecked.outcomes[0]),
  JSON.stringify(officialOutcome),
  'official outcome objects and catalogue provenance must survive validation byte-for-byte',
);
assert.equal(
  JSON.stringify(officialChecked.syllabus_ref),
  JSON.stringify(syllabusRef),
  'the canonical syllabus reference must accompany official selections',
);

const unavailableChecked = selector.validateState(
  { ...officialState, catalogueStatus: 'unavailable', activeSyllabusRef: null },
  taskOutcomes,
);
assert.equal(unavailableChecked.ok, false);
assert.equal(
  unavailableChecked.issues.some((entry: any) => entry.code === 'official_catalogue_unverified'),
  true,
  'stored official outcomes must fail closed when the exact course cannot be verified',
);

const differentRef = { ...syllabusRef, system_id: '33333333-3333-4333-8333-333333333333' };
const remappedChecked = selector.validateState(
  { ...officialState, activeSyllabusRef: differentRef },
  taskOutcomes,
);
assert.equal(remappedChecked.ok, false);
assert.equal(
  remappedChecked.issues.some((entry: any) => entry.code === 'official_syllabus_changed'),
  true,
  'an exact-course remap must block stale stored official selections',
);
const newVersionChecked = selector.validateState(
  {
    ...officialState,
    activeSyllabusRef: {
      ...syllabusRef,
      publication_year: 2027,
      official_status: { name: 'Current', codename: 'current', year: 2027 },
    },
  },
  taskOutcomes,
);
assert.equal(newVersionChecked.ok, false);
assert.equal(
  newVersionChecked.issues.some((entry: any) => entry.code === 'official_syllabus_changed'),
  true,
  'a new syllabus version at the same provider id must not silently inherit old official selections',
);

const changedCourse = selector.validateState(
  { ...officialState, course: 'Year 10 Science' },
  taskOutcomes,
);
assert.equal(changedCourse.ok, false);
assert.equal(
  changedCourse.issues.some((entry: any) => entry.code === 'official_course_changed'),
  true,
);

const customChecked = selector.validateState({
  items: [{
    kind: 'custom',
    raw: {
      code: 'SC5-WS-01',
      descriptor: 'Uses a school inquiry process to evaluate evidence.',
      source: 'teacher',
    },
  }],
  maxOutcomes: 12,
  course: 'Year 10 Science',
  selectionCourse: '',
  selectionSyllabusRef: syllabusRef,
  activeSyllabusRef: syllabusRef,
  catalogueStatus: 'available',
}, taskOutcomes);
assert.equal(customChecked.ok, true);
assert.equal(customChecked.outcomes[0].source, 'teacher');
assert.equal(customChecked.syllabus_ref, null, 'custom-only selections must clear syllabus_ref');

const customCourseWarning = selector.validateState({
  ...customChecked,
  items: [{
    kind: 'custom',
    raw: {
      code: 'SC5-WS-01',
      descriptor: 'Uses a school inquiry process to evaluate evidence.',
      source: 'teacher',
    },
  }],
  course: 'Year 10 Mathematics',
  catalogueStatus: 'available',
}, taskOutcomes);
assert.equal(customCourseWarning.ok, true);
assert.equal(
  customCourseWarning.issues.some((entry: any) => entry.code === 'course_mismatch'),
  true,
  'custom outcomes must receive conservative wrong-course-family warnings',
);

const missingDescriptor = selector.validateState({
  items: [{ kind: 'custom', raw: { code: 'SC5-WS-01', source: 'teacher' } }],
  maxOutcomes: 12,
  course: 'Year 10 Science',
  catalogueStatus: 'available',
}, taskOutcomes);
assert.equal(missingDescriptor.ok, false);
assert.equal(
  missingDescriptor.issues.some((entry: any) => entry.code === 'descriptor_required'),
  true,
);
const overCap = selector.validateState({
  items: Array.from({ length: 13 }, (_, index) => ({
    kind: 'custom',
    raw: {
      descriptor: `School outcome descriptor ${index + 1}.`,
      source: 'teacher',
    },
  })),
  maxOutcomes: 12,
  course: 'Year 10 Science',
  catalogueStatus: 'available',
}, taskOutcomes);
assert.equal(overCap.ok, false);
assert.equal(overCap.outcomes.length, 12);
assert.equal(
  overCap.issues.some((entry: any) => entry.code === 'too_many_outcomes'),
  true,
);

const incompleteProvenance = selector.normaliseInitialItems(
  [{ ...officialOutcome, catalogue: undefined }],
  syllabusRef,
  taskOutcomes,
);
assert.equal(incompleteProvenance[0].kind, 'custom');
assert.equal(incompleteProvenance[0].raw.source, 'legacy');
const officialWithoutStoredRef = selector.normaliseInitialItems(
  [officialOutcome],
  null,
  taskOutcomes,
);
assert.equal(officialWithoutStoredRef[0].kind, 'custom');
assert.equal(
  officialWithoutStoredRef[0].raw.source,
  'legacy',
  'legacy records without a canonical syllabus_ref must never be promoted to official',
);

assert.equal(
  selector.buildCatalogueUrl({
    course: 'Year 10 Mathematics',
    query: 'MA5 algebra',
    limit: 20,
  }),
  '/api/outcome-catalogue?course=Year%2010%20Mathematics&q=MA5%20algebra&limit=20',
);
assert.equal(
  selector.buildCatalogueUrl({
    syllabusId: syllabusRef.system_id,
    query: '',
    limit: 50,
  }),
  `/api/outcome-catalogue?syllabus_id=${syllabusRef.system_id}&q=&limit=50`,
);
assert.throws(
  () => selector.buildCatalogueUrl({ course: 'Biology', syllabusId: syllabusRef.system_id }),
  /Exactly one/,
);

const newTaskPage = readFileSync(new URL('../public/new-task.html', import.meta.url), 'utf8');
const detailPage = readFileSync(new URL('../public/task-detail.html', import.meta.url), 'utf8');
for (const [name, page] of [
  ['new-task.html', newTaskPage],
  ['task-detail.html', detailPage],
] as const) {
  assert.match(page, /<script src="\/js\/outcome-selector\.js"><\/script>/, `${name} must load the shared selector`);
  assert.match(page, /OutcomeSelector\.create\(/, `${name} must mount the shared selector`);
  assert.match(page, /syllabus_ref:/, `${name} must send canonical syllabus state`);
}
assert.doesNotMatch(newTaskPage, /id="outcomesText"/);
assert.doesNotMatch(detailPage, /id="editOutcomes"/);

console.log('Outcome selector checks passed.');
