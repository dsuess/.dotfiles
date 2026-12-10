import assert from 'node:assert/strict';
import test from 'node:test';
import { ManagedExecutions } from './managed-exec.mjs';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const params = command => ({ argv: ['/bin/bash', '-c', command], cwd: '/tmp', env: {}, timeoutMs: 10000 });
const make = (wrap = async p => ({ argv: p.argv, env: {} })) => {
  let output = '';
  const pool = new ManagedExecutions({ wrap, environment: () => process.env, emit(_owner, _id, _name, data) { output += data.toString(); } });
  return { pool, output: () => output };
};
test('live output, per-job stop and normal descendant cleanup', async () => {
  const { pool, output } = make(); const owner = {};
  const a = pool.execute(owner, 1, params('echo one; sleep 30'), {});
  const b = pool.execute(owner, 2, params('echo two; sleep 0.4; echo done'), {});
  while (!output().includes('one') || !output().includes('two')) await pause(10);
  await pool.cancel(owner, 1);
  assert.equal((await a).cancelled, true);
  assert.equal((await b).exitCode, 0);
  assert.match(output(), /done/);
  await pool.retire(owner);
});
test('cancellation during wrapping waits for startup retirement and never spawns', async () => {
  let proceed, started;
  const ready = new Promise(resolve => { started = resolve; });
  const { pool, output } = make(async p => { started(); await new Promise(resolve => { proceed = resolve; }); return { argv: p.argv, env: {} }; });
  const owner = {};
  const run = pool.execute(owner, 1, params('echo unsafe'), {});
  await ready;
  let settled = false; const cancel = pool.cancel(owner, 1).then(() => { settled = true; });
  await pause(10); assert.equal(settled, false);
  proceed(); await cancel;
  assert.equal((await run).cancelled, true); assert.equal(output(), '');
  await pool.retire(owner);
});
