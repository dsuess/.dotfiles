import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createPiJiti } from '../../test-helpers.mjs';

const jiti = await createPiJiti(import.meta.url);
const upstream = '../../agent/extensions/pi-subagents/node_modules/@tintinweb/pi-subagents/src/';
const { runWorkflow } = await jiti.import(`${upstream}workflow/runtime.ts`);
const { createWorkflowHost } = await jiti.import(`${upstream}workflow/host.ts`);
const { loadCustomAgents } = await jiti.import(`${upstream}custom-agents.ts`);
const { registerAgents } = await jiti.import(`${upstream}agent-types.ts`);

const agentDir = new URL('../../agent/', import.meta.url);
const script = await readFile(new URL('workflows/approved-outcome.js', agentDir), 'utf8');
const roles = ['outcome-implementer', 'outcome-reviewer', 'outcome-verifier'];
const repairer = 'outcome-repairer';
const outcome = 'Change the fixture and prove that its test passes.\nProof: test -f fixture';
const baseline = 'a'.repeat(40);
const trace = [{ file: 'fixture', change: 'create fixture', serves: 'Scenario 1' }];
const pass = { passed: true, findings: '', questions: [], diffstat: ' fixture | 1 +', trace };
const met = (extra = {}) => ({ passed: true, findings: '', questions: [], scenarios: [{ scenario: 's', command: 'test -f fixture', observed: 'ok', met: true, ...extra }] });

// responses: per role, a queue consumed in order.
async function exercise(t, responses, { hasUI = true, missingRole, args = { outcome, baseline }, expectFailure = false } = {}) {
  const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir.pathname;
  t.after(() => { if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = oldAgentDir; });
  const configs = loadCustomAgents('/nonexistent-test-project', true);
  for (const role of [...roles, repairer]) assert.ok(configs.has(role), role);
  if (missingRole) configs.delete(missingRole);
  registerAgents(configs);
  const calls = [], prompts = [];
  const queues = Object.fromEntries(Object.entries(responses).map(([k, v]) => [k, [...v]]));
  const encode = r => ({ status: r === null ? 'error' : 'completed', toolUses: 0, result: typeof r === 'string' ? r : JSON.stringify(r), structuredJson: typeof r === 'object' && r !== null ? JSON.stringify(r) : undefined });
  const records = new Map();
  const host = createWorkflowHost({
    pi: {}, ctx: { cwd: '/nonexistent-test-project', hasUI, modelRegistry: { getAvailable: () => [], getAll: () => [], find: () => undefined }, ui: { notify() {}, async confirm() {
      throw new Error('The workflow must not ask for a second confirmation');
    } } },
    manager: {
      async spawnAndWait(_pi, _ctx, role, prompt, _options, onSpawned) {
        calls.push(role); prompts.push(prompt);
        const id = `rec-${records.size}`; records.set(id, role);
        const record = { id, ...encode(queues[role].shift()) };
        records.set(id, { role, record });
        onSpawned(id);
        return { record };
      },
      getRecord: id => records.get(id)?.record,
    },
  });
  const result = await runWorkflow({ script, args, host });
  if (expectFailure) return { result, calls, prompts };
  assert.equal(result.status, 'completed', result.error);
  return { result, calls, prompts };
}

const [I, R, V] = roles;

test('the saved workflow passes the exact outcome to the implementer without another prompt', async t => {
  const { result, calls, prompts } = await exercise(t, { [I]: ['implemented'], [R]: [pass], [V]: [met()] });
  assert.equal(result.value.disposition, 'verified', result.failures.join('\n'));
  assert.deepEqual(calls, [I, R, V]);
  assert.equal(prompts[0], outcome);
  assert.ok(prompts[1].startsWith(outcome));
  assert.ok(prompts[1].includes(`git diff --cached --stat ${baseline} && git diff --cached ${baseline}`), prompts[1]);
  assert.match(prompts[1], /GIT_INDEX_FILE=.*git add -A/);
  assert.deepEqual([result.value.trace, result.value.diffstat], [trace, pass.diffstat]);
});

test('the workflow refuses to start without an acceptance baseline', async t => {
  for (const args of [{ outcome }, { outcome, baseline: 'HEAD' }]) {
    const { result, calls } = await exercise(t, {}, { args, expectFailure: true });
    assert.notEqual(result.status, 'completed');
    assert.match(result.error, /baseline/);
    assert.deepEqual(calls, []);
  }
});

test('an untraced change fails a passing review and goes to the repairer for removal, without notes', async t => {
  const stray = { ...pass, notes: 'should also handle legacy input', trace: [...trace, { file: 'util.js', change: 'add retry helper', serves: ' ' }] };
  const { result, calls, prompts } = await exercise(t, { [I]: ['implemented'], [repairer]: ['removed helper'], [R]: [stray, pass], [V]: [met()] });
  assert.equal(result.value.disposition, 'verified');
  assert.deepEqual(calls, [I, R, repairer, R, V]);
  assert.match(prompts[2], /scope: util\.js: add retry helper serves no approved .* Remove it\./);
  assert.doesNotMatch(prompts[2], /legacy input/);
});

test('a non-empty diff without a scope trace is not verified', async t => {
  const { result, calls } = await exercise(t, { [I]: ['implemented'], [R]: [{ ...pass, trace: [] }] });
  assert.deepEqual(calls, [I, R]);
  assert.equal(result.value.disposition, 'unverified');
  assert.match(result.value.reason, /scope trace/);
});

