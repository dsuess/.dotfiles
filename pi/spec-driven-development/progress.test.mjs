import assert from 'node:assert/strict';
import test from 'node:test';
import { createPiJiti } from '../test-helpers.mjs';

const jiti = await createPiJiti(import.meta.url);
const { createSpecProgress } = await jiti.import('../agent/extensions/pi-spec-driven-development/progress.ts');

test('a silent role stays visible, while only timestamped phases are saved', t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000 });
  const rows = [], history = [];
  const progress = createSpecProgress({ setWidget(key, lines) { rows.push(lines?.[0]); } }, (label, timestamp) => history.push({ label, timestamp }));
  progress.phase('Preparing checkout baseline');
  assert.match(rows.at(-1), /Preparing checkout baseline.*0s/);
  progress.phase('Worker — implementing');
  t.mock.timers.tick(30_000);
  assert.match(rows.at(-1), /Worker.*30s.*no activity reported/i);
  progress.event({ type: 'tool_execution_start', toolName: 'bash', args: { command: 'private-command' } });
  t.mock.timers.tick(5_000);
  assert.match(rows.at(-1), /running shell/i);
  assert.doesNotMatch(JSON.stringify({ rows, history }), /private-command/);
  progress.event({ type: 'tool_execution_end', toolName: 'bash' });
  t.mock.timers.tick(5_000);
  assert.doesNotMatch(rows.at(-1), /running shell/i);
  progress.phase('Waiting for your refinement', false);
  const pausedRows = rows.length;
  t.mock.timers.tick(60_000);
  assert.equal(rows.length, pausedRows);
  progress.phase('Finished — verified', false);
  progress.close();
  const closedRows = rows.length;
  t.mock.timers.tick(60_000);
  progress.event({ type: 'agent_start' });
  assert.equal(rows.length, closedRows);
  assert.equal(rows.at(-1), undefined);
  assert.deepEqual(history.map(e => e.label), ['Preparing checkout baseline', 'Worker — implementing', 'Waiting for your refinement', 'Finished — verified']);
  assert.ok(history.every(e => Number.isFinite(Date.parse(e.timestamp))));
});
