import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';
import { ControllerClient } from './client.mjs';
import { ManagedExecutions } from './managed-exec.mjs';
import { FrameDecoder, encodeFrame, makeResponse, makeErrorResponse, makeStreamEvent } from './protocol.mjs';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const waitFor = async fn => { for (let i = 0; i < 300; i++) { if (fn()) return; await sleep(10); } throw new Error('fixture timeout'); };

test('client managed stream uses actual request ID and cancels while wrapping', async t => {
  let proceed, wrapping, cancelledId;
  const wrapped = new Promise(resolve => { wrapping = resolve; });
  const pool = new ManagedExecutions({
    wrap: async p => { wrapping(); await new Promise(resolve => { proceed = resolve; }); return { argv: p.argv }; },
    environment: () => process.env,
    emit: (owner, id, name, data) => owner.write(encodeFrame(makeStreamEvent(id, name, data))),
  });
  const server = net.createServer(socket => {
    const decoder = new FrameDecoder(async request => {
      try {
        let result;
        if (request.method === 'exec.managed') result = await pool.execute(socket, request.id, request.params, {});
        else if (request.method === 'cancel') { cancelledId = request.params.requestId; result = { cancelled: await pool.cancel(socket, cancelledId) }; }
        else result = { ok: true };
        socket.write(encodeFrame(makeResponse(request.id, result)));
      } catch (error) { socket.write(encodeFrame(makeErrorResponse(request.id, error))); }
    });
    socket.on('data', chunk => decoder.push(chunk));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await pool.shutdown(); await new Promise(resolve => server.close(resolve)); });
  const token = 'a'.repeat(64), generation = 'b'.repeat(64);
  const connect = net.createConnection;
  net.createConnection = () => connect({ host: '127.0.0.1', port: server.address().port });
  let client;
  try { client = new ControllerClient({ version: 2, token, workspaceKey: generation, workspaceRoot: '/tmp', runtimeRoot: '/tmp', socketPath: '/tmp/fixture', manifestPath: '/tmp/m', capabilityPath: '/tmp/c', sourceDigest: generation, generation: 1, policyGeneration: generation }); }
  finally { net.createConnection = connect; }
  t.after(() => client.destroy());
  await client.ready;
  await client.request('lease.heartbeat', {}); // IDs need not start at one.
  const abort = new AbortController(); let output = '';
  const run = client.execManaged(['/bin/bash', '-c', 'echo must-not-run'], { cwd: '/tmp', signal: abort.signal, onEvent: (_stream, data) => { output += data; } });
  await wrapped; abort.abort();
  await waitFor(() => cancelledId !== undefined);
  assert.equal(cancelledId, 2);
  proceed();
  assert.equal((await run).cancelled, true);
  assert.equal(output, '');
  client.destroy();
});
