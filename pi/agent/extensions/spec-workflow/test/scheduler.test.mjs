import assert from 'node:assert/strict';
import test from 'node:test';
import { validateSpec, validateGraph, readyTasks, validateReview, resolveModels, createRun, recoverRun, runGraph } from '../scheduler.js';

const spec = { title: 'Example', markdown: '# Example\n\nA concrete specification.', criteria: [{ id: 'AC-1', outcome: 'Works', verification: 'Run the test' }] };
const models = { planner: 'p/large', worker: 'p/small', verifier: 'q/reviewer', escalation: 'p/large' };
const task = (id, files, dependsOn = []) => ({ id, title: id, instructions: 'Implement the requirement', files, dependsOn, resources: [], criteria: ['AC-1'] });

test('spec requires unique testable acceptance criteria', () => {
 assert.equal(validateSpec(spec).title, 'Example');
 assert.throws(() => validateSpec({ ...spec, criteria: [] }));
 assert.throws(() => validateSpec({ ...spec, criteria: [spec.criteria[0], spec.criteria[0]] }));
});
test('graph rejects cycles, escaping paths, missing coverage and unknown dependencies', () => {
 for (const tasks of [[task('A', ['a'], ['B']), task('B', ['b'], ['A'])], [task('A', ['../outside'])], [task('A', ['.git/config'])], [task('A', ['a'], ['missing'])], []]) {
  assert.throws(() => validateGraph({ summary: 'Approach', tasks }, spec));
 }
});
test('ready tasks parallelize disjoint ownership and serialize overlap and resources', () => {
 const graph = validateGraph({ summary: 'Approach', tasks: [task('A', ['a']), task('B', ['b']), task('C', ['a']), task('D', ['d'], ['A'])] }, spec);
 assert.deepEqual(readyTasks(graph).map(t => t.id), ['A', 'B']);
 graph.tasks[0].status = 'completed';
 assert.deepEqual(readyTasks(graph).map(t => t.id), ['B', 'C', 'D']);
 graph.tasks[1].resources = ['database']; graph.tasks[2].resources = ['database'];
 assert.deepEqual(readyTasks(graph).map(t => t.id), ['B', 'D']);
});
test('role defaults are explicit and verifier differs from all writers', () => {
 assert.deepEqual(resolveModels(models, { worker: 'p/medium' }), { ...models, worker: 'p/medium' });
 assert.throws(() => resolveModels({}, {}));
 assert.throws(() => resolveModels({ ...models, verifier: models.worker }, {}));
 assert.throws(() => resolveModels({ ...models, verifier: models.escalation }, {}));
});
test('review requires criterion coverage, captured evidence and minimality', () => {
 const evidence = [{ id: 'E1', isError: false }];
 const review = { criteria: [{ id: 'AC-1', verdict: 'pass', evidence: ['E1'], explanation: 'Test passed' }], minimality: { verdict: 'pass', explanation: 'Only required changes' }, findings: [] };
 assert.equal(validateReview(review, spec, evidence).passed, true);
 assert.throws(() => validateReview(review, spec, []));
 assert.equal(validateReview(review, spec, [{ id: 'E1', isError: true }]).passed, false);
 assert.equal(validateReview({ ...review, minimality: { verdict: 'fail', explanation: 'Unneeded abstraction' } }, spec, evidence).passed, false);
 assert.throws(() => validateReview({ ...review, criteria: [] }, spec, evidence));
});
test('recovery never silently retries a mutation or commit', () => {
 const run = createRun(spec, models, { hash: 'base' });
 run.status = 'running'; run.graph = { tasks: [{ ...task('A', ['a']), status: 'running' }] };
 const restored = recoverRun(run);
 assert.equal(restored.status, 'paused');
 assert.equal(restored.graph.tasks[0].status, 'interrupted');
 run.status = 'committing';
 assert.equal(recoverRun(run).status, 'paused');
 assert.match(recoverRun(run).reason, /reconcil/i);
});
test('scheduler starts dependents as soon as their predecessor finishes', async () => {
 const graph = validateGraph({ summary: 'Approach', tasks: [task('A', ['a']), task('B', ['b']), task('C', ['c'], ['A'])] }, spec);
 const events = []; let finishB;
 const b = new Promise(resolve => { finishB = resolve; });
 await runGraph(graph, async t => {
  events.push(`start ${t.id}`);
  if (t.id === 'B') await b;
  if (t.id === 'C') finishB();
  events.push(`end ${t.id}`); return { summary: 'done' };
 }, async () => {}, new AbortController().signal);
 assert.ok(events.indexOf('start C') < events.indexOf('end B'));
 assert.ok(graph.tasks.every(t => t.status === 'completed'));
});
test('failed workers do not prevent independent work, but block dependents', async () => {
 const graph = validateGraph({ summary: 'Approach', tasks: [task('A', ['a']), task('B', ['b']), task('C', ['c'], ['A'])] }, spec);
 await runGraph(graph, async t => { if (t.id === 'A') throw new Error('blocked'); return {}; }, async () => {}, new AbortController().signal);
 assert.deepEqual(graph.tasks.map(t => t.status), ['blocked', 'completed', 'pending']);
});
