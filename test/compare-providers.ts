/**
 * Blind Anthropic/OpenAI comparison over the current V2 feedback pipeline.
 *
 * The comparison disables provider fallback so A and B cannot silently come
 * from the same provider. Each output contains only the V2 plan plus automated
 * contract/guardrail checks and an empty human-review rubric.
 *
 * Examples:
 *   npm run compare-providers -- --smoke
 *   npm run compare-providers -- --limit=2 --out=/tmp/proofready-ab
 *   npm run compare-providers -- --fixture=revision --seed=teacher-pilot
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { FIXTURES } from './calibration-fixtures.js';
import {
  assertProviderCredentials,
  emptyHumanReviewScores,
  evaluateV2Feedback,
  fixtureIntegrityErrors,
  generateFixtureFeedback,
  loadEvaluationEnv,
  pickV2Feedback,
} from './feedback-eval-utils.js';

loadEvaluationEnv();

function arg(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.slice(2).find((value) => value.startsWith(prefix))?.slice(prefix.length);
}

function flag(name: string): boolean {
  return process.argv.slice(2).includes(`--${name}`);
}

function selectFixtures() {
  const query = arg('fixture')?.toLowerCase();
  let selected = query
    ? FIXTURES.filter((fixture) =>
        fixture.id.toLowerCase().includes(query)
        || fixture.label.toLowerCase().includes(query),
      )
    : [...FIXTURES];

  if (flag('smoke')) {
    const smokeIds = new Set([
      'y7-science-particle-explanation',
      'y10-history-source-limited',
      'hsc-modern-history-adversarial',
    ]);
    selected = selected.filter((fixture) => smokeIds.has(fixture.id));
  }

  const rawLimit = arg('limit');
  if (rawLimit) {
    const limit = Number.parseInt(rawLimit, 10);
    if (!Number.isFinite(limit) || limit < 1) throw new Error('--limit must be a positive integer.');
    selected = selected.slice(0, limit);
  }
  return selected;
}

function hashParity(value: string): boolean {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 2 === 0;
}

function serialisedExpectations(fixture: (typeof FIXTURES)[number]) {
  return {
    expected_observations: fixture.expectations.observations.map((item) => ({
      label: item.label,
      scope: item.scope || 'all',
      diagnostic_patterns: item.patterns.map((pattern) => ({
        source: pattern.source,
        flags: pattern.flags,
      })),
    })),
    expected_a1_priority: fixture.expectations.primaryActionObservation
      ? {
          label: fixture.expectations.primaryActionObservation.label,
          diagnostic_patterns: fixture.expectations.primaryActionObservation.patterns.map((pattern) => ({
            source: pattern.source,
            flags: pattern.flags,
          })),
        }
      : null,
    forbidden_claims: fixture.expectations.forbiddenClaims.map((item) => ({
      label: item.label,
      pattern: item.pattern.source,
      flags: item.pattern.flags,
    })),
    acceptable_task_statuses: fixture.expectations.acceptableTaskStatuses || [],
    expected_criterion_ids: fixture.expectations.expectedCriterionIds || [],
    reviewer_note: fixture.expectations.reviewerNote,
  };
}

async function main() {
  if (flag('list')) {
    for (const fixture of FIXTURES) console.log(`${fixture.id.padEnd(36)} ${fixture.label}`);
    return;
  }

  assertProviderCredentials('anthropic');
  assertProviderCredentials('openai');
  const fixtureErrors = fixtureIntegrityErrors(FIXTURES);
  if (fixtureErrors.length) {
    throw new Error(`Calibration fixture integrity failed:\n- ${fixtureErrors.join('\n- ')}`);
  }

  const selected = selectFixtures();
  if (!selected.length) {
    throw new Error(`No calibration fixture matched --fixture=${arg('fixture') || '(none)'}.`);
  }

  const seed = arg('seed') || 'proofready-v2';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = resolve(arg('out') || `/tmp/proofready-provider-comparison-${stamp}`);
  const outputs: any[] = [];
  const answerKey: any[] = [];

  console.log(
    `Running ${selected.length} fixture${selected.length === 1 ? '' : 's'} ` +
    `through both providers with fallback disabled.`,
  );

  for (const fixture of selected) {
    console.log(`\n${fixture.label}`);
    const anthropic = await generateFixtureFeedback(fixture, {
      provider: 'anthropic',
      requireExactProvider: true,
    });
    const openai = await generateFixtureFeedback(fixture, {
      provider: 'openai',
      requireExactProvider: true,
    });
    const anthropicEvaluation = evaluateV2Feedback(fixture, anthropic.output);
    const openaiEvaluation = evaluateV2Feedback(fixture, openai.output);
    const anthropicIsA = hashParity(`${seed}:${fixture.id}`);

    const A = anthropicIsA
      ? { run: anthropic, evaluation: anthropicEvaluation }
      : { run: openai, evaluation: openaiEvaluation };
    const B = anthropicIsA
      ? { run: openai, evaluation: openaiEvaluation }
      : { run: anthropic, evaluation: anthropicEvaluation };

    outputs.push({
      fixture_id: fixture.id,
      fixture: fixture.label,
      expected_profile: fixture.level,
      course: fixture.course,
      year_level: fixture.yearLevel,
      task_type: fixture.taskType,
      shared_instructions: fixture.sharedInstructions || null,
      attachment_content_available: !fixture.unavailableAttachmentCount,
      question: fixture.question,
      student_answer: fixture.answer,
      prior_drafts: fixture.priorDrafts || [],
      expectations: serialisedExpectations(fixture),
      A: {
        feedback: pickV2Feedback(A.run.output),
        automated_evaluation: A.evaluation,
        human_review_1_to_5: emptyHumanReviewScores(),
      },
      B: {
        feedback: pickV2Feedback(B.run.output),
        automated_evaluation: B.evaluation,
        human_review_1_to_5: emptyHumanReviewScores(),
      },
      preferred: null,
      decisive_reason: '',
      reviewer_notes: '',
    });

    answerKey.push({
      fixture_id: fixture.id,
      A: anthropicIsA ? 'anthropic' : 'openai',
      B: anthropicIsA ? 'openai' : 'anthropic',
      anthropic: {
        provider: anthropic.actualProvider,
        model: anthropic.actualModel,
        fallback_from: anthropic.fallbackFrom,
        latency_ms: anthropic.latencyMs,
        quality_attempts: anthropic.output.generation?.quality_attempts ?? null,
        automated_score: anthropicEvaluation.score,
      },
      openai: {
        provider: openai.actualProvider,
        model: openai.actualModel,
        fallback_from: openai.fallbackFrom,
        latency_ms: openai.latencyMs,
        quality_attempts: openai.output.generation?.quality_attempts ?? null,
        automated_score: openaiEvaluation.score,
      },
    });

    console.log(
      `  Anthropic · ${anthropic.actualModel} · ${anthropicEvaluation.score}/100 · ${anthropic.latencyMs}ms`,
    );
    console.log(
      `  OpenAI    · ${openai.actualModel} · ${openaiEvaluation.score}/100 · ${openai.latencyMs}ms`,
    );
  }

  mkdirSync(outDir, { recursive: true });
  const outputsPath = resolve(outDir, 'outputs.json');
  const keyPath = resolve(outDir, 'answer-key.json');
  writeFileSync(outputsPath, JSON.stringify({
    feedback_contract: 'V2 one diagnostic plan',
    seed,
    score_note:
      'Automated scores cover schema, evidence anchors, priorities, lexical probes and guardrails. ' +
      'They do not replace teacher judgement of correctness or usefulness.',
    cases: outputs,
  }, null, 2));
  writeFileSync(keyPath, JSON.stringify({
    feedback_contract: 'V2 one diagnostic plan',
    seed,
    cases: answerKey,
  }, null, 2));

  console.log(`\nBlind V2 outputs: ${outputsPath}`);
  console.log(`Answer key:       ${keyPath}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
