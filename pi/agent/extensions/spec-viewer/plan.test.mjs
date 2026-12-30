import assert from 'node:assert/strict';
import test from 'node:test';
import { createPiJiti } from '../../../test-helpers.mjs';

const jiti = await createPiJiti(import.meta.url);
const { catalog, compose, display, launcherPins, planErrors, split } = await jiti.import(new URL('./plan.ts', import.meta.url).pathname);

const registry = { getAvailable: () => [
  { provider: 'litellm', id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', reasoning: true, contextWindow: 200000 },
  { provider: 'litellm', id: 'gpt-6.1-terra', reasoning: true, contextWindow: 400000, cost: { input: 1, output: 8 } },
  { provider: 'litellm', id: 'tiny', contextWindow: 32000 },
] };
const plan = (over = {}) => ({
  implementer: { model: 'litellm/claude-sonnet-5-5', family: 'anthropic' },
  reviewer: { model: 'litellm/gpt-6.1-terra', family: 'openai' },
  rounds: { ceiling: 6 }, rationale: 'ordinary change', ...over,
});

test('a valid plan has no errors; the catalog lists available models with their metadata', () => {
  assert.deepEqual(planErrors(plan(), registry, {}), []);
  const text = catalog(registry);
  assert.match(text, /litellm\/claude-sonnet-5-5 \(Claude Sonnet 5\.5, reasoning, 200k context\)/);
  assert.match(text, /litellm\/gpt-6\.1-terra \(reasoning, 400k context, \$1\/\$8 per Mtok\)/);
});

test('unavailable, identical, small-context and same-family choices are rejected', () => {
  const errors = p => planErrors(p, registry, {}).join('\n');
  assert.match(errors(plan({ reviewer: { model: 'litellm/nope', family: 'x' } })), /reviewer model litellm\/nope is not available/);
  assert.match(errors(plan({ reviewer: { model: 'litellm/claude-sonnet-5-5', family: 'openai' } })), /different models/);
  assert.match(errors(plan({ reviewer: { model: 'litellm/tiny', family: 'meta' } })), /32000-token context/);
  assert.match(errors(plan({ reviewer: { model: 'litellm/gpt-6.1-terra', family: 'Anthropic' } })), /different model family/);
  assert.match(errors(plan({ reviewer: { model: 'litellm/gpt-6.1-terra', family: 'anthropic' }, allowSameFamily: true })), /different model family/,
    'same family needs a recorded user request');
  assert.deepEqual(planErrors(plan({ reviewer: { model: 'litellm/gpt-6.1-terra', family: 'anthropic' }, allowSameFamily: true, userOverrides: ['same family is fine'] }), registry, {}), []);
});

test('round bounds and rationale are enforced', () => {
  for (const rounds of [{ ceiling: 0 }, { ceiling: 11 }, { ceiling: 2.5 }, { ceiling: 3, patience: 0 }])
    assert.match(planErrors(plan({ rounds }), registry, {}).join(), /rounds\./, JSON.stringify(rounds));
  assert.match(planErrors(plan({ rationale: ' ' }), registry, {}).join(), /rationale/);
  assert.deepEqual(planErrors(undefined, registry, {}), ['the run plan is missing']);
});

test('launcher pins outrank the plan', () => {
  const env = { PI_SUBAGENT_MODEL_OUTCOME_REVIEWER: 'litellm/claude-sonnet-5-5', PI_SUBAGENT_MODEL_OUTCOME_IMPLEMENTER: '' };
  assert.deepEqual(launcherPins(env), { reviewer: 'litellm/claude-sonnet-5-5' });
  assert.match(planErrors(plan(), registry, env).join(), /launcher pins the reviewer/);
});

test('compose and split round-trip; the display adds a summary without changing the document', () => {
  const doc = compose('## Outcome\nX', plan({ unrecognized: ['litellm/gpt-6.1-terra'] }));
  assert.deepEqual(split(doc), { spec: '## Outcome\nX', plan: plan({ unrecognized: ['litellm/gpt-6.1-terra'] }) });
  const shown = display(doc);
  assert.match(shown, /\*\*Implementer:\*\* litellm\/claude-sonnet-5-5 \(anthropic\)/);
  assert.match(shown, /ceiling 6, patience 1/);
  assert.match(shown, /metadata only:\*\* litellm\/gpt-6\.1-terra/);
  assert.match(split(doc.replace('"ceiling": 6', '"ceiling": 6,')).error, /not valid JSON/);
  assert.match(split('## Outcome\nX').error, /Run plan/);
});
