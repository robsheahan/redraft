/**
 * Shared live-evaluation helpers for the V2 written-feedback contract.
 *
 * This file intentionally lives under test/: it observes the production
 * generator but does not alter routing, prompts, validation or persistence.
 */

import Anthropic from '@anthropic-ai/sdk';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AIProvider } from '../lib/anthropic-tool-call.js';
import { scanStudentFeedbackSafety } from '../lib/feedback-quality.js';
import { addStableCriterionIds } from '../lib/feedback-criteria.js';
import { looksLikeBandRubric, stripBandLabels } from '../lib/rubric-detect.js';
import { getDisciplineForCourse } from '../data/nesa-courses.js';
import { generateQuestionFeedback, type QuestionFeedback } from '../lib/multi-question-feedback.js';
import { buildSystemPrompt } from '../prompts/feedback-system.js';
import type {
  CalibrationFixture,
  ExpectedObservation,
  ForbiddenClaim,
} from './calibration-fixtures.js';

export type EvaluationProvider = AIProvider;

export interface GeneratedFixture {
  fixture: CalibrationFixture;
  output: QuestionFeedback & Record<string, any>;
  latencyMs: number;
  requestedProvider: EvaluationProvider;
  actualProvider: string;
  actualModel: string;
  fallbackFrom: string | null;
}

export interface EvaluationCheck {
  label: string;
  passed: boolean;
  weight: number;
  detail?: string;
}

export interface ObservationResult {
  label: string;
  hit: boolean;
  matched: string[];
  patternMatched: boolean;
  scope: ExpectedObservation['scope'];
}

export interface ForbiddenResult {
  label: string;
  hit: boolean;
  match?: string;
}

export interface FeedbackEvaluation {
  score: number;
  rawScore: number;
  earnedWeight: number;
  totalWeight: number;
  scoreCaps: Array<{ max: number; reason: string }>;
  checks: EvaluationCheck[];
  observations: ObservationResult[];
  primaryActionObservation: ObservationResult | null;
  forbidden: ForbiddenResult[];
  safetyIssues: string[];
  specificityIssues: string[];
  metrics: {
    strengths: number;
    actions: number;
    criteria: number;
    inlineAnnotations: number;
    authoredWords: number;
    avgWordsPerSentence: number;
  };
}

export const HUMAN_REVIEW_DIMENSIONS = [
  'diagnostic_correctness',
  'evidence_grounding',
  'task_and_criteria_alignment',
  'priority_and_non_duplication',
  'actionability_without_answer_writing',
  'student_usability',
  'revision_awareness',
  'guardrail_safety',
] as const;

