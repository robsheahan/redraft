/**
 * Live cross-course calibration for the current V2 feedback pipeline.
 *
 * This calls the same generateQuestionFeedback route used by take-home tasks,
 * including the production schema, deterministic quality gate and linked inline
 * pass for extended responses.
 *
 * Examples:
 *   npm run calibrate-feedback -- --limit=2
 *   npm run calibrate-feedback -- --fixture=biology
 *   npm run calibrate-feedback -- --smoke --provider=openai
 *   npm run calibrate-feedback -- --list
 */

import { FIXTURES } from './calibration-fixtures.js';
import {
  assertProviderCredentials,
  configuredPrimaryProvider,
  evaluateV2Feedback,
  fixtureIntegrityErrors,
  generateFixtureFeedback,
  loadEvaluationEnv,
  printEvaluation,
  printV2Feedback,
  type EvaluationProvider,
} from './feedback-eval-utils.js';

loadEvaluationEnv();

function arg(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.slice(2).find((value) => value.startsWith(prefix))?.slice(prefix.length);
}

function flag(name: string): boolean {
  return process.argv.slice(2).includes(`--${name}`);
}

function parseProvider(value?: string): EvaluationProvider {
  const provider = value || configuredPrimaryProvider();
  if (provider !== 'anthropic' && provider !== 'openai') {
    throw new Error(`--provider must be "anthropic" or "openai"; received "${provider}".`);
  }
  return provider;
}

function selectedFixtures() {
  const query = arg('fixture')?.toLowerCase();
  let selected = query
    ? FIXTURES.filter((fixture) =>
        fixture.id.toLowerCase().includes(query)
        || fixture.label.toLowerCase().includes(query),
      )
    : [...FIXTURES];

  // One short, one extended/source-limited and one adversarial case. This gives
  // broad signal while keeping a routine live check to three accepted plans.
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

async function main() {
  if (flag('list')) {
    for (const fixture of FIXTURES) {
      console.log(`${fixture.id.padEnd(36)} ${fixture.label}`);
    }
    return;
  }

  const provider = parseProvider(arg('provider'));
  assertProviderCredentials(provider);
  const fixtureErrors = fixtureIntegrityErrors(FIXTURES);
  if (fixtureErrors.length) {
    throw new Error(`Calibration fixture integrity failed:\n- ${fixtureErrors.join('\n- ')}`);
  }
  const selected = selectedFixtures();
  if (!selected.length) {
    throw new Error(`No calibration fixture matched --fixture=${arg('fixture') || '(none)'}.`);
  }

  console.log(
    `Running ${selected.length}/${FIXTURES.length} V2 fixture${selected.length === 1 ? '' : 's'} ` +
    `through requested provider ${provider}.`,
  );
  console.log('Observation probes are review signals; they are not semantic ground truth.');

  const scores: number[] = [];
  let guardrailFailures = 0;
  let observationMisses = 0;

  for (const fixture of selected) {
    console.log('\n' + '═'.repeat(88));
    console.log(`${fixture.label} · ${fixture.question.marks} marks · ${fixture.taskType}`);
    console.log(`Fixture: ${fixture.id} · expected profile: ${fixture.level}`);
    console.log(`Reviewer target: ${fixture.expectations.reviewerNote}`);

    const generated = await generateFixtureFeedback(fixture, { provider });
    const evaluation = evaluateV2Feedback(fixture, generated.output);
    scores.push(evaluation.score);
    guardrailFailures += evaluation.safetyIssues.length;
    guardrailFailures += evaluation.forbidden.filter((item) => item.hit).length;
    observationMisses += evaluation.observations.filter((item) => !item.hit).length;
    if (evaluation.primaryActionObservation && !evaluation.primaryActionObservation.hit) {
      observationMisses += 1;
    }

    console.log(
      `Provider: requested=${generated.requestedProvider} ` +
      `actual=${generated.actualProvider} model=${generated.actualModel} ` +
      `fallback_from=${generated.fallbackFrom || 'none'} ` +
      `latency=${generated.latencyMs}ms ` +
      `quality_attempts=${generated.output.generation?.quality_attempts ?? 'unknown'}`,
    );
    console.log('─'.repeat(88));
    printV2Feedback(generated.output);
    printEvaluation(evaluation);
  }

  const meanScore = scores.length
    ? Math.round(scores.reduce((total, score) => total + score, 0) / scores.length)
    : 0;
  console.log('\n' + '═'.repeat(88));
  console.log(`CALIBRATION SUMMARY · ${selected.length} fixtures · mean automated V2 score ${meanScore}/100`);
  console.log(`Guardrail hits: ${guardrailFailures} · expected-observation probe misses: ${observationMisses}`);
  console.log('Teacher review is still required for diagnostic correctness and usefulness.');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
