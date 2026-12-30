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
const I = 'outcome-implementer', R = 'outcome-reviewer';
const outcome = '## Outcome\nThe fixture exists.\n\n## Checks\n1. Fixture present. `test -f fixture`\n\n## Constraints\nNone.';
const baseline = 'a'.repeat(40);
const plan = { implementer: { model: 'test/impl', family: 'alpha' }, reviewer: { model: 'test/rev', family: 'beta' }, rounds: { ceiling: 6 }, rationale: 'fixture' };
const tree = n => String(n).padStart(40, '0');
const finding = (id, extra = {}) => ({ id, severity: 'major', anchor: 'Check 1', summary: `defect ${id}`, evidence: `evidence ${id}`, ...extra });
// A review of round n's tree. Defaults to a pass with check 1 met.
const rev = (n, { findings = [], met = !findings.length, ...extra } = {}) => ({
  verdict: findings.length ? 'fail' : met ? 'pass' : 'unverified', treeId: tree(n), diffstat: ' fixture | 1 +',
  checks: [{ id: 1, check: 'test -f fixture', observed: met ? 'exit 0; fixture exists at the supported path' : 'exit 1', met }],
  outcome: { covered: true, evidence: met ? 'Check 1 demonstrates the fixture at the supported path; no material outcome behavior is omitted.' : 'The check is adequate, but its behavior cannot currently be demonstrated.' },
  minimality: { minimal: true, evidence: 'The fixture is the only changed file and directly implements the accepted outcome.' },
  findings, conflicts: [], questions: [], ...extra,
});

async function exercise(t, responses, { args = { outcome, plan, baseline }, expectFailure = false } = {}) {
  const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir.pathname;
  t.after(() => { if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = oldAgentDir; });
  registerAgents(loadCustomAgents('/nonexistent-test-project', true));
  const calls = [], prompts = [], models = [];
  const queues = Object.fromEntries(Object.entries(responses).map(([k, v]) => [k, [...v]]));
  const encode = r => ({ status: r === null ? 'error' : 'completed', toolUses: 0, result: typeof r === 'string' ? r : JSON.stringify(r), structuredJson: typeof r === 'object' && r !== null ? JSON.stringify(r) : undefined });
  const records = new Map();
  const registry = { getAvailable: () => [{ provider: 'test', id: 'impl', name: 'impl' }, { provider: 'test', id: 'rev', name: 'rev' }], getAll() { return this.getAvailable(); }, find: (provider, id) => ({ provider, id, name: id }) };
  const host = createWorkflowHost({
    pi: {}, ctx: { cwd: '/nonexistent-test-project', hasUI: true, modelRegistry: registry, ui: { notify() {}, async confirm() { throw new Error('The workflow must not ask for confirmation'); } } },
    manager: {
      async spawnAndWait(_pi, _ctx, role, prompt, options, onSpawned) {
        calls.push(role); prompts.push(prompt); models.push(options.model && `${options.model.provider}/${options.model.id}`);
        const id = `rec-${records.size}`;
        const record = { id, ...encode(queues[role].shift()) };
        records.set(id, { role, record });
        onSpawned(id);
        return { record };
      },
      // A resumed implementer: same role, next queued response.
      async resume(id, prompt) {
        const { role } = records.get(id);
        calls.push(`${role}:resume`); prompts.push(prompt); models.push(undefined);
        const record = { id, ...encode(queues[role].shift()) };
        records.set(id, { role, record });
        return record;
      },
      getRecord: id => records.get(id)?.record,
    },
  });
  const result = await runWorkflow({ script, args, host });
  if (expectFailure) return { result, calls, prompts, models };
  assert.equal(result.status, 'completed', result.error);
  return { result: result.value, calls, prompts, models };
}

const FIX = `${I}:resume`;

test('passes on the first review: implementer and reviewer use the planned models; no fix', async t => {
  const { result, calls, prompts, models } = await exercise(t, { [I]: ['implemented'], [R]: [rev(1)] });
  assert.equal(result.disposition, 'verified', JSON.stringify(result));
  assert.deepEqual(calls, [I, R]);
  assert.deepEqual(models, ['test/impl', 'test/rev']);
  assert.equal(prompts[0], outcome);
  assert.ok(prompts[1].startsWith(outcome));
  assert.match(prompts[1], /GIT_INDEX_FILE=.*git add -A && echo "TREE \$\(git write-tree\)"/);
  assert.ok(prompts[1].includes(`git diff --cached ${baseline}`));
  assert.equal(result.diffstat, ' fixture | 1 +');
  assert.deepEqual(result.models, { implementer: 'test/impl', reviewer: 'test/rev' });
});

