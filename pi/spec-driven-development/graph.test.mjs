import assert from 'node:assert/strict';
import test from 'node:test';
import { createPiJiti, piPackageRoot } from '../test-helpers.mjs';
const jiti = await createPiJiti(import.meta.url, { 'typebox/value': `${piPackageRoot}/node_modules/typebox/build/value/index.mjs` });
const { runGraph } = await jiti.import(new URL('../agent/extensions/pi-spec-driven-development/graph.ts', import.meta.url).pathname);
async function trial(report, questions = []) {
  let passes = 0, workers = 0;
  const result = await runGraph('test', async (role) => {
    if (role === 'planner') return { output: 'plan', evidence: [] };
    if (role === 'worker') return { output: JSON.stringify({ summary: 'candidate', questions: workers++ === 0 ? questions : [] }), evidence: [] };
    const { evidence = ['observed'], ...fields } = report(++passes);
    return { output: JSON.stringify({ correctness: 'pass', minimality: 'pass', summary: 'checked', findings: [], questions: [], ...fields }), evidence };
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
    return {output:JSON.stringify({summary:'checked', questions:[], findings:[], correctness:'pass',minimality:'pass',replan}), evidence:['checked']};
  });
  assert.deepEqual(order,['planner','worker','planner','worker','verifier']);
  assert.equal(result.disposition,'verified');
});
