import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
import { createPiJiti } from '../../../../test-helpers.mjs';
const jiti = await createPiJiti(import.meta.url);
const { createWorkflowExtension } = await jiti.import(new URL('../index.ts', import.meta.url).pathname);
const spec = { title: 'Fix', markdown: '# Fix\n\nSuccess, edge cases, non-goals and testing.', criteria: [{ id: 'AC-1', outcome: 'Works', verification: 'Run test' }], models: { planner: 'p/large', worker: 'p/small', verifier: 'q/reviewer', escalation: 'p/large' } };
async function harness(t, choice = 'Agree and start', dependencies = {}) {
 const cwd = await mkdtemp(path.join(os.tmpdir(), 'workflow-extension-'));
 t.after(() => rm(cwd, { recursive: true, force: true }));
 const handlers = new Map(), tools = new Map(), commands = new Map(), entries = [], emitted = [];
 const pi = {
  on: (name, fn) => handlers.set(name, fn), events: { emit: (...args) => emitted.push(args) },
  registerTool: tool => tools.set(tool.name, tool), registerCommand: (name, command) => commands.set(name, command),
  appendEntry: (customType, data) => entries.push({ type: 'custom', customType, data }), sendMessage() {},
  getActiveTools: () => [...tools.keys(), 'read', 'bash', 'edit', 'write'],
 };
 const ctx = { cwd, hasUI: true, mode: 'rpc', modelRegistry: { getAvailable: () => Object.values(spec.models).map(value => { const [provider, id] = value.split('/'); return { provider, id }; }) },
  sessionManager: { getBranch: () => entries, getSessionId: () => 'session' },
  ui: { select: async () => choice, setStatus() {}, notify() {} }, getSystemPrompt: () => 'Project rules',
 };
 createWorkflowExtension(dependencies)(pi);
 const show = () => tools.get('show_spec').execute('show', spec, new AbortController().signal, undefined, ctx);
 return { cwd, handlers, tools, commands, entries, ctx, show, emitted };
}
test('no modes, flags, plan commands or model switching; explicit agreement records exact spec', async t => {
 const h = await harness(t);
 assert.deepEqual([...h.tools.keys()], ['show_spec', 'run_workflow']);
 assert.deepEqual([...h.commands.keys()], ['spec', 'workflow']);
 const response = await h.show(); assert.match(response.content[0].text, /Spec agreed/);
 const id = h.entries.at(-1).data.id;
 const saved = JSON.parse(await readFile(path.join(h.cwd, '.pi/workflows', id, 'run.json'), 'utf8'));
 assert.equal(saved.status, 'agreed'); assert.equal(saved.specHash, h.entries.at(-1).data.specHash);
 assert.equal(h.handlers.get('tool_call')({ toolName: 'write', input: {} }).block, true);
});
test('cancel and noninteractive execution cannot approve a specification', async t => {
 const h = await harness(t, undefined);
 h.ctx.ui.select = async () => undefined;
 await h.show();
 await assert.rejects(() => h.tools.get('run_workflow').execute('run', {}, new AbortController().signal, undefined, h.ctx), /agreement/);
 h.ctx.hasUI = false;
 assert.match((await h.show()).content[0].text, /Explicit interactive or RPC agreement/);
});
test('model failures are grouped and never silently substituted', async t => {
 const h = await harness(t); h.ctx.modelRegistry.getAvailable = () => [];
 await assert.rejects(h.show, /planner=.*worker=.*verifier=.*escalation=/);
 assert.equal(h.entries.length, 0);
});
test('disk spec edits during approval are rejected', async t => {
 const h = await harness(t);
 h.ctx.ui.select = async () => {
  const id = h.entries.at(-1).data.id;
  await writeFile(path.join(h.cwd, '.pi/workflows', id, 'spec.md'), 'changed');
  return 'Agree and start';
 };
 await assert.rejects(h.show, /changed during agreement/);
});
test('restoration follows current branch references and refuses a foreign owner', async t => {
 const h = await harness(t); await h.show();
 h.ctx.sessionManager.getSessionId = () => 'fork';
 await h.handlers.get('session_start')({}, h.ctx);
 assert.equal(h.emitted.at(-1)[1].status, 'blocked');
 await assert.rejects(() => h.tools.get('run_workflow').execute('run', {}, new AbortController().signal, undefined, h.ctx), /agreement|owning/);
 h.ctx.sessionManager.getBranch = () => [];
 await h.handlers.get('session_tree')({}, h.ctx);
 assert.equal(h.emitted.at(-1)[1].status, undefined);
});
test('extension executes the full artifact/routed-tool/commit path without host repository mutations', async t => {
 let cwd; let child = 0; const nested = [];
 const h = await harness(t, 'Agree and start', { spawn: async request => {
  child++;
  if (request.childPolicy.role === 'worker') await writeFile(path.join(cwd, 'a'), 'implemented\n');
  request.onEvent({ type: 'tool_execution_end', toolCallId: 'observed', toolName: 'read', args: { path: 'a' }, isError: false, result: { content: [{ type: 'text', text: 'implemented' }] } });
  const report = request.childPolicy.role === 'planner' ? { summary: 'Implement', tasks: [{ id: 'A', title: 'Implement', instructions: 'Change a', files: ['a'], dependsOn: [], resources: [], criteria: ['AC-1'] }] }
   : request.childPolicy.role === 'worker' ? { summary: 'Implemented', blockers: [] }
   : { criteria: [{ id: 'AC-1', verdict: 'pass', evidence: ['observed'], explanation: 'Observed desired content' }], minimality: { verdict: 'pass', explanation: 'One required file' }, findings: [] };
  return { output: JSON.stringify(report), details: { model: request.model } };
 } });
 cwd = h.cwd;
 const git = async (...args) => (await exec('git', args, { cwd })).stdout;
 await git('init', '-q'); await git('config', 'user.name', 'Test'); await git('config', 'user.email', 'test@example.com'); await git('config', 'commit.gpgsign', 'false');
 await writeFile(path.join(cwd, 'a'), 'baseline\n'); await git('add', 'a'); await git('commit', '-qm', 'Baseline');
 h.ctx.executeTool = async (toolName, args, options) => {
  nested.push(args.command);
  const gate = h.handlers.get('tool_call')({ toolName, input: args, parentToolCallId: 'run' });
  assert.equal(gate, undefined);
  try {
   const response = await exec('/bin/bash', ['-c', args.command], { cwd, signal: options.signal });
   return { content: [{ type: 'text', text: response.stdout }], isError: false };
  } catch (error) { return { content: [{ type: 'text', text: error.stderr }], isError: true }; }
 };
 await h.show();
 const response = await h.tools.get('run_workflow').execute('run', {}, new AbortController().signal, () => {}, h.ctx);
 assert.equal(JSON.parse(response.content[0].text).status, 'completed');
 assert.equal(child, 3); assert.ok(nested.length >= 8);
 assert.equal((await git('show', 'HEAD:a')).trim(), 'implemented');
 assert.match(await git('log', '-1', '--format=%B'), /Pi-Workflow:/);
});