test('a material outcome-coverage gap requires spec revision rather than an implementation fix', async t => {
  const { result, calls } = await exercise(t, { [I]: ['x'], [R]: [rev(1, { outcome: { covered: false, evidence: 'The checks prove a fixture exists but not the observable behavior required by the Outcome.' } })] });
  assert.equal(result.disposition, 'needs-decision');
  assert.match(result.reason, /checks do not cover the Outcome/);
  assert.match(result.questions[0], /fixture exists/);
  assert.deepEqual(calls, [I, R]);
});

test('keeps fixing past two rounds while findings shrink, resuming the implementer', async t => {
  const { result, calls, prompts } = await exercise(t, {
    [I]: ['implemented', 'fixed a', 'fixed b', 'fixed c'],
    [R]: [rev(1, { findings: [finding('a'), finding('b'), finding('c')] }), rev(2, { findings: [finding('b'), finding('c')] }), rev(3, { findings: [finding('c')] }), rev(4)],
  });
  assert.equal(result.disposition, 'verified');
  assert.equal(result.rounds, 4);
  assert.deepEqual(calls, [I, R, FIX, R, FIX, R, FIX, R]);
  assert.match(prompts[2], /- a \[major\] \(Check 1\) defect a/);
  // Later reviewers see the open and closed ledger.
  assert.match(prompts[5], /Open findings[\s\S]*- b /);
  assert.match(prompts[5], /Closed findings[\s\S]*- a /);
  // The fixer is told not to undo what closed earlier findings.
  assert.match(prompts[4], /closed by earlier changes[\s\S]*- a /);
});

test('unnecessary changes and an unproven minimality assessment cannot be verified', async t => {
  const extra = finding('scope', { anchor: 'Minimality clamp', summary: 'Unrelated formatting is not needed by the accepted spec', evidence: 'legacy.ts has only whitespace changes' });
  let run = await exercise(t, { [I]: ['x', 'removed unrelated formatting'], [R]: [rev(1, { findings: [extra], minimality: { minimal: false, evidence: 'legacy.ts has unrelated formatting churn.' } }), rev(2)] });
  assert.equal(run.result.disposition, 'verified');
  assert.match(run.prompts[2], /Unrelated formatting.*legacy\.ts/s);
  assert.deepEqual(run.calls, [I, R, FIX, R]);
  run = await exercise(t, { [I]: ['x'], [R]: [rev(1, { minimality: { minimal: false, evidence: 'The large diff could not be inspected completely.' } })] });
  assert.equal(run.result.disposition, 'unverified');
  assert.match(run.result.reason, /Minimality was not established/);
});

test('the same finding ids twice is a stall, even when reworded', async t => {
  const { result, calls } = await exercise(t, {
    [I]: ['x', 'y'],
    [R]: [rev(1, { findings: [finding('a')] }), rev(2, { findings: [finding('a', { summary: 'the same defect, reworded' })] })],
  });
  assert.equal(result.disposition, 'stalled');
  assert.deepEqual(calls, [I, R, FIX, R]);
});

test('patience 2 allows one round without progress', async t => {
  const { result } = await exercise(t, {
    [I]: ['x', 'y', 'z'],
    [R]: [rev(1, { findings: [finding('a')] }), rev(2, { findings: [finding('a')] }), rev(3)],
  }, { args: { outcome, baseline, plan: { ...plan, rounds: { ceiling: 6, patience: 2 } } } });
  assert.equal(result.disposition, 'verified');
});

test('the ceiling stops a run whose findings keep changing, naming the best tree', async t => {
  const { result, calls } = await exercise(t, {
    [I]: ['x', 'y', 'z'],
    [R]: [rev(1, { findings: [finding('a'), finding('a2')] }), rev(2, { findings: [finding('b')] }), rev(3, { findings: [finding('c')] })],
  }, { args: { outcome, baseline, plan: { ...plan, rounds: { ceiling: 3 } } } });
  assert.equal(result.disposition, 'ceiling');
  assert.deepEqual(calls, [I, R, FIX, R, FIX, R]);
  assert.equal(result.bestTree, tree(2));
});

test('a fix that returns the tree to an earlier state is oscillation; an unchanged tree is a stall', async t => {
  let run = await exercise(t, {
    [I]: ['x', 'y', 'z'],
    [R]: [rev(1, { findings: [finding('a')] }), rev(2, { findings: [finding('b')] }), { ...rev(1, { findings: [finding('c')] }) }],
  });
  assert.equal(run.result.disposition, 'oscillating');
  assert.match(run.result.reason, /round 1/);
  run = await exercise(t, { [I]: ['x', 'y'], [R]: [rev(1, { findings: [finding('a')] }), rev(1, { findings: [finding('b')] })] });
  assert.equal(run.result.disposition, 'stalled');
  assert.match(run.result.reason, /did not change/);
});

