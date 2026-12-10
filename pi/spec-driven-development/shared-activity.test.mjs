import assert from 'node:assert/strict';
import test from 'node:test';
import { createPiJiti } from '../test-helpers.mjs';

const jiti = await createPiJiti(import.meta.url);
const { createSpecTasks } = await jiti.import('../agent/extensions/pi-spec-driven-development/tasks.ts');
const theme = { fg: (_color, text) => text };

test('private role phases and silent shells share a bounded, private Tasks surface', t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000 });
  const calls = [], history = [];
  const ctx = { mode: 'tui', sessionManager: {}, ui: { setWidget(...args) { calls.push(args); } } };
  const tasks = createSpecTasks(ctx, (label, timestamp) => history.push({ label, timestamp }));
  const lines = () => calls.at(-1)?.[1]?.({}, theme).render(120).join('\n') ?? '';
  for (const [role, phase] of [['Planner', 'planning'], ['Worker', 'implementing'], ['Verifier', 'checking candidate']]) {
    tasks.phase(`${role} — ${phase}`, true, `provider/${role}`);
    assert.match(lines(), new RegExp(`Spec ${role}.*provider/${role}.*${phase}.*0s`));
    const event = { type: 'tool_execution_start', toolName: 'bash', toolCallId: role, args: { command: 'private-command' }, result: 'private-output' };
    tasks.event(event);
    assert.match(lines(), /Shell.*running/);
    assert.doesNotMatch(lines(), /private-command|private-output/);
    tasks.event({ ...event, type: 'tool_execution_end' });
    assert.doesNotMatch(lines(), /Shell/);
  }
  t.mock.timers.tick(30_000);
  assert.match(lines(), /no activity reported for 30s/);
  tasks.event({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta' } });
  t.mock.timers.tick(5000);
  assert.doesNotMatch(lines(), /no activity reported/);
  tasks.phase('Waiting for your refinement', false);
  t.mock.timers.tick(60_000);
  assert.match(lines(), /Needs your input/);
  assert.doesNotMatch(lines(), /no activity reported/);
  tasks.phase('Finished — verified', false);
  tasks.close();
  assert.equal(calls.at(-1)[1], undefined);
  tasks.event({ type: 'tool_execution_start', toolName: 'bash', toolCallId: 'late' });
  tasks.phase('Worker — implementing', true, 'provider/Worker');
  assert.equal(calls.at(-1)[1], undefined);
  assert.deepEqual(history.map(x => x.label), ['Planner — planning', 'Worker — implementing', 'Verifier — checking candidate', 'Waiting for your refinement', 'Finished — verified']);
  assert.ok(history.every(x => Number.isFinite(Date.parse(x.timestamp))));
  assert.doesNotMatch(JSON.stringify(history), /private-command|private-output/);
});

test('cancellation removes active rows and fences late output; RPC progress is preserved', () => {
  const calls = [], history = [];
  const ctx = { mode: 'tui', sessionManager: {}, ui: { setWidget(...args) { calls.push(args); } } };
  const tasks = createSpecTasks(ctx, (label, timestamp) => history.push({ label, timestamp }));
  tasks.phase('Worker — implementing', true, 'provider/worker');
  tasks.event({ type: 'tool_execution_start', toolName: 'bash', toolCallId: 'one' });
  tasks.close(true); tasks.close(true);
  assert.equal(calls.at(-1)[1], undefined);
  tasks.event({ type: 'tool_execution_start', toolName: 'bash', toolCallId: 'late' });
  assert.equal(calls.at(-1)[1], undefined);
  assert.deepEqual(history.map(x => x.label), ['Worker — implementing', 'Cancelled']);
  const rpc = [], rpcHistory = [];
  const rpcTasks = createSpecTasks({ mode: 'rpc', ui: { setWidget(...args) { rpc.push(args); } } }, (label, timestamp) => rpcHistory.push({ label, timestamp }));
  rpcTasks.phase('Planner — planning');
  assert.match(rpc.at(-1)[1][0], /Planner — planning/);
  rpcTasks.close();
  assert.equal(rpc.at(-1)[1], undefined);
  assert.equal(rpcHistory.length, 1);
});
