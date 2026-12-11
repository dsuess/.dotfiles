import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createPiJiti } from '../../test-helpers.mjs';
import { acquireControllerLease, beginControllerStartup, stopStartedController } from '../../sandbox/client.mjs';

const jiti = await createPiJiti(import.meta.url);
const upstream = '../../agent/extensions/pi-subagents/node_modules/@tintinweb/pi-subagents/src/';
const { runAgent } = await jiti.import(`${upstream}agent-runner.ts`);
const { createWorkflowHost } = await jiti.import(`${upstream}workflow/host.ts`);
const { registerAgents } = await jiti.import(`${upstream}agent-types.ts`);
const { installSubagentAuthority } = await jiti.import('../../agent/extensions/srt-tool-routing/subagent-authority.ts');

function setEnv(t, changes) {
  for (const [key, value] of Object.entries(changes)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
}

test('pinned runner creates a real SDK child with only routed core definitions', async t => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'pi-routed-agent-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  setEnv(t, { PI_SRT_ROUTING: '1', PI_CODING_AGENT_DIR: cwd, PI_OFFLINE: '1' });
  const sessionManager = {};
  const ctx = { cwd, sessionManager, modelRegistry: {}, getSystemPrompt: () => '', isProjectTrusted: () => false, ui: { notify() {} } };
  const stop = new Error('stop before provider');
  let child;
  const options = { pi: { exec: async () => ({ code: 1, stdout: '' }) }, onSessionCreated(session) { child = session; throw stop; } };
  const start = () => runAgent(ctx, 'general-purpose', 'test', options);
  await assert.rejects(start(), /require an active SRT route/);
  assert.equal(child, undefined);
  let reachable = true;
  let execs = 0;
  const retire = installSubagentAuthority(sessionManager, { cwd, builtins: ['bash'], getClient() {
    if (!reachable) throw new Error('controller lost');
    return { async exec(argv, { onEvent }) {
      execs++;
      assert.equal(argv.at(-1), 'printf must-be-routed');
      onEvent('stdout', Buffer.from('from-controller'));
      return { exitCode: 0 };
    } };
  } });
  t.after(retire);
  await assert.rejects(start(), error => error === stop);
  t.after(() => child.dispose());
  assert.deepEqual(child.getAllTools().map(tool => tool.name), ['bash']);
  const execute = () => child.getToolDefinition('bash').execute('probe', { command: 'printf must-be-routed' });
  assert.match((await execute()).content[0].text, /from-controller/);
  assert.equal(execs, 1);
  reachable = false;
  await assert.rejects(execute(), /controller lost/);
  await assert.rejects(start(), /controller lost/);
  retire();
  await assert.rejects(execute(), /authority has retired/);
  assert.equal(execs, 1);
});

test('real child SDK tools go through a native SRT controller', { skip: process.env.PI_SUBAGENT_NATIVE !== '1', timeout: 30_000 }, async t => {
  const cwd = await realpath(await mkdtemp(path.join(os.tmpdir(), 'pi-native-agent-')));
  let startup, client, child, retire;
  t.after(async () => {
    retire?.();
    child?.dispose();
    await client?.release().catch(() => {});
    if (startup) stopStartedController(startup);
    await rm(cwd, { recursive: true, force: true });
  });
  setEnv(t, { PI_SRT_ROUTING: '1', PI_CODING_AGENT_DIR: cwd, PI_OFFLINE: '1' });
  await writeFile(path.join(cwd, 'fixture.txt'), 'native-routed-fixture\n');
  startup = beginControllerStartup({ launchDirectory: cwd });
  ({ client } = await acquireControllerLease({ startup, clientId: 'native-subagent-smoke' }));
  const sessionManager = {};
  retire = installSubagentAuthority(sessionManager, { cwd, builtins: ['read', 'bash'], getClient: () => client });
  const ctx = { cwd, sessionManager, modelRegistry: {}, getSystemPrompt: () => '', isProjectTrusted: () => false, ui: { notify() {} } };
  const stop = new Error('stop before provider');
  await assert.rejects(runAgent(ctx, 'general-purpose', 'read fixture', {
    pi: { exec: async () => ({ code: 1, stdout: '' }) },
    onSessionCreated(session) { child = session; throw stop; },
  }), error => error === stop);
  const read = await child.getToolDefinition('read').execute('read-fixture', { path: 'fixture.txt' });
  assert.match(read.content[0].text, /native-routed-fixture/);
  const bash = () => child.getToolDefinition('bash').execute('bash-fixture', { command: 'cat fixture.txt' });
  assert.match((await bash()).content[0].text, /native-routed-fixture/);
  await client.release();
  await assert.rejects(bash());
});

test('upstream workflow host requires user confirmation before the implementation role', async () => {
  registerAgents(new Map([['outcome-implementer', { name: 'outcome-implementer', description: 'test' }]]));
  const calls = [];
  const prompt = 'The exact outcome to approve';
  const request = { agentType: 'outcome-implementer', prompt, label: 'Implementer' };
  const host = (hasUI, answer) => createWorkflowHost({ pi: {}, ctx: { hasUI, ui: { async confirm(_title, spec) { calls.push(spec); return answer; } } }, manager: {} });
  assert.match((await host(false, true).spawnAgent(request)).error, /explicit user approval/);
  assert.deepEqual(calls, []);
  assert.match((await host(true, false).spawnAgent(request)).error, /explicit user approval/);
  assert.deepEqual(calls, [prompt]);
});
