import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createPiJiti, piPackageRoot } from '../test-helpers.mjs';

const jiti = await createPiJiti(import.meta.url, { 'typebox/value': path.join(piPackageRoot, 'node_modules/typebox/build/value/index.mjs') });
const { default: register } = await jiti.import(new URL('../agent/extensions/pi-spec-driven-development/index.ts', import.meta.url).pathname);

test('a spec run holds Herdr working from start to finish, including when cancelled', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'spec-herdr-'));
  const keys = ['HOME', 'PI_CODING_AGENT_DIR', 'PI_SUBAGENT_CHILD', 'PI_SRT_ROUTING'];
  const previous = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  try {
    process.env.HOME = home; process.env.PI_CODING_AGENT_DIR = home;
    delete process.env.PI_SUBAGENT_CHILD; delete process.env.PI_SRT_ROUTING;
    await writeFile(path.join(home, 'settings.json'), JSON.stringify({ workflowModels: { planner: 'p/m', worker: 'p/m', verifier: 'p/m' } }));
    const sessionFile = path.join(home, 'session.jsonl');
    await writeFile(sessionFile, '');
    const commands = {}, working = [];
    register({ registerEntryRenderer() {}, on() {}, registerCommand(name, c) { commands[name] = c; }, appendEntry() {},
      events: { emit(name, data) { if (name === 'herdr:working') working.push(data.active); } } });
    const ctx = { mode: 'rpc', hasUI: true, isIdle: () => true, cwd: home,
      modelRegistry: { find: () => ({}) },
      sessionManager: { getSessionFile: () => sessionFile, getBranch: () => [], getSessionId: () => 'spec' },
      ui: { setWidget() {}, setStatus() {}, editor: async () => { assert.deepEqual(working, [true]); return ''; } } };
    await commands['drive-with-spec'].handler('', ctx); // The empty spec cancels the run.
    assert.deepEqual(working, [true, false]);
  } finally {
    for (const k of keys) { if (previous[k] === undefined) delete process.env[k]; else process.env[k] = previous[k]; }
    await rm(home, { recursive: true, force: true });
  }
});
