/**
 * Run one named fixture through the real V2 feedback route and inspect the
 * resulting diagnostic plan.
 *
 * Defaults to the Stage 6 Biology case because it exercises an extended
 * response, explicit criteria and linked inline notes.
 *
 * Examples:
 *   npm run test-feedback
 *   npm run test-feedback -- --fixture=revision
 *   npm run test-feedback -- --fixture=adversarial --provider=openai
 *   npm run test-feedback -- --list
 */

import { FIXTURES, findFixture } from './calibration-fixtures.js';
import {
  assertProviderCredentials,
  configuredPrimaryProvider,
  evaluateV2Feedback,
  fixtureIntegrityErrors,
  generateFixtureFeedback,
  loadEvaluationEnv,
  pickV2Feedback,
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

function providerFromArg(value?: string): EvaluationProvider {
  const provider = value || configuredPrimaryProvider();
  if (provider !== 'anthropic' && provider !== 'openai') {
    throw new Error(`--provider must be "anthropic" or "openai"; received "${provider}".`);
  }
  return provider;
}

async function main() {
  if (flag('list')) {
    for (const fixture of FIXTURES) console.log(`${fixture.id.padEnd(36)} ${fixture.label}`);
    return;
  }

  const fixtureQuery = arg('fixture') || 'hsc-biology-scientific-report';
  const fixtureErrors = fixtureIntegrityErrors(FIXTURES);
  if (fixtureErrors.length) {
    throw new Error(`Calibration fixture integrity failed:\n- ${fixtureErrors.join('\n- ')}`);
  }
  const fixture = findFixture(fixtureQuery);
  if (!fixture) {
    throw new Error(`No fixture matched "${fixtureQuery}". Use --list to see fixture IDs.`);
  }
  const provider = providerFromArg(arg('provider'));
  assertProviderCredentials(provider);

  console.log('PROOFREADY V2 FEEDBACK EVALUATION');
  console.log('═'.repeat(88));
  console.log(`${fixture.label} · ${fixture.course} · Year ${fixture.yearLevel}`);
  console.log(`${fixture.question.marks} marks · ${fixture.taskType} · requested provider ${provider}`);
  console.log(`\nTASK\n${fixture.question.text}`);
  if (fixture.sharedInstructions) console.log(`\nSHARED CONTEXT\n${fixture.sharedInstructions}`);
  if (fixture.question.criteria_text) console.log(`\nCRITERIA\n${fixture.question.criteria_text}`);
  console.log(`\nSTUDENT DRAFT\n${fixture.answer}`);
  console.log(`\nEXPECTED REVIEW FOCUS\n${fixture.expectations.reviewerNote}`);
  for (const item of fixture.expectations.observations) console.log(`  • ${item.label}`);

  console.log('\nGenerating through the production V2 route…');
  const generated = await generateFixtureFeedback(fixture, { provider });
  const evaluation = evaluateV2Feedback(fixture, generated.output);

  console.log('\n' + '═'.repeat(88));
  console.log(
    `Accepted provider=${generated.actualProvider} model=${generated.actualModel} ` +
    `fallback_from=${generated.fallbackFrom || 'none'} latency=${generated.latencyMs}ms ` +
    `quality_attempts=${generated.output.generation?.quality_attempts ?? 'unknown'}`,
  );
  console.log('─'.repeat(88));
  printV2Feedback(generated.output);
  printEvaluation(evaluation);

  if (flag('json')) {
    console.log('\nV2 JSON');
    console.log(JSON.stringify(pickV2Feedback(generated.output), null, 2));
  }

  console.log(
    '\nInterpretation: deterministic checks catch contract and guardrail regressions; ' +
    'a subject teacher still decides whether the diagnosis and revision sequence are genuinely useful.',
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
