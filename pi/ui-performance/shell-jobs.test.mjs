import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPiJiti, piPackageRoot } from '../test-helpers.mjs';
const jiti = await createPiJiti(import.meta.url);
const { Jobs } = await jiti.import('../agent/extensions/tasks/jobs.ts');
const { default: tasks } = await jiti.import('../agent/extensions/tasks/index.ts');
const previousChild = process.env.PI_SUBAGENT_CHILD; delete process.env.PI_SUBAGENT_CHILD;
const { createSubagentExtension } = await jiti.import('../agent/extensions/subagent/index.ts');
const core = await import(pathToFileURL(path.join(piPackageRoot, 'dist/index.js')));
const ai = await import(pathToFileURL(path.join(piPackageRoot, 'node_modules/@earendil-works/pi-ai/dist/index.js')));
const { InteractiveMode } = await import(pathToFileURL(path.join(piPackageRoot, 'dist/modes/interactive/interactive-mode.js')));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const waitFor = async (fn, label) => { for (let i = 0; i < 500; i++) { if (fn()) return; await sleep(10); } throw new Error(`timed out: ${label}`); };

test('bounded tails, explicit query, concurrency, one-job stop and one notice', async () => {
  const notices = [], widgets = [];
  const ctx = { cwd: '/tmp', sessionManager: {}, ui: { setWidget(...args) { widgets.push(args); }, notify(message) { notices.push(message); } } };
  const jobs = new Jobs(ctx, true);
  const a = jobs.start("printf '\\033[31mBEGIN\\033[0m'; yes X | head -c 100000; sleep 3");
  const b = jobs.start('printf quiet; sleep 1; printf done');
  assert.equal(jobs.query(a).tail, undefined);
  await waitFor(() => jobs.query(a, true).tail.length >= 8000, 'bounded output');
  assert.ok(Buffer.byteLength(jobs.query(a, true).tail) <= 8192);
  assert.doesNotMatch(jobs.query(a, true).tail, /\x1b/);
  const updates = widgets.length; await sleep(100); assert.equal(widgets.length, updates, 'output does not redraw');
  await jobs.stop(a); assert.equal(jobs.query(a).state, 'stopped');
  assert.equal(jobs.query(b).state, 'running');
  await waitFor(() => jobs.query(b).state === 'succeeded', 'second job finishes');
  assert.match(jobs.query(b, true).tail, /quietdone/);
  assert.equal(notices.filter(n => n.includes(`#${a}:`)).length, 1);
  assert.equal(notices.filter(n => n.includes(`#${b}:`)).length, 1);
  await jobs.close();
});

test('installed InteractiveMode keeps editor responsive while shell and subagent rows coexist', async () => {
  const previous = process.env.PI_EXPLICIT_HOST_MODE; process.env.PI_EXPLICIT_HOST_MODE = '1';
  let input, releaseChild, childStarted = false;
  const childGate = new Promise(resolve => { releaseChild = resolve; });
  const subagent = createSubagentExtension({ env: {}, runChild: async () => { childStarted = true; await childGate; return { output: 'child done' }; } });
  const writes = [];
  const terminal = { columns: 120, rows: 40, kittyProtocolActive: true, modifyOtherKeysActive: false, start(fn) { input = fn; }, stop() {}, drainInput: async () => {}, write(data) { writes.push(data); }, moveBy() {}, hideCursor() {}, showCursor() {}, clearLine() {}, clearFromCursor() {}, clearScreen() {}, setTitle() {}, setProgress() {}, setProgramStatus() {} };
  const model = { id: 'fixture', provider: 'fixture', api: 'openai-completions', contextWindow: 32000, maxTokens: 1000, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
  const settingsManager = core.SettingsManager.inMemory({ quietStartup: true, compaction: { enabled: false }, retry: { enabled: false } });
  const host = await core.createAgentSessionRuntime(async ({ sessionManager, sessionStartEvent }) => {
    const services = await core.createAgentSessionServices({ cwd: '/tmp', agentDir: '/tmp', settingsManager, resourceLoaderOptions: { noExtensions: true, noSkills: true, noThemes: true, noContextFiles: true, noPromptTemplates: true, extensionFactories: [tasks, subagent] } });
    return { ...(await core.createAgentSessionFromServices({ services, sessionManager, sessionStartEvent, model, noTools: 'builtin' })), services, diagnostics: services.diagnostics };
  }, { cwd: '/tmp', agentDir: '/tmp', sessionManager: core.SessionManager.inMemory('/tmp') });
  const mode = new InteractiveMode(host, { terminal }), session = host.session;
  session._modelRuntime.hasConfiguredAuth = () => true; session.agent.getApiKey = async () => 'fixture';
  let requests = 0;
  session.agent.streamFunction = () => {
    requests++;
    const stream = ai.createAssistantMessageEventStream();
    const content = requests === 1 ? [
      { type: 'toolCall', id: 'job-call', name: 'shell_bg_start', arguments: { command: 'printf model-start; sleep 4' } },
      { type: 'toolCall', id: 'child-call', name: 'subagent', arguments: { prompt: 'Inspect fixture' } },
    ] : [{ type: 'text', text: 'fixture reply' }];
    const reason = requests === 1 ? 'toolUse' : 'stop';
    const message = { role: 'assistant', content, api: model.api, provider: model.provider, model: model.id, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: reason, timestamp: Date.now() };
    queueMicrotask(() => { stream.push({ type: 'done', reason, message }); stream.end(message); });
    return stream;
  };
  try {
    await mode.init();
    mode.onInputCallback = text => { void session.prompt(text); };
    input('/shell-bg sleep 4'); input('\r');
    await waitFor(() => writes.join('').includes('Shell #1'), 'background shell');
    assert.equal(mode.editor, mode.defaultEditor);
    // Submit a prompt from the real editor while the disposable shell is running.
    input('another prompt'); input('\r');
    await waitFor(() => childStarted, 'subagent starts');
    await waitFor(() => writes.join('').includes('Shell #2'), 'model starts background job');
    await waitFor(() => writes.join('').includes('subagent #1'), 'subagent row');
    assert.ok(writes.join('').includes('Shell #1'));
    input('queued continuation'); input('\r');
    releaseChild();
    await waitFor(() => requests >= 2, 'prompt continues while shell is running');
  } finally {
    releaseChild(); mode.stop(); await host.dispose();
    if (previous === undefined) delete process.env.PI_EXPLICIT_HOST_MODE; else process.env.PI_EXPLICIT_HOST_MODE = previous;
    if (previousChild !== undefined) process.env.PI_SUBAGENT_CHILD = previousChild;
  }
});
