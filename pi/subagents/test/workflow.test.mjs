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
const outcome = 'Change the fixture and prove that its test passes.';

async function exercise(t, responses, { confirmation = true, hasUI = true, missingRole } = {}) {
  const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir.pathname;
  t.after(() => { if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = oldAgentDir; });
  const configs = loadCustomAgents('/nonexistent-test-project', true);
  for (const role of roles) assert.ok(configs.has(role), role);
  if (missingRole) configs.delete(missingRole);
  registerAgents(configs);
  const calls = [];
  const host = createWorkflowHost({
    pi: {}, ctx: { cwd: '/nonexistent-test-project', hasUI, modelRegistry: { getAvailable: () => [], getAll: () => [], find: () => undefined }, ui: { notify() {}, async confirm(_title, spec) {
      assert.equal(spec, outcome);
      calls.push('confirm');
      return confirmation;
    } } },
    manager: { async spawnAndWait(_pi, _ctx, role, prompt) {
      assert.equal(prompt, outcome);
      const response = responses[calls.length - 1];
      calls.push(role);
      return { record: {
        status: response === null ? 'error' : 'completed', toolUses: 0,
        result: typeof response === 'string' ? response : JSON.stringify(response),
      } };
    } },
  });
  const result = await runWorkflow({ script, args: { outcome }, host });
  assert.equal(result.status, 'completed', result.error);
  return { result, calls };
}

test('the saved workflow confirms the exact outcome before spawning distinct roles', async t => {
  const { result, calls } = await exercise(t, ['implemented', { passed: true, findings: '' }, { passed: true, evidence: 'fixture check' }]);
  assert.equal(result.value.disposition, 'verified', result.failures.join('\n'));
  assert.deepEqual(calls, ['confirm', ...roles]);
});

for (const [label, responses, options, disposition, calls] of [
  ['approval declined', [], { confirmation: false }, 'incomplete', ['confirm']],
  ['headless without approval', [], { hasUI: false }, 'incomplete', []],
  ['required role unavailable', [], { missingRole: roles[0] }, 'incomplete', []],
  ['implementer fails', [null], {}, 'incomplete', ['confirm', roles[0]]],
  ['reviewer rejects', ['implemented', { passed: false, findings: 'defect' }], {}, 'needs-review', ['confirm', ...roles.slice(0, 2)]],
  ['verifier fails', ['implemented', { passed: true, findings: '' }, null], {}, 'unverified', ['confirm', ...roles]],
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