test('a broken check that passed earlier is sent back once as a regression; a second regression is oscillation', async t => {
  const withChecks = (n, met1, met2, findings = []) => ({ ...rev(n, { findings }), verdict: findings.length ? 'fail' : 'pass',
    checks: [{ id: 1, check: 'a', observed: met1 ? 'ok' : 'broke', met: met1 }, { id: 2, check: 'b', observed: met2 ? 'ok' : 'broke', met: met2 }] });
  const { result, prompts } = await exercise(t, {
    [I]: ['x', 'y', 'z'],
    [R]: [withChecks(1, true, false, [finding('a', { anchor: 'Check 2' })]), withChecks(2, false, true), withChecks(3, true, false)],
  });
  assert.match(prompts[4], /regression-check-1 \[blocker\] \(Check 1\) Check 1 passed in round 1 and fails now/);
  assert.equal(result.disposition, 'oscillating');
  assert.match(result.reason, /previously passing check again/);
});

test('a manual observation can be reused only for an unchanged tree and identified delta', async t => {
  const observed = { tree: tree(1), sourceTree: tree(1), diff: 'fixture only', observed: 'The supported UI flow displayed the new fixture.', basis: 'Inspected the running UI flow.' };
  const manualOutcome = '## Outcome\nThe fixture is visible.\n\n## Checks\n1. Fixture visible. `Manual: open the fixture`\n\n## Constraints\nNone.';
  let run = await exercise(t, { [I]: ['x'], [R]: [rev(1, { checks: [{ id: 1, check: 'Manual: open the fixture', observed: 'The supported UI flow displayed the new fixture.', met: true, manualObservation: observed }] })] }, { args: { outcome: manualOutcome, plan, baseline } });
  assert.equal(run.result.disposition, 'verified');
  run = await exercise(t, { [I]: ['x'], [R]: [rev(1, { checks: [{ id: 1, check: 'Manual: open the fixture', observed: 'The supported UI flow displayed the new fixture.', met: true, manualObservation: { ...observed, tree: tree(2) } }] })] }, { args: { outcome: manualOutcome, plan, baseline } });
  assert.equal(run.result.disposition, 'unverified');
  assert.match(run.result.reason, /evidence.*tree/i);
  run = await exercise(t, { [I]: ['x'], [R]: [rev(1, { checks: [{ id: 1, check: 'test -f fixture', observed: 'exit 0', met: true, manualObservation: observed }] })] });
  assert.equal(run.result.disposition, 'unverified');
  assert.match(run.result.reason, /evidence.*tree/i);

  const failed = finding('ui', { anchor: 'Check 1', summary: 'The fixture is not visible', evidence: 'The UI shows the old fixture' });
  run = await exercise(t, {
    [I]: ['x', 'fixed the fixture'],
    [R]: [
      rev(1, { findings: [failed], checks: [{ id: 1, check: 'Manual: open the fixture', observed: 'The supported UI flow displayed the new fixture.', met: true, manualObservation: observed }] }),
      rev(2, { checks: [{ id: 1, check: 'Manual: open the fixture', observed: 'The supported UI flow displayed the new fixture.', met: true, manualObservation: { ...observed, tree: tree(2), diff: 'fixture rendering unchanged; only a separate documentation file changed', basis: `Reused the direct observation from ${tree(1)} after inspecting the one-file delta` } }] }),
    ],
  }, { args: { outcome: manualOutcome, plan, baseline } });
  assert.equal(run.result.disposition, 'verified');
  assert.match(run.prompts[3], new RegExp(tree(1)));
  assert.match(run.prompts[3], /The supported UI flow displayed the new fixture/);
  run = await exercise(t, { [I]: ['x'], [R]: [rev(1, { checks: [{ id: 1, check: 'Manual: open the fixture', observed: 'An earlier result was copied.', met: true, manualObservation: { ...observed, sourceTree: tree(9) } }] })] }, { args: { outcome: manualOutcome, plan, baseline } });
  assert.equal(run.result.disposition, 'unverified');
});

