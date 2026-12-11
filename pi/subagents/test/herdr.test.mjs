import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createPiJiti } from '../../test-helpers.mjs';

const jiti = await createPiJiti(import.meta.url);
const { createHerdrAgentStateExtension } = await jiti.import(new URL('../../agent/extensions/herdr-agent-state.ts', import.meta.url).pathname);

test('agent and workflow holds clear only when the last run settles', async () => {
  const events = new EventEmitter();
  const hooks = new Map();
  const states = [];
  const working = [];
  createHerdrAgentStateExtension(() => {}, state => states.push(state), () => true)({
    events, on: (name, handler) => hooks.set(name, handler),
  });
  events.on('herdr:working', ({ active }) => working.push(active));
  await hooks.get('session_start')({}, { mode: 'tui', isIdle: () => true });
  events.emit('subagents:workflow_started', { id: 'workflow' });
  events.emit('subagents:started', { id: 'agent' });
  events.emit('subagents:started', { id: 'agent' });
  events.emit('subagents:failed', { id: 'unknown' });
  events.emit('subagents:workflow_settled', { id: 'workflow' });
  assert.deepEqual(states, ['idle', 'working']);
  events.emit('subagents:failed', { id: 'agent' });
  assert.deepEqual(states, ['idle', 'working', 'idle']);
  events.emit('subagents:started', { id: 'cancelled' });
  events.emit('subagents:disposed', {});
  assert.deepEqual(states, ['idle', 'working', 'idle', 'working', 'idle']);
  assert.deepEqual(working, [true, false, true, false]);
});
