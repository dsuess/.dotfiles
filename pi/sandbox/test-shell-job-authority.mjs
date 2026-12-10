import assert from 'node:assert/strict';
import test from 'node:test';
import { createPiJiti } from '../test-helpers.mjs';
const jiti = await createPiJiti(import.meta.url);
const { Jobs } = await jiti.import('../agent/extensions/tasks/jobs.ts');
const { reserveSpec } = await jiti.import('../agent/extensions/tasks/admission.ts');
const { installRoute, removeRoute } = await jiti.import('../agent/extensions/tasks/routing.ts');
const { ConversationMode } = await jiti.import('../agent/extensions/srt-tool-routing/mode-state.ts');
const { runNative } = await import('../agent/extensions/tasks/native.mjs');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const waitFor = async fn => { for (let i = 0; i < 300; i++) { if (fn()) return; await sleep(10); } throw new Error('timed out'); };
function context() { const notices = []; return { cwd: '/tmp', sessionManager: {}, mode: 'tui', ui: { setWidget() {}, notify(message) { notices.push(message); } }, notices }; }

test('missing routing fails closed; explicit host, spec admission and mode gate', async () => {
  const ctx = context(), jobs = new Jobs(ctx, false);
  assert.throws(() => jobs.start('echo should-not-run'), /requires routed/);
  const host = new Jobs(ctx, true);
  const spec = reserveSpec(ctx.sessionManager);
  assert.throws(() => host.start('echo no'), /during a workflow/); spec();
  const id = host.start('sleep 30');
  assert.throws(() => reserveSpec(ctx.sessionManager), /Stop background/);
  await host.stop(id); assert.equal(host.query(id).state, 'stopped');
  const again = reserveSpec(ctx.sessionManager); again();
  const mode = new ConversationMode();
  const route = { run(command, cwd, signal, onData) { return mode.run(() => runNative(command, cwd, signal, onData)); } };
  installRoute(ctx.sessionManager, route);
  const routed = new Jobs(ctx, false), routedId = routed.start('sleep 30');
  assert.throws(() => mode.assertIdle(), /idle conversation/);
  await assert.rejects(mode.switchMode('off', () => true, async () => {}), /idle conversation/);
  await routed.stop(routedId); mode.assertIdle();
  await mode.switchMode('off', () => true, async () => {});
  const offId = routed.start('printf explicit-off');
  await waitFor(() => routed.query(offId).state === 'succeeded');
  assert.equal(routed.query(offId, true).tail, 'explicit-off');
  removeRoute(ctx.sessionManager, route); await routed.close(); await host.close();
});

test('stopping one group is isolated and retirement fences callbacks', async () => {
  const ctx = context(), jobs = new Jobs(ctx, true);
  const first = jobs.start("(trap '' TERM; exec sleep 30) & echo child:$!; wait");
  const second = jobs.start("echo second; sleep 2; echo survived");
  await waitFor(() => /child:\d+/.test(jobs.query(first, true).tail));
  const pid = Number(jobs.query(first, true).tail.match(/child:(\d+)/)[1]);
  await jobs.stop(first);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  assert.equal(jobs.query(second).state, 'running');
  await jobs.close();
  assert.equal(jobs.query(second).state, 'stopped');
  assert.equal(ctx.notices.filter(text => text.includes(`#${first}:`)).length, 1);
});