test('a closed finding may be reopened once; a second reopen is oscillation', async t => {
  const { result } = await exercise(t, {
    [I]: ['x', 'y', 'z', 'w', 'v'],
    [R]: [
      rev(1, { findings: [finding('a'), finding('b')] }), rev(2, { findings: [finding('b')] }),
      rev(3, { findings: [finding('a')] }), rev(4, { findings: [finding('c')] }), rev(5, { findings: [finding('a')] }),
    ],
  }, { args: { outcome, baseline, plan: { ...plan, rounds: { ceiling: 8, patience: 3 } } } });
  assert.equal(result.disposition, 'oscillating');
  assert.match(result.reason, /Finding a was reopened twice/);
});

test('reviewer conflicts and fixer CONFLICT lines end as needs-decision without a fix', async t => {
  let run = await exercise(t, { [I]: ['x'], [R]: [{ ...rev(1, { findings: [finding('b')] }), conflicts: [{ findingIds: ['a', 'b'], explanation: 'b undoes a' }] }] });
  assert.equal(run.result.disposition, 'needs-decision');
  assert.deepEqual(run.result.questions, ['a, b: b undoes a']);
  assert.deepEqual(run.calls, [I, R]);
  run = await exercise(t, { [I]: ['x', 'cannot\nCONFLICT: a, b — fixing b reverts a'], [R]: [rev(1, { findings: [finding('b')] })] });
  assert.equal(run.result.disposition, 'needs-decision');
  assert.deepEqual(run.result.questions, ['a, b — fixing b reverts a']);
});

test('questions from either role end the run as needs-decision', async t => {
  let run = await exercise(t, { [I]: ['done\nNEEDS-DECISION: keep the old flag?'] });
  assert.deepEqual([run.result.disposition, run.result.questions], ['needs-decision', ['keep the old flag?']]);
  run = await exercise(t, { [I]: ['x'], [R]: [{ ...rev(1), questions: ['which one?'] }] });
  assert.deepEqual([run.result.disposition, run.result.questions], ['needs-decision', ['which one?']]);
});

test('unanchored findings and notes never reach the fixer', async t => {
  const { prompts, calls } = await exercise(t, {
    [I]: ['x', 'y'],
    [R]: [rev(1, { findings: [finding('a'), finding('style', { anchor: ' ', summary: 'prefer a helper' })], notes: 'should also handle legacy input' }), rev(2)],
  });
  assert.deepEqual(calls, [I, R, FIX, R]);
  assert.doesNotMatch(prompts[2], /prefer a helper|legacy input/);
});

test('an unverified or incomplete review is never reported as verified', async t => {
  let run = await exercise(t, { [I]: ['x'], [R]: [rev(1, { met: false })] });
  assert.equal(run.result.disposition, 'unverified');
  run = await exercise(t, { [I]: ['x'], [R]: [{ ...rev(1), checks: [] }] });
  assert.equal(run.result.disposition, 'unverified');
  assert.match(run.result.reason, /not every check/);
  run = await exercise(t, { [I]: ['x'], [R]: [null] });
  assert.equal(run.result.disposition, 'incomplete');
  run = await exercise(t, { [I]: [null] });
  assert.equal(run.result.disposition, 'incomplete');
});

test('the workflow refuses an invalid baseline, spec or plan before any agent runs', async t => {
  for (const args of [
    { outcome, plan }, { outcome, plan, baseline: 'HEAD' }, { outcome: ' ', plan, baseline }, { outcome, baseline },
    { outcome, baseline, plan: { ...plan, reviewer: plan.implementer } },
    { outcome, baseline, plan: { ...plan, rounds: { ceiling: 11 } } },
  ]) {
    const { result, calls } = await exercise(t, {}, { args, expectFailure: true });
    assert.notEqual(result.status, 'completed', JSON.stringify(args));
    assert.deepEqual(calls, []);
  }
});

test('role definitions pin no model, the reviewer cannot edit, and launcher overrides still apply', t => {
  const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir.pathname;
  t.after(() => {
    if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
    delete process.env.PI_SUBAGENT_MODEL_OUTCOME_REVIEWER;
  });
  const defaults = loadCustomAgents('/nonexistent-test-project', true);
  assert.deepEqual([...defaults.keys()].filter(k => k.startsWith('outcome-')).sort(), [I, R]);
  assert.equal(defaults.get(I).model, undefined);
  assert.equal(defaults.get(R).model, undefined);
  const tools = defaults.get(R).builtinToolNames;
  assert.ok(tools.includes('bash') && !tools.includes('edit') && !tools.includes('write'), String(tools));
  process.env.PI_SUBAGENT_MODEL_OUTCOME_REVIEWER = 'anthropic/claude-sonnet-5-5';
  assert.equal(loadCustomAgents('/nonexistent-test-project', true).get(R).model, 'anthropic/claude-sonnet-5-5');
});
