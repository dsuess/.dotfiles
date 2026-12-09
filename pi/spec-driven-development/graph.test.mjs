import assert from 'node:assert/strict';
import test from 'node:test';
import { createPiJiti, piPackageRoot } from '../test-helpers.mjs';
const jiti = await createPiJiti(import.meta.url, { 'typebox/value': `${piPackageRoot}/node_modules/typebox/build/value/index.mjs` });
const { runGraph } = await jiti.import(new URL('../agent/extensions/pi-spec-driven-development/graph.ts', import.meta.url).pathname);
const observation = {criterion:'required behavior',command:'test',observed:'matched'};
const proof = {command:'test',output:'matched',failed:false};
async function trial(report, questions = []) {
  let passes = 0, workers = 0;
  const result = await runGraph('test', async (role) => {
    if (role === 'planner') return { output: 'plan', evidence: [] };
    if (role === 'worker') return { output: JSON.stringify({ summary: 'candidate', questions: workers++ === 0 ? questions : [] }), evidence: [] };
    const { evidence = [proof], ...fields } = report(++passes);
    return { output: JSON.stringify({ correctness: 'pass', minimality: 'pass', summary: 'checked', findings: [], observations:[observation], questions: [], ...fields }), evidence };
  });
  return [result.disposition, passes, result.questions];
}
test('green without executed proof is unverified', async () => assert.deepEqual(await trial(() => ({evidence: []})), ['unverified', 1, []]));
test('two repair limit applies across fresh verifiers', async () => assert.deepEqual(await trial(n => ({correctness:'fail', findings:[`defect ${n}`]})), ['unverified', 3, []]));
test('unchanged finding halts earlier', async () => assert.deepEqual(await trial(() => ({minimality:'fail', findings:['excess setting']})), ['unverified', 2, []]));
test('batch crucial assumptions, preserving them across a repair', async () => assert.deepEqual(await trial(n => n === 1 ? {minimality:'fail',findings:['scope'],questions:['B?']} : {}, ['A?']), ['refine', 2, ['A?', 'B?']]));
test('implementation constraint returns to the original planner; repairs reuse the builder', async () => {
  const seen = {}, order = [];
  const result = await runGraph('test', async (role, prompt, session) => {
    order.push(role);
    if (seen[role]) assert.equal(seen[role], session);
    seen[role] = session;
    if (role === 'planner') {
      if (order.length > 1) assert.match(prompt,/dirty index/);
      return {output:'plan',evidence:[]};
    }
    const replan = role === 'worker' && order.length === 2 ? 'dirty index' : undefined;
    return {output:JSON.stringify({summary:'checked', questions:[], observations:[observation],findings:[], correctness:'pass',minimality:'pass',replan}), evidence:[proof]};
  });
  assert.deepEqual(order,['planner','worker','planner','worker','verifier']);
  assert.equal(result.disposition,'verified');
});

test('a repeated replan stops with the current blocker and dispatches no verifier', async () => {
  const order = [];
  await assert.rejects(runGraph('test', async role => {
    order.push(role);
    return { output: role === 'planner' ? 'plan' : JSON.stringify({
      summary: 'blocked before implementation', questions: [],
      replan: order.length === 2 ? 'Check the audit inputs' : 'Supply the audited upstream URL and SHA',
    }), evidence: [] };
  }), /worker: Blocked: repeated replan request: Supply the audited upstream URL and SHA/);
  assert.deepEqual(order, ['planner', 'worker', 'planner', 'worker']);
});

test('accept a single fenced JSON report but never extract a verdict from prose', async () => {
  const report = JSON.stringify({summary:'checked', questions:[], observations:[observation],findings:[], correctness:'pass',minimality:'pass'});
  const run = (wrap) => runGraph('test', async role => ({ output: role === 'planner' ? 'plan' : wrap(report), evidence:[proof] }));
  assert.equal((await run(s => '```json\n' + s + '\n```')).disposition,'verified');
  await assert.rejects(run(s => 'Rejected draft:\n```json\n' + s + '\n```'));
});

test('refine all questions together; retain authors but independently verify the amended spec', async () => {
  const { runAgreedSpec } = await jiti.import(new URL('../agent/extensions/pi-spec-driven-development/graph.ts', import.meta.url).pathname);
  const seen = { planner: [], worker: [], verifier: [] };
  let batches = 0;
  const state = await runAgreedSpec('Initial goal', async (role, prompt, session) => {
    seen[role].push(session);
    const revised = prompt.includes('Keep both defaults');
    return { output: role === 'planner' ? 'plan' : JSON.stringify({summary:'observed',correctness:'pass',minimality:'pass',observations:[observation],findings:[],questions:revised ? [] : [role === 'worker' ? 'Default A?' : 'Default B?']}), evidence:[proof] };
  }, async ({spec,questions}) => {
    assert.equal(spec,'Initial goal'); assert.deepEqual(questions,['Default A?','Default B?']); batches++;
    return 'Keep both defaults';
  });
  assert.equal(batches,1); assert.equal(state.disposition,'verified');
  for (const role of ['planner','worker']) {assert.ok(seen[role][0]);assert.deepEqual(seen[role],[seen[role][0],seen[role][0]]);}
  assert.deepEqual(seen.verifier,[undefined,undefined]);
});

test('do not reprompt on the same answered assumption', async () => {
  const { runAgreedSpec } = await jiti.import(new URL('../agent/extensions/pi-spec-driven-development/graph.ts', import.meta.url).pathname);
  let batches = 0;
  const state = await runAgreedSpec('goal', async role => ({ output:role === 'planner' ? 'plan' : JSON.stringify({summary:'checked',correctness:'pass',minimality:'pass',observations:[observation],findings:[],questions:['Keep default?']}), evidence:[proof] }), async () => { batches++; return 'Keep the default'; });
  assert.equal(batches,1); assert.equal(state.disposition,'unverified');
});

test('a successful unrelated shell call cannot substitute for a missing required observation', async () => {
  assert.deepEqual(await trial(() => ({observations:[{criterion:'required behavior',command:'node never-ran.js',observed:'it worked'}]})), ['unverified',1,[]]);
});