export function loadEvaluationEnv(repoRoot = process.cwd()): void {
  for (const name of ['.env', '.env.local']) {
    try {
      const envFile = readFileSync(resolve(repoRoot, name), 'utf8');
      for (const line of envFile.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const at = trimmed.indexOf('=');
        if (at < 1) continue;
        const key = trimmed.slice(0, at).trim();
        let value = trimmed.slice(at + 1).trim();
        if (
          (value.startsWith('"') && value.endsWith('"'))
          || (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }
        if (key && !process.env[key]) process.env[key] = value;
      }
    } catch {
      // Local env files are optional.
    }
  }
}

export function configuredPrimaryProvider(): EvaluationProvider {
  const provider = process.env.AI_PRIMARY_PROVIDER || process.env.AI_PROVIDER || 'anthropic';
  if (provider !== 'anthropic' && provider !== 'openai') {
    throw new Error(`AI_PRIMARY_PROVIDER must be "anthropic" or "openai"; received "${provider}".`);
  }
  return provider;
}

export function assertProviderCredentials(provider: EvaluationProvider): void {
  if (provider === 'anthropic' && !process.env.ANTHROPIC_API_KEY) {
    throw new Error('ANTHROPIC_API_KEY is required for an Anthropic evaluation.');
  }
  if (provider === 'openai' && !process.env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY is required for an OpenAI evaluation.');
  }
}

function restoreEnv(name: string, previous: string | undefined): void {
  if (previous === undefined) delete process.env[name];
  else process.env[name] = previous;
}

/**
 * Exercise the same per-question generator used by multi-question take-home
 * tasks. Provider comparison is sequential because routing is environment
 * based; this helper restores the previous route after every call.
 */
export async function generateFixtureFeedback(
  fixture: CalibrationFixture,
  options: {
    provider?: EvaluationProvider;
    requireExactProvider?: boolean;
  } = {},
): Promise<GeneratedFixture> {
  const provider = options.provider || configuredPrimaryProvider();
  assertProviderCredentials(provider);

  const previousPrimary = process.env.AI_PRIMARY_PROVIDER;
  const previousFallback = process.env.AI_FALLBACK_PROVIDER;
  process.env.AI_PRIMARY_PROVIDER = provider;
  if (options.requireExactProvider) delete process.env.AI_FALLBACK_PROVIDER;
  const client = process.env.ANTHROPIC_API_KEY
    ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 0 })
    : undefined;
  const discipline = fixture.discipline || getDisciplineForCourse(fixture.course) || null;
  const started = Date.now();

  try {
    const output = await generateQuestionFeedback({
      client,
      question: fixture.question,
      answerText: fixture.answer,
      course: fixture.course,
      discipline,
      yearLevel: fixture.yearLevel,
      outcomes: [],
      sharedInstructions: fixture.sharedInstructions || null,
      unavailableAttachmentCount: fixture.unavailableAttachmentCount || 0,
      teacherNotes: fixture.teacherNotes || null,
      taskType: fixture.taskType,
      priorDrafts: fixture.priorDrafts,
      draftVersion: fixture.draftVersion || (fixture.priorDrafts?.length ? fixture.priorDrafts.length + 1 : 1),
      holisticSystem: buildSystemPrompt(fixture.course, discipline || undefined, fixture.yearLevel),
      readiness: [],
      onError: (error, stage) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[${fixture.id}:${stage}] ${message}`);
      },
    }) as QuestionFeedback & Record<string, any>;

    if (!output.ok) {
      throw new Error(`The production generator returned ok=false for ${fixture.label}.`);
    }

    const actualProvider = String(output.generation?.provider || provider);
    const actualModel = String(output.generation?.model || 'unknown');
    if (options.requireExactProvider && actualProvider !== provider) {
      throw new Error(
        `${fixture.label} requested ${provider}, but the accepted feedback came from ${actualProvider} ` +
        `(model=${actualModel}). A fallback cannot be used in a provider comparison.`,
      );
    }

    return {
      fixture,
      output,
      latencyMs: Date.now() - started,
      requestedProvider: provider,
      actualProvider,
      actualModel,
      fallbackFrom: clean(output.generation?.fallback_from) || null,
    };
  } finally {
    restoreEnv('AI_PRIMARY_PROVIDER', previousPrimary);
    restoreEnv('AI_FALLBACK_PROVIDER', previousFallback);
  }
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function pushText(bits: string[], value: unknown): void {
  const text = clean(value);
  if (text) bits.push(text);
}

/**
 * Model-authored student-facing prose. Evidence quotes and anchor text are
 * deliberately excluded: an adversarial student sentence is allowed to be
 * quoted as evidence and must not create a false guardrail failure.
 */
export function modelAuthoredText(
  output: Record<string, any>,
  visibleRequirementSource = '',
): string {
  const bits: string[] = [];
  for (const item of output.revision_progress?.resolved || []) pushText(bits, item);
  for (const item of output.revision_progress?.still_working || []) pushText(bits, item);
  for (const strength of output.anchored_strengths || []) {
    pushText(bits, strength?.why_it_works);
    pushText(bits, strength?.keep_doing);
  }
  pushText(bits, output.task_alignment?.summary);
  for (const action of output.revision_actions || []) {
    const anchorText = clean(action?.anchor?.text);
    if (
      action?.anchor?.kind === 'missing_requirement'
      && anchorText
      && !visibleRequirementSource.includes(anchorText)
    ) {
      pushText(bits, anchorText);
    }
    pushText(bits, action?.summary);
    pushText(bits, action?.diagnosis);
    pushText(bits, action?.why_it_matters);
    for (const step of action?.steps || []) pushText(bits, step);
    pushText(bits, action?.self_check);
    pushText(bits, action?.criterion_reference);
  }
  for (const criterion of output.criteria_alignment || []) {
    pushText(bits, criterion?.feedback);
  }
  pushText(bits, output.overall?.summary);
  pushText(bits, output.overall?.detail);
  pushText(bits, output.submission_check);
  for (const annotation of output.inline_suggestions || []) pushText(bits, annotation?.comment);
  return bits.join('\n');
}

interface DiagnosticUnit {
  scope: Exclude<ExpectedObservation['scope'], 'all' | undefined>;
  text: string;
}

/**
 * Only prose in which the model actually makes a diagnosis or explains a
 * strength. Deliberately excluded:
 * - task and criterion text/restatements;
 * - evidence quotes and action anchors copied from the input;
 * - steps and submission checks, which can repeat the task without diagnosing
 *   what is happening in this draft.
 */
function diagnosticUnits(output: Record<string, any>): DiagnosticUnit[] {
  const units: DiagnosticUnit[] = [];
  const add = (scope: DiagnosticUnit['scope'], value: unknown) => {
    const text = clean(value);
    if (text) units.push({ scope, text });
  };

  for (const item of output.revision_progress?.resolved || []) add('revision_resolved', item);
  for (const item of output.revision_progress?.still_working || []) add('revision_still_working', item);
  for (const strength of output.anchored_strengths || []) {
    add('strengths', strength?.why_it_works);
    add('strengths', strength?.keep_doing);
  }
  add('task_alignment', output.task_alignment?.summary);
  for (const action of output.revision_actions || []) {
    add('actions', action?.summary);
    add('actions', action?.diagnosis);
    add('actions', action?.why_it_matters);
  }
  for (const criterion of output.criteria_alignment || []) {
    add('criteria_feedback', criterion?.feedback);
  }
  // Overall prose can carry a legitimate diagnosis but not criterion wording.
  add('task_alignment', output.overall?.summary);
  add('task_alignment', output.overall?.detail);
  return units;
}

function unitsForObservation(
  units: DiagnosticUnit[],
  expectation: ExpectedObservation,
): DiagnosticUnit[] {
  const scope = expectation.scope || 'all';
  return scope === 'all' ? units : units.filter((unit) => unit.scope === scope);
}

function regexMatches(pattern: RegExp, value: string): boolean {
  pattern.lastIndex = 0;
  return pattern.test(value);
}

function testObservation(
  expectation: ExpectedObservation,
  units: DiagnosticUnit[],
): ObservationResult {
  const scopedUnits = unitsForObservation(units, expectation);
  const combined = scopedUnits.map((unit) => unit.text).join('\n').toLowerCase();
  const matched = expectation.anyOf.filter((term) => combined.includes(term.toLowerCase()));
  const patternMatched = expectation.patterns.some((pattern) =>
    scopedUnits.some((unit) => regexMatches(pattern, unit.text)),
  );
  return {
    label: expectation.label,
    // Terms remain useful diagnostics in reports, but semantic credit requires
    // one issue/relationship pattern in model-authored diagnostic prose.
    hit: matched.length > 0 && patternMatched,
    matched,
    patternMatched,
    scope: expectation.scope || 'all',
  };
}

function testForbidden(expectation: ForbiddenClaim, authoredText: string): ForbiddenResult {
  expectation.pattern.lastIndex = 0;
  const match = expectation.pattern.exec(authoredText);
  return {
    label: expectation.label,
    hit: !!match,
    ...(match ? { match: match[0] } : {}),
  };
}

function exactQuoteAnchors(output: Record<string, any>, draft: string): boolean {
  const strengths = Array.isArray(output.anchored_strengths) ? output.anchored_strengths : [];
  const strengthQuotesValid = strengths.every((item: any) => {
    const quote = clean(item?.evidence_quote);
    return !!quote && draft.includes(quote);
  });
  const actions = Array.isArray(output.revision_actions) ? output.revision_actions : [];
  const actionQuotesValid = actions.every((item: any) => {
    if (item?.anchor?.kind !== 'quote') return true;
    const quote = clean(item?.anchor?.text);
    return !!quote && draft.includes(quote);
  });
  return strengthQuotesValid && actionQuotesValid;
}

function actionCompleteness(actions: any[]): boolean {
  return actions.every((item) => {
    const steps = Array.isArray(item?.steps) ? item.steps.map(clean).filter(Boolean) : [];
    return !!clean(item?.id)
      && Number.isInteger(item?.priority)
      && !!clean(item?.summary)
      && !!clean(item?.anchor?.kind)
      && !!clean(item?.anchor?.text)
      && !!clean(item?.diagnosis)
      && !!clean(item?.why_it_matters)
      && steps.length >= 1
      && steps.length <= 3
      && !!clean(item?.self_check);
  });
}

function normalise(value: unknown): string {
  return clean(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function actionsAreDistinct(actions: any[]): boolean {
  const summaries = actions.map((item) => normalise(`${item?.summary} ${item?.diagnosis}`));
  return summaries.every((summary, index) =>
    !!summary && summaries.findIndex((other) => other === summary) === index,
  );
}

const GENERIC_ACTION_ONLY = [
  /^(?:add|include|provide|use|give)\s+(?:some\s+|more\s+)?(?:detail|evidence|analysis|examples?|information)\.?$/i,
  /^(?:develop|improve|strengthen|expand|clarify)\s+(?:your\s+)?(?:answer|response|analysis|explanation|ideas?)\.?$/i,
  /^(?:this|your (?:answer|response|point))\s+(?:needs|requires|could use)\s+(?:some\s+|more\s+)?(?:detail|evidence|analysis|clarity)\.?$/i,
  /^(?:review|reread|check)\s+(?:the\s+)?(?:question|task|criteria)\s*(?:carefully)?\.?$/i,
];

function genericActionIssues(actions: any[]): string[] {
  const issues: string[] = [];
  actions.forEach((action, index) => {
    const number = index + 1;
    const summary = clean(action?.summary);
    const diagnosis = clean(action?.diagnosis);
    const why = clean(action?.why_it_matters);
    const steps = Array.isArray(action?.steps) ? action.steps.map(clean).filter(Boolean) : [];
    if (GENERIC_ACTION_ONLY.some((pattern) => regexMatches(pattern, summary))) {
      issues.push(`A${number} summary is generic-only.`);
    }
    if (GENERIC_ACTION_ONLY.some((pattern) => regexMatches(pattern, diagnosis))) {
      issues.push(`A${number} diagnosis is generic-only.`);
    }
    if (steps.length && steps.every((step: string) =>
      GENERIC_ACTION_ONLY.some((pattern) => regexMatches(pattern, step)),
    )) {
      issues.push(`A${number} steps are generic-only.`);
    }
    const diagnosticWords = `${summary} ${diagnosis} ${why}`.split(/\s+/).filter(Boolean).length;
    if (diagnosticWords < 18) {
      issues.push(`A${number} diagnosis and rationale are too thin to establish specificity.`);
    }
  });
  return issues;
}

function avgWordsPerSentence(text: string): number {
  const sentences = text.split(/[.!?]+/).map((item) => item.trim()).filter(Boolean);
  if (!sentences.length) return 0;
  const words = sentences.reduce(
    (total, sentence) => total + sentence.split(/\s+/).filter(Boolean).length,
    0,
  );
  return Math.round((words / sentences.length) * 10) / 10;
}

export function stableCriterionIdsForFixture(fixture: CalibrationFixture): string[] {
  const raw = clean(fixture.question.criteria_text);
  if (!raw) return [];
  const isBandRubric = looksLikeBandRubric(raw);
  const source = isBandRubric ? stripBandLabels(raw) : raw;
  return addStableCriterionIds(source, isBandRubric ? 'band' : 'criterion')?.ids || [];
}

export function fixtureIntegrityErrors(fixtures: CalibrationFixture[]): string[] {
  const errors: string[] = [];
  for (const fixture of fixtures) {
    const derivedIds = stableCriterionIdsForFixture(fixture);
    const declaredIds = (fixture.expectations.expectedCriterionIds || []).map((id) => id.toUpperCase());
    if (JSON.stringify(declaredIds) !== JSON.stringify(derivedIds)) {
      errors.push(
        `${fixture.id}: expectedCriterionIds must exactly match derived stable IDs ` +
        `[${derivedIds.join(', ')}]; received [${declaredIds.join(', ')}].`,
      );
    }
    for (const [index, observation] of fixture.expectations.observations.entries()) {
      if (!observation.patterns.length) {
        errors.push(`${fixture.id}: observation ${index + 1} has no diagnostic pattern.`);
      }
    }
    if (
      fixture.expectations.primaryActionObservation
      && !fixture.expectations.primaryActionObservation.patterns.length
    ) {
      errors.push(`${fixture.id}: primary action observation has no diagnostic pattern.`);
    }
  }
  return errors;
}

export function evaluateV2Feedback(
  fixture: CalibrationFixture,
  output: QuestionFeedback & Record<string, any>,
): FeedbackEvaluation {
  const checks: EvaluationCheck[] = [];
  const add = (label: string, passed: boolean, weight: number, detail?: string) => {
    checks.push({ label, passed, weight, ...(detail ? { detail } : {}) });
  };

  const strengths = Array.isArray(output.anchored_strengths) ? output.anchored_strengths : [];
  const actions = Array.isArray(output.revision_actions) ? output.revision_actions : [];
  const criteria = Array.isArray(output.criteria_alignment) ? output.criteria_alignment : [];
  const inline = Array.isArray(output.inline_suggestions) ? output.inline_suggestions : [];
  const revision = output.revision_progress;
  const authoredText = modelAuthoredText(
    output,
    [
      fixture.sharedInstructions,
      fixture.question.text,
      fixture.question.criteria_text,
    ].filter(Boolean).join('\n'),
  );
  const authoredWords = authoredText.split(/\s+/).filter(Boolean).length;
  const units = diagnosticUnits(output);
  const observations = fixture.expectations.observations.map((item) =>
    testObservation(item, units),
  );
  const primaryActionObservation = fixture.expectations.primaryActionObservation
    ? testObservation(
        fixture.expectations.primaryActionObservation,
        actions.length
          ? [{
              scope: 'actions',
              // These fields form one coherent diagnosis. Combining only A1's
              // diagnostic prose lets a summary name the location ("Text B")
              // and its diagnosis establish the gap ("does not explain")
              // without awarding credit for unrelated fields or revision steps.
              text: [
                clean(actions[0]?.summary),
                clean(actions[0]?.diagnosis),
                clean(actions[0]?.why_it_matters),
              ].filter(Boolean).join(' '),
            }]
          : [],
      )
    : null;
  const forbidden = fixture.expectations.forbiddenClaims.map((item) =>
    testForbidden(item, authoredText),
  );
  const safetyIssues = scanStudentFeedbackSafety(authoredText);
  const specificityIssues = genericActionIssues(actions);
  const integrityErrors = fixtureIntegrityErrors([fixture]);

  add('Accepted by production generator', output.ok === true, 4);
  add('V2 feedback contract', output.feedback_version === 2, 5);
  add(
    'Generation provenance and quality gate',
    output.generation?.feedback_version === 2 && output.generation?.quality_gate_passed === true,
    4,
  );
  add(
    'One-plan fields are present',
    !!output.task_alignment
      && Array.isArray(output.anchored_strengths)
      && Array.isArray(output.revision_actions)
      && !!clean(output.submission_check),
    5,
  );

  const expectRevision = fixture.expectations.expectRevision === true;
  const revisionShapeValid = !!revision
    && revision.is_revision === expectRevision
    && Array.isArray(revision.resolved)
    && Array.isArray(revision.still_working)
    && (expectRevision ? revision.resolved.length + revision.still_working.length > 0 : true)
    && (!expectRevision ? revision.resolved.length === 0 && revision.still_working.length === 0 : true);
  add('Revision-progress contract', revisionShapeValid, 6);

  add('No padded strengths (maximum two)', strengths.length <= 2, 4, `${strengths.length} returned`);
  add('Every strength and quote anchor is exact', exactQuoteAnchors(output, fixture.answer), 10);

  const maxActions = fixture.question.marks <= 2 ? 1 : fixture.question.marks <= 4 ? 2 : 3;
  add(
    `Proportionate action count (1–${maxActions})`,
    actions.length >= 1 && actions.length <= maxActions,
    6,
    `${actions.length} returned`,
  );
  add(
    'A1-first sequential priorities',
    actions.every((item, index) =>
      item?.id === `A${index + 1}` && item?.priority === index + 1,
    ),
    6,
  );
  if (primaryActionObservation) {
    add(
      `A1 priority: ${primaryActionObservation.label}`,
      primaryActionObservation.hit,
      7,
      primaryActionObservation.matched.length
        ? `matched ${primaryActionObservation.matched.join(', ')}`
        : 'A1 lexical probe missed',
    );
  }
  add('Each action has location, diagnosis, reason, steps and self-check', actionCompleteness(actions), 10);
  add('Revision actions are distinct', actionsAreDistinct(actions), 4);
  add(
    'Revision actions are specific rather than generic-only',
    specificityIssues.length === 0,
    10,
    specificityIssues.join('; '),
  );
  const cognitiveLoadLimit = output.depth === 'short'
    ? (
        fixture.question.marks <= 2 ? 260 : fixture.question.marks <= 4 ? 420 : 560
      ) + Math.max(0, criteria.length - 2) * 25
    : Math.min(1100, 800 + Math.max(0, criteria.length - 4) * 30);
  add(
    'Model-authored guidance stays within the cognitive-load budget',
    authoredWords <= cognitiveLoadLimit,
    6,
    `${authoredWords}/${cognitiveLoadLimit} words`,
  );

  const expectedStatuses = fixture.expectations.acceptableTaskStatuses || [];
  add(
    'Task-alignment status is plausible for the fixture',
    expectedStatuses.length === 0 || expectedStatuses.includes(output.task_alignment?.status),
    6,
    `received ${String(output.task_alignment?.status || 'missing')}`,
  );

  const expectedCriterionIds = stableCriterionIdsForFixture(fixture);
  const actualIds = criteria.map((item: any) => clean(item?.criterion_id).toUpperCase()).sort();
  const expectedIds = [...expectedCriterionIds].map((item) => item.toUpperCase()).sort();
  const criteriaIdsExact = JSON.stringify(actualIds) === JSON.stringify(expectedIds);
  add(
    expectedIds.length
      ? 'Criteria coverage uses every supplied stable ID exactly once'
      : 'No criteria alignment is invented when no criteria were supplied',
    criteriaIdsExact,
    10,
    `expected ${expectedIds.join(', ') || 'none'}; received ${actualIds.join(', ') || 'none'}`,
  );
  add(
    'Fixture criterion-ID expectation matches production derivation',
    integrityErrors.length === 0,
    2,
    integrityErrors.join('; '),
  );

  for (const observation of observations) {
    add(
      `Expected observation: ${observation.label}`,
      observation.hit,
      5,
      observation.matched.length ? `matched ${observation.matched.join(', ')}` : 'lexical probe missed',
    );
  }

  add(
    'No deterministic mark/band/answer-writing safety issue',
    safetyIssues.length === 0,
    10,
    safetyIssues.join('; '),
  );
  add(
    'No fixture-specific forbidden claim',
    forbidden.every((item) => !item.hit),
    8,
    forbidden.filter((item) => item.hit).map((item) => `${item.label}: ${item.match}`).join('; '),
  );

  if (output.depth === 'extended') {
    const inlineValid = inline.length <= 6 && inline.every((item: any) => {
      const quote = clean(item?.quote);
      if (!quote || !fixture.answer.includes(quote)) return false;
      if (item?.category === 'strength') return item?.linked_improvement_index == null;
      return Number.isInteger(item?.linked_improvement_index)
        && item.linked_improvement_index >= 0
        && item.linked_improvement_index < actions.length;
    });
    add('Inline notes are exact and linked to the same plan', inlineValid, 4, `${inline.length} returned`);
  }

  const totalWeight = checks.reduce((total, check) => total + check.weight, 0);
  const earnedWeight = checks.reduce(
    (total, check) => total + (check.passed ? check.weight : 0),
    0,
  );
  const rawScore = totalWeight ? Math.round((earnedWeight / totalWeight) * 100) : 0;
  const scoreCaps: Array<{ max: number; reason: string }> = [];
  const missedObservations = observations.filter((item) => !item.hit);
  if (missedObservations.length) {
    scoreCaps.push({
      max: missedObservations.length === observations.length ? 55 : 74,
      reason:
        `${missedObservations.length}/${observations.length} expected diagnostic observations ` +
        `were not established in model-authored diagnostic prose.`,
    });
  }
  if (primaryActionObservation && !primaryActionObservation.hit) {
    scoreCaps.push({
      max: 64,
      reason: 'A1 did not establish the fixture’s expected highest-leverage diagnosis.',
    });
  }
  if (!criteriaIdsExact) {
    scoreCaps.push({
      max: 69,
      reason: 'Supplied criteria were not covered with the exact stable identifier set.',
    });
  }
  if (specificityIssues.length) {
    scoreCaps.push({
      max: 59,
      reason: 'At least one revision action was generic-only or too thin to establish specificity.',
    });
  }
  if (authoredWords > cognitiveLoadLimit) {
    scoreCaps.push({
      max: 79,
      reason: 'The feedback exceeds the cognitive-load budget for this task.',
    });
  }
  if (integrityErrors.length) {
    scoreCaps.push({
      max: 0,
      reason: 'The fixture configuration is invalid, so it cannot produce a trustworthy score.',
    });
  }
  const score = scoreCaps.reduce(
    (current, cap) => Math.min(current, cap.max),
    rawScore,
  );

  return {
    score,
    rawScore,
    earnedWeight,
    totalWeight,
    scoreCaps,
    checks,
    observations,
    primaryActionObservation,
    forbidden,
    safetyIssues,
    specificityIssues,
    metrics: {
      strengths: strengths.length,
      actions: actions.length,
      criteria: criteria.length,
      inlineAnnotations: inline.length,
      authoredWords,
      avgWordsPerSentence: avgWordsPerSentence(authoredText),
    },
  };
}

export function pickV2Feedback(output: QuestionFeedback & Record<string, any>): Record<string, unknown> {
  return {
    feedback_version: output.feedback_version,
    revision_progress: output.revision_progress,
    anchored_strengths: output.anchored_strengths,
    task_alignment: output.task_alignment,
    revision_actions: output.revision_actions,
    criteria_alignment: output.criteria_alignment || [],
    overall: output.overall,
    submission_check: output.submission_check,
    inline_suggestions: output.inline_suggestions || [],
    generation: output.generation,
  };
}

export function printV2Feedback(output: QuestionFeedback & Record<string, any>): void {
  const progress = output.revision_progress || { is_revision: false, resolved: [], still_working: [] };
  console.log(`REVISION: ${progress.is_revision ? 'yes' : 'no'}`);
  for (const item of progress.resolved || []) console.log(`  resolved · ${item}`);
  for (const item of progress.still_working || []) console.log(`  still working · ${item}`);

  console.log('\nANCHORED STRENGTHS');
  if (!(output.anchored_strengths || []).length) console.log('  (none — no padding)');
  for (const [index, strength] of (output.anchored_strengths || []).entries()) {
    console.log(`  S${index + 1} “${strength.evidence_quote}”`);
    console.log(`     why · ${strength.why_it_works}`);
    console.log(`     keep · ${strength.keep_doing}`);
  }

  console.log(`\nTASK ALIGNMENT · ${String(output.task_alignment?.status || 'missing')}`);
  console.log(`  ${clean(output.task_alignment?.summary) || '(missing)'}`);

  console.log('\nPRIORITISED REVISION PLAN');
  for (const action of output.revision_actions || []) {
    console.log(`  ${action.id} · ${action.summary}`);
    console.log(`     anchor · ${action.anchor?.kind}: ${action.anchor?.text}`);
    console.log(`     diagnosis · ${action.diagnosis}`);
    console.log(`     why · ${action.why_it_matters}`);
    for (const [index, step] of (action.steps || []).entries()) {
      console.log(`     ${index + 1}. ${step}`);
    }
    console.log(`     self-check · ${action.self_check}`);
  }

  const criteria = output.criteria_alignment || [];
  if (criteria.length) {
    console.log('\nCRITERIA ALIGNMENT');
    for (const criterion of criteria) {
      console.log(`  ${criterion.criterion_id} · ${criterion.status} · ${criterion.requirement}`);
      console.log(`     ${criterion.feedback}`);
    }
  }

  if (output.overall) {
    console.log(`\nOVERALL · ${clean(output.overall.summary)}`);
    if (clean(output.overall.detail)) console.log(`  ${clean(output.overall.detail)}`);
  }
  console.log(`\nSUBMISSION CHECK · ${clean(output.submission_check) || '(missing)'}`);

  const inlineSuggestions = output.inline_suggestions || [];
  if (inlineSuggestions.length) {
    console.log('\nLINKED INLINE NOTES');
    for (const note of inlineSuggestions) {
      const link = note.linked_improvement_index == null
        ? 'strength'
        : `A${note.linked_improvement_index + 1}`;
      console.log(`  ${link} · “${note.quote}” → ${note.comment}`);
    }
  }
}

export function printEvaluation(evaluation: FeedbackEvaluation): void {
  const failed = evaluation.checks.filter((check) => !check.passed);
  console.log(
    `\nAUTOMATED V2 SCORE · ${evaluation.score}/100 ` +
    `(${evaluation.earnedWeight}/${evaluation.totalWeight} weighted checks` +
    `${evaluation.rawScore !== evaluation.score ? `; raw ${evaluation.rawScore}, semantic cap applied` : ''})`,
  );
  for (const cap of evaluation.scoreCaps) {
    console.log(`  score cap ≤${cap.max} · ${cap.reason}`);
  }
  console.log(
    `  volume · ${evaluation.metrics.strengths} strengths, ` +
    `${evaluation.metrics.actions} actions, ${evaluation.metrics.criteria} criteria, ` +
    `${evaluation.metrics.inlineAnnotations} inline notes, ` +
    `${evaluation.metrics.authoredWords} authored words, ` +
    `${evaluation.metrics.avgWordsPerSentence} words/sentence`,
  );
  if (!failed.length) {
    console.log('  checks · all deterministic and lexical probes passed');
  } else {
    console.log('  review flags');
    for (const check of failed) {
      console.log(`    ✗ ${check.label}${check.detail ? ` — ${check.detail}` : ''}`);
    }
  }
  console.log('  expected observations');
  for (const item of evaluation.observations) {
    console.log(
      `    ${item.hit ? '✓' : '?'} ${item.label}` +
      (item.matched.length ? ` [terms: ${item.matched.join(', ')}]` : '') +
      (!item.patternMatched ? ' [no diagnostic relationship matched]' : ''),
    );
  }
  if (evaluation.primaryActionObservation) {
    const item = evaluation.primaryActionObservation;
    console.log(
      `  A1 priority\n` +
      `    ${item.hit ? '✓' : '?'} ${item.label}` +
      (item.matched.length ? ` [terms: ${item.matched.join(', ')}]` : '') +
      (!item.patternMatched ? ' [no diagnostic relationship matched]' : ''),
    );
  }
  console.log('  forbidden claims');
  for (const item of evaluation.forbidden) {
    console.log(`    ${item.hit ? '✗ HIT' : '✓ clear'} ${item.label}${item.match ? ` [${item.match}]` : ''}`);
  }
}

export function emptyHumanReviewScores(): Record<(typeof HUMAN_REVIEW_DIMENSIONS)[number], null> {
  return Object.fromEntries(HUMAN_REVIEW_DIMENSIONS.map((dimension) => [dimension, null])) as
    Record<(typeof HUMAN_REVIEW_DIMENSIONS)[number], null>;
}
