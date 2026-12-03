import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPiJiti } from '../../../../test-helpers.mjs';
const jiti = await createPiJiti(import.meta.url);
const { default: install } = await jiti.import(new URL('../child.ts', import.meta.url).pathname);
test('child ownership rejects siblings and Git mutations, allows owned edits/deletion and labels evidence', async t => {
 const cwd = await mkdtemp(path.join(os.tmpdir(), 'workflow-child-'));
 t.after(() => rm(cwd, { recursive: true, force: true }));
 const policy = path.join(cwd, 'policy.json');
 await writeFile(policy, JSON.stringify({ role: 'worker', files: ['owned'], cwd }));
 const old = process.env.PI_WORKFLOW_CHILD_POLICY;
 process.env.PI_WORKFLOW_CHILD_POLICY = policy;
 const handlers = new Map();
 try { install({ on: (name, handler) => handlers.set(name, handler) }); }
 finally { if (old === undefined) delete process.env.PI_WORKFLOW_CHILD_POLICY; else process.env.PI_WORKFLOW_CHILD_POLICY = old; }
 assert.equal((await handlers.get('tool_call')({ toolName: 'write', input: { path: 'owned' } })).block, true);
 await handlers.get('session_start')();
 const check = (toolName, input) => handlers.get('tool_call')({ toolName, input });
 assert.equal(await check('write', { path: 'owned' }), undefined);
 assert.equal((await check('write', { path: 'sibling' })).block, true);
 assert.equal((await check('bash', { command: 'git add .' })).block, true);
 const deletion = `rm -- '${path.join(cwd, 'owned')}'`;
 assert.equal(await check('bash', { command: deletion }), undefined);
 assert.equal((await check('bash', { command: deletion + '; touch elsewhere' })).block, true);
 const evidence = handlers.get('tool_result')({ toolCallId: 'call-1', content: [{ type: 'text', text: 'actual result' }] });
 assert.match(evidence.content[0].text, /call-1/);
 assert.equal(evidence.content[1].text, 'actual result');
});
