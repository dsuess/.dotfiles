import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRun } from '../scheduler.js';
import { executeWorkflow } from '../engine.js';
const spec = { title: 'Fix', markdown: '# Fix', criteria: [{ id: 'AC-1', outcome: 'Works', verification: 'Run a test' }] };
const models = { planner: 'p/large', worker: 'p/small', verifier: 'q/reviewer', escalation: 'p/large' };
const graph = { summary: 'Small change', tasks: [{ id: 'A', title: 'Fix', instructions: 'Fix and test', files: ['a'], dependsOn: [], resources: [], criteria: ['AC-1'] }] };
const review = pass => ({ criteria: [{ id: 'AC-1', verdict: pass ? 'pass' : 'fail', evidence: ['E1'], explanation: pass ? 'Observed test' : 'Test fails' }], minimality: { verdict: 'pass', explanation: 'Only required changes' }, findings: pass ? [] : ['Fix the failing scenario'] });
async function setup(t, responses) {
 const directory = await mkdtemp(path.join(os.tmpdir(), 'workflow-engine-'));
 t.after(() => rm(directory, { recursive: true, force: true }));
 let snapshot = { hash: 'baseline', head: 'head', index: 'index', files: { a: { hash: 'old' } }, dirty: [] };
 const run = createRun(spec, models, structuredClone(snapshot));
 const calls = [], saves = []; let commits = 0;
 const options = { directory, cwd: directory, signal: new AbortController().signal, activeTools: ['read', 'bash', 'edit', 'write'], systemPrompt: 'Project rules',
  save: async () => { saves.push(structuredClone(run)); },
  repository: async (action, request) => {
   if (action === 'snapshot') return structuredClone(snapshot);
   if (action === 'ownership') return request;
   if (action === 'commit') { commits++; assert.equal(run.status, 'committing'); return { commit: 'commit', snapshot }; }
   throw new Error(action);
  },
  spawn: async request => {
   const role = request.childPolicy.role; calls.push(request);
   if (role === 'worker') snapshot = { ...snapshot, hash: `candidate-${calls.length}`, files: { a: { hash: 'new' } } };
   request.onEvent({ type: 'tool_execution_end', toolCallId: 'E1', toolName: 'bash', args: { command: 'test' }, isError: false, result: { content: [{ type: 'text', text: 'passed' }] } });
   const response = responses ? await responses(request, calls) : role === 'planner' ? graph : role === 'worker' ? { summary: 'Fixed', blockers: [] } : review(true);
   return { output: JSON.stringify(response), details: { model: request.model } };
  },
 };
 return { directory, run, calls, saves, options, commits: () => commits, drift: () => { snapshot.hash = 'external'; } };
}
test('full flow records observed evidence and commits only after independent verification', async t => {
 const f = await setup(t);
 await executeWorkflow(f.run, f.options);
 assert.equal(f.run.status, 'completed'); assert.equal(f.commits(), 1);
 assert.deepEqual(f.calls.map(c => c.childPolicy.role), ['planner', 'worker', 'verifier']);
 assert.ok(!f.calls[2].prompt.includes('Fixed'));
 assert.ok(!f.calls[2].activeTools.includes('write'));
 for (const [index, name] of ['spec-plan', 'tdd', 'spec-verify'].entries()) {
  const attempt = f.run.attempts[index];
  assert.equal(attempt.guidance.name, name);
  assert.match(attempt.guidance.revision, /^[a-f0-9]{64}$/);
  const guidance = await readFile(path.join(f.directory, `attempt-${attempt.id}-guidance.md`), 'utf8');
  assert.ok(f.calls[index].prompt.includes(guidance));
  assert.match(f.calls[index].systemPrompt, /Coordinator-only.*do not apply/);
 }
 assert.doesNotMatch(f.calls[1].prompt, /Get user approval on the plan|Confirm with user/);
 assert.match(f.calls[2].prompt, /Optional style preferences do not belong in blocking findings/);
 const files = await readdir(f.directory);
 assert.ok(files.includes('attempt-3-evidence.json'));
 assert.match(await readFile(path.join(f.directory, 'attempt-3-evidence.json'), 'utf8'), /passed/);
 assert.ok(f.saves.some(s => s.status === 'committing' && s.reviews.at(-1).passed));
});
test('two ordinary repair rounds then escalation; stops rather than looping forever', async t => {
 const f = await setup(t, request => request.childPolicy.role === 'planner' ? graph : request.childPolicy.role === 'worker' ? { summary: 'Attempt', blockers: [] } : review(false));
 await executeWorkflow(f.run, f.options);
 assert.equal(f.run.status, 'blocked'); assert.equal(f.commits(), 0);
 assert.deepEqual(f.calls.filter(c => c.childPolicy.role === 'worker').map(c => c.model), ['p/small', 'p/small', 'p/small', 'p/large']);
 assert.equal(f.run.reviews.length, 4);
});
test('review without real tool evidence cannot produce a verified commit', async t => {
 const f = await setup(t);
 const spawn = f.options.spawn;
 f.options.spawn = request => spawn({ ...request, onEvent: () => {} });
 await executeWorkflow(f.run, f.options);
 assert.equal(f.run.status, 'blocked'); assert.equal(f.commits(), 0);
 assert.match(f.run.reason, /Unknown captured evidence/);
});
test('reviewer mutation invalidates its verdict', async t => {
 const f = await setup(t);
 const spawn = f.options.spawn;
 f.options.spawn = async request => { const result = await spawn(request); if (request.childPolicy.role === 'verifier') f.drift(); return result; };
 await executeWorkflow(f.run, f.options);
 assert.equal(f.run.status, 'blocked'); assert.equal(f.commits(), 0);
 assert.match(f.run.reason, /Checkout changed/);
});
test('cancellation retains interrupted attempts and never commits', async t => {
 const f = await setup(t); const controller = new AbortController(); f.options.signal = controller.signal;
 const spawn = f.options.spawn;
 f.options.spawn = async request => {
  if (request.childPolicy.role === 'worker') { controller.abort(); request.signal.throwIfAborted(); }
  return spawn(request);
 };
 await assert.rejects(() => executeWorkflow(f.run, f.options), /abort/i);
 assert.equal(f.run.status, 'paused'); assert.equal(f.commits(), 0);
 assert.equal(f.run.graph.tasks[0].status, 'interrupted');
 assert.equal(f.run.attempts.at(-1).status, 'interrupted');
});
test('actual model alias matching a writer blocks independent-verifier claims', async t => {
 const f = await setup(t); const spawn = f.options.spawn;
 f.options.spawn = async request => {
  const result = await spawn(request);
  if (request.childPolicy.role === 'verifier') result.details.model = models.worker;
  return result;
 };
 await executeWorkflow(f.run, f.options);
 assert.equal(f.run.status, 'blocked'); assert.equal(f.commits(), 0);
 assert.match(f.run.reason, /matches a writer/);
});
