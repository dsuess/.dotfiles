import assert from 'node:assert/strict';
import test from 'node:test';
import { piPackageRoot } from '../../../test-helpers.mjs';
const { createJiti } = await import(`${piPackageRoot}/node_modules/jiti/lib/jiti.mjs`);

const file = new URL('./activity.ts', import.meta.url).pathname;
const opts = { moduleCache: false, alias: { '@earendil-works/pi-tui': `${piPackageRoot}/node_modules/@earendil-works/pi-tui/dist/index.js` } };
const first = await createJiti(import.meta.url, opts).import(file);
const second = await createJiti(import.meta.url, opts).import(file);
const theme = { fg: (_color, text) => text };

test('independently loaded extensions share only the same session and bound rows', () => {
  const calls = [];
  const ui = { setWidget(...args) { calls.push(args); } };
  const session = {};
  const a = first.activityFor(session, ui), b = second.activityFor(session, ui);
  assert.equal(a, b);
  assert.notEqual(a, first.activityFor({}, ui));
  a.start('role', 'Planner', 'planning', 'example/model');
  b.start('shell', 'Shell', 'running');
  let lines = calls.at(-1)[1]({}, theme).render(100).join('\n');
  assert.match(lines, /Planner.*example\/model.*planning.*0s/);
  assert.match(lines, /Shell.*running/);
  b.remove('shell');
  lines = calls.at(-1)[1]({}, theme).render(100).join('\n');
  assert.match(lines, /Planner/);
  assert.doesNotMatch(lines, /Shell/);
  a.remove('role');
  assert.equal(calls.at(-1)[1], undefined);
});

test('many active rows are bounded and show an overflow count', () => {
  const calls = [], ui = { setWidget(...args) { calls.push(args); } };
  const a = first.activityFor({}, ui);
  for (let n = 0; n < 20; n++) a.start(String(n), 'Shell', 'running');
  const rows = calls.at(-1)[1]({}, theme).render(50);
  assert.equal(rows.length, 11);
  assert.match(rows.at(-2), /\+12 more tasks/);
  for (let n = 0; n < 20; n++) a.remove(String(n));
});