test('reviewer and verifier findings go back to the fresh repairer until verified', async t => {
  const { result, calls, prompts } = await exercise(t, {
    [I]: ['implemented'], [repairer]: ['fixed review', 'fixed proof'],
    [R]: [{ ...pass, passed: false, findings: 'scope creep' }, pass, pass],
    [V]: [{ ...met(), passed: false, findings: 'proof fails' }, met({ correctedFrom: 'test -f fixtur' })],
  });
  assert.equal(result.value.disposition, 'verified');
  assert.equal(result.value.rounds, 3);
  assert.deepEqual(calls, [I, R, repairer, R, V, repairer, R, V]);
  assert.match(prompts[2], /scope creep/);
  assert.match(prompts[2], /implemented/);
  assert.deepEqual(result.value.corrections, [{ original: 'test -f fixtur', corrected: 'test -f fixture' }]);
});

for (const [label, reviewer, verifier, expectedCalls] of [
  ['review', { ...pass, passed: false }, undefined, [I, R]],
  ['verification', pass, { ...met({ met: false, observed: 'same unrelated failure before the change' }), passed: false, findings: '  ', notes: 'An unrelated failure blocks this proof.' }, [I, R, V]],
]) {
  test(`failed ${label} without actionable findings does not invoke repair`, async t => {
    const { result, calls } = await exercise(t, { [I]: ['implemented'], [R]: [reviewer], [V]: [verifier] });
    assert.deepEqual(calls, expectedCalls);
    assert.equal(result.value.disposition, 'unverified');
    assert.match(result.value.reason, /no actionable findings/i);
    if (verifier) assert.deepEqual(result.value.verification, verifier);
  });
}

test('a repeated finding stops the loop as stalled', async t => {
  const bad = { ...pass, passed: false, findings: 'Same  defect' };
  const { result } = await exercise(t, { [I]: ['x'], [repairer]: ['y'], [R]: [bad, { ...bad, findings: 'same defect' }] });
  assert.equal(result.value.disposition, 'stalled');
});

test('the round ceiling stops a loop whose findings keep changing', async t => {
  const rounds = Array.from({ length: 10 }, (_, i) => ({ ...pass, passed: false, findings: `defect ${i}` }));
  const { result } = await exercise(t, { [I]: ['x'], [repairer]: Array(9).fill('y'), [R]: rounds });
  assert.equal(result.value.disposition, 'stalled');
  assert.match(result.value.reason, /10 rounds/);
});

test('questions from any role end the run as needs-decision', async t => {
  let run = await exercise(t, { [I]: ['done\nNEEDS-DECISION: keep the old flag?'] });
  assert.deepEqual([run.result.value.disposition, run.result.value.questions], ['needs-decision', ['keep the old flag?']]);
  run = await exercise(t, { [I]: ['x'], [R]: [pass], [V]: [{ ...met(), questions: ['which one?'] }] });
  assert.deepEqual([run.result.value.disposition, run.result.value.questions], ['needs-decision', ['which one?']]);
});

test('a verifier pass without a met entry per Proof is not verified', async t => {
  const { result } = await exercise(t, { [I]: ['x'], [R]: [pass], [V]: [{ passed: true, findings: '', questions: [], scenarios: [] }] });
  assert.equal(result.value.disposition, 'unverified');
});

for (const [label, responses, options, disposition, calls] of [
  ['headless workflow', { [I]: ['x'], [R]: [pass], [V]: [met()] }, { hasUI: false }, 'verified', [I, R, V]],
  ['required role unavailable', {}, { missingRole: roles[0] }, 'incomplete', []],
  ['implementer fails', { [I]: [null] }, {}, 'incomplete', [I]],
  ['verifier fails', { [I]: ['x'], [R]: [pass], [V]: [null] }, {}, 'unverified', [I, R, V]],
]) {
  test(label, async t => {
    const run = await exercise(t, responses, options);
    assert.equal(run.result.value.disposition, disposition);
    assert.deepEqual(run.calls, calls);
  });
}

test('the launcher environment overrides role models, defaulting to the agent files', t => {
  const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir.pathname;
  t.after(() => {
    if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
    delete process.env.PI_SUBAGENT_MODEL_OUTCOME_REVIEWER;
    delete process.env.PI_SUBAGENT_MODEL_OUTCOME_VERIFIER;
  });
  const defaults = loadCustomAgents('/nonexistent-test-project', true);
  process.env.PI_SUBAGENT_MODEL_OUTCOME_REVIEWER = 'anthropic/claude-sonnet-5-5';
  process.env.PI_SUBAGENT_MODEL_OUTCOME_VERIFIER = '';
  const configs = loadCustomAgents('/nonexistent-test-project', true);
  assert.equal(configs.get('outcome-reviewer').model, 'anthropic/claude-sonnet-5-5');
  assert.equal(configs.get('outcome-verifier').model, defaults.get('outcome-verifier').model);
  assert.equal(configs.get('outcome-implementer').model, defaults.get('outcome-implementer').model);
  assert.ok(defaults.get('outcome-reviewer').model);
});

test('the reviewer can run the diff command but cannot edit', t => {
  const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir.pathname;
  t.after(() => { if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = oldAgentDir; });
  const tools = loadCustomAgents('/nonexistent-test-project', true).get('outcome-reviewer').builtinToolNames;
  assert.ok(tools.includes('bash'), String(tools));
  assert.ok(!tools.includes('edit') && !tools.includes('write'), String(tools));
});
