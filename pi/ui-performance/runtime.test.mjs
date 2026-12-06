import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { createPiJiti, piPackageRoot } from "../test-helpers.mjs";
import { createRepository } from "../agent/extensions/git-tree-checkpoints/test/fixtures.mjs";
const runtime = await import(pathToFileURL(path.join(piPackageRoot, "dist/index.js")));
const ai = await import(pathToFileURL(path.join(piPackageRoot, "node_modules/@earendil-works/pi-ai/dist/index.js")));
const jiti = await createPiJiti(import.meta.url);
const { createGitTreeCheckpointsExtension } = await jiti.import("../agent/extensions/git-tree-checkpoints/index.ts");
const { captureCheckpoint, findGitRepository } = await import("../agent/extensions/git-tree-checkpoints/git-checkpoints.js");
const { default: statusbar } = await jiti.import("../agent/extensions/statusbar.ts");
const { preparation } = await import("../agent/extensions/srt-tool-routing/preparation.mjs");
const { SANDBOX_LIFECYCLE_EVENT } = await jiti.import("../agent/extensions/srt-tool-routing/events.ts");
const { InteractiveMode } = await import(pathToFileURL(path.join(piPackageRoot, "dist/modes/interactive/interactive-mode.js")));
const { visibleWidth } = await import(pathToFileURL(path.join(piPackageRoot, "node_modules/@earendil-works/pi-tui/dist/index.js")));

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const braille = /[\u2801-\u28ff]/u;
async function waitFor(predicate, description, timeout = 2000) {
 const end = performance.now() + timeout;
 while (!predicate()) {
  if (performance.now() >= end) throw new Error(`Timed out waiting for ${description}`);
  await sleep(5);
 }
}
async function inlineRuntime(t, factories, retry = { enabled: false }) {
 const root = await createRepository(t);
 const settingsManager = runtime.SettingsManager.inMemory({ quietStartup: true, compaction: { enabled: false }, retry });
 const model = { id: "inline-fixture", provider: "fixture", api: "openai-completions", contextWindow: 32000, maxTokens: 1000, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
 let input;
 const writes = [], promptEvents = [];
 const observePrompts = pi => {
  pi.on("ui_prompt_start", event => { promptEvents.push(event); });
  pi.on("ui_prompt_end", event => { promptEvents.push(event); });
 };
 const terminal = { columns: 160, rows: 40, kittyProtocolActive: true, modifyOtherKeysActive: false,
  start(fn) { input = fn; }, stop() {}, drainInput: async () => {}, write(bytes) { writes.push(bytes); }, moveBy() {}, hideCursor() {}, showCursor() {}, clearLine() {}, clearFromCursor() {}, clearScreen() {}, setTitle() {}, setProgress() {}, setProgramStatus() {} };
 const host = await runtime.createAgentSessionRuntime(async ({ sessionManager, sessionStartEvent }) => {
  const services = await runtime.createAgentSessionServices({ cwd: root, agentDir: root, settingsManager, resourceLoaderOptions: {
   noExtensions: true, noSkills: true, noThemes: true, noContextFiles: true, noPromptTemplates: true, extensionFactories: [...factories, observePrompts],
  } });
  return { ...(await runtime.createAgentSessionFromServices({ services, sessionManager, sessionStartEvent, model, noTools: "builtin" })), services, diagnostics: services.diagnostics };
 }, { cwd: root, agentDir: root, sessionManager: runtime.SessionManager.inMemory(root) });
 const mode = new InteractiveMode(host, { terminal });
 const session = host.session;
 session._modelRuntime.hasConfiguredAuth = () => true;
 session.agent.getApiKey = async () => "local-fixture-only";
 try { await mode.init(); } catch (error) { mode.stop(); await host.dispose(); throw error; }
 return { host, mode, session, model, writes, promptEvents, input: data => input(data), async close() { mode.stop(); await host.dispose(); } };
}
function footerLine(mode, width = 160) {
 const rows = mode.customFooter.render(width);
 assert.equal(rows.length, 1, "the custom footer must occupy exactly one row");
 assert.ok(visibleWidth(rows[0]) <= width, "footer must fit the terminal width");
 assert.doesNotMatch(rows[0], /(?:git|mcp|prompt|sandbox): (?:discovering|approval|starting|connecting|unavailable|connected|failed|waiting|checkpoint|model handoff)|waiting for you/i);
 return rows[0];
}
async function expectAnimated(mode) {
 const first = footerLine(mode).match(braille)?.[0];
 assert.ok(first, "active work should show a braille spinner");
 await waitFor(() => footerLine(mode).match(braille)?.[0] !== first, "spinner frame to advance");
}

for (const producerFirst of [false, true]) test(`installed interactive footer shows preparation inline before agent start (producer first=${producerFirst})`, async t => {
 let producer;
 const publish = pi => { producer = pi; pi.on("session_start", () => preparation(pi, "git", "discovering")); };
 const h = await inlineRuntime(t, producerFirst ? [publish, statusbar] : [statusbar, publish]);
 try {
  assert.equal(h.mode.editor, h.mode.defaultEditor, "the existing editor must remain installed");
  assert.match(footerLine(h.mode), braille);
  await waitFor(() => h.writes.some(bytes => braille.test(bytes)), "spinner in actual terminal output");
  assert.ok(h.writes.every(bytes => !/git: discovering|mcp: connected|waiting for you/i.test(bytes)), "actual terminal output contains no generic descriptions");
  assert.equal(h.mode.workingVisible, false, "native generic working indicator must be suppressed");
  await expectAnimated(h.mode);
  preparation(producer, "mcp", "connecting");
  preparation(producer, "git", null);
  assert.match(footerLine(h.mode), braille);
  await expectAnimated(h.mode);
  producer.events.emit(SANDBOX_LIFECYCLE_EVENT, { health: "healthy", mode: "off" });
  for (const width of [1, 8, 12, 20, 80, 160]) {
   const line = footerLine(h.mode, width);
   if (width >= 12 && width < 80) assert.match(line, /sandbox: off/);
  }
  const activeColumns = Array.from({ length: 181 }, (_, width) =>
   stripVTControlCharacters(footerLine(h.mode, width)).replace(braille, " "));
  preparation(producer, "mcp", null);
  const idle = footerLine(h.mode);
  assert.deepEqual(Array.from({ length: 181 }, (_, width) => stripVTControlCharacters(footerLine(h.mode, width))),
   activeColumns, "settlement must not shift footer segments, including the narrow host warning");
  assert.doesNotMatch(idle, braille);
  let requests = 0;
  const requestRender = h.mode.ui.requestRender.bind(h.mode.ui);
  h.mode.ui.requestRender = (...args) => { requests++; return requestRender(...args); };
  await sleep(160);
  const settledRequests = requests;
  await sleep(200);
  assert.equal(footerLine(h.mode), idle, "idle footer should remain static");
  assert.equal(requests, settledRequests, "idle footer must not schedule animation redraws");
 } finally { preparation(producer, "git", null); preparation(producer, "mcp", null); await h.close(); }
});

test("installed runtime keeps inline activity through model, blocking tool and queued follow-up until settlement", async t => {
 let toolEntered = false, toolResumed = false, toolFinished = false, atBoundary = false, releaseBoundary, releaseTool;
 const boundaryGate = new Promise(resolve => { releaseBoundary = resolve; });
 const toolGate = new Promise(resolve => { releaseTool = resolve; });
 const fixture = pi => {
  pi.registerTool({ name: "local_fixture", label: "Fixture tool", description: "Local fixture", parameters: { type: "object", properties: {} },
   async execute(_id, _params, _signal, _update, ctx) {
    toolEntered = true;
    await ctx.ui.confirm("Local fixture question", "Continue?");
    toolResumed = true;
    await toolGate;
    toolFinished = true;
    return { content: [{ type: "text", text: "fixture tool result" }], details: {} };
   } });
  pi.on("agent_before_settle", async () => { atBoundary = true; await boundaryGate; });
 };
 const h = await inlineRuntime(t, [statusbar, fixture]);
 const pending = [];
 let run;
 try {
  h.session.agent.streamFunction = (_model, _context, options) => {
   const stream = ai.createAssistantMessageEventStream();
   let finished = false;
   const finish = (content, stopReason = "stop") => {
    if (finished) return;
    finished = true;
    const message = { role: "assistant", content, api: h.model.api, provider: h.model.provider, model: h.model.id,
     usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason, timestamp: Date.now() };
    if (stopReason === "aborted") stream.push({ type: "error", reason: stopReason, error: message });
    else stream.push({ type: "done", reason: stopReason, message });
    stream.end(message);
   };
   options.signal?.addEventListener("abort", () => finish([], "aborted"), { once: true });
   pending.push(finish);
   return stream;
  };
  run = h.session.prompt("run the local fixture");
  await waitFor(() => pending.length === 1, "first local model request");
  assert.equal(h.mode.editor, h.mode.defaultEditor);
  assert.notEqual(h.mode.activeStatusIndicator?.kind, "working", "no native generic loader while streaming");
  await expectAnimated(h.mode);
  await h.session.followUp("queued continuation");
  pending[0]([{ type: "toolCall", id: "local-call", name: "local_fixture", arguments: {} }], "toolUse");
  await waitFor(() => toolEntered && h.promptEvents.some(event => event.type === "ui_prompt_start" && event.title === "Local fixture question"), "blocking tool question");
  const waiting = footerLine(h.mode);
  assert.match(waiting, braille, "user prompt retains the spinner frame");
  let requests = 0;
  const requestRender = h.mode.ui.requestRender.bind(h.mode.ui);
  h.mode.ui.requestRender = (...args) => { requests++; return requestRender(...args); };
  await sleep(160);
  const settledRequests = requests;
  await sleep(200);
  assert.equal(footerLine(h.mode), waiting, "spinner stays static during the question");
  assert.equal(requests, settledRequests, "user prompt must not schedule animation redraws");
  assert.ok(h.mode.pendingTools.size > 0, "native tool execution display remains present");
  h.input("\r");
  await waitFor(() => toolResumed && h.promptEvents.some(event => event.type === "ui_prompt_end" && event.title === "Local fixture question"), "tool resumes after question");
  await expectAnimated(h.mode);
  assert.ok(h.mode.pendingTools.size > 0, "native tool display remains present during execution");
  releaseTool();
  await waitFor(() => toolFinished && pending.length === 2, "model work after tool");
  await expectAnimated(h.mode);
  pending[1]([{ type: "text", text: "first reply" }]);
  await waitFor(() => pending.length === 3, "queued follow-up model request");
  await expectAnimated(h.mode);
  pending[2]([{ type: "text", text: "follow-up reply" }]);
  await waitFor(() => atBoundary, "final pre-settlement boundary");
  await expectAnimated(h.mode);
  releaseBoundary();
  await run;
  await waitFor(() => !braille.test(footerLine(h.mode)), "settled idle footer");
  assert.equal(h.session.getLastAssistantText(), "follow-up reply");
 } finally {
  releaseBoundary();
  releaseTool();
  h.input("\x1b");
  if (run) { await h.session.abort(); await run.catch(() => {}); }
  await h.close();
 }
});

for (const outcome of ["abort", "failure"]) test(`installed runtime clears stale prompt activity after ${outcome} while independent preparation continues`, async t => {
 let producer, finishRequest;
 const fixture = pi => { producer = pi; pi.on("before_agent_start", () => preparation(pi, "prompt", "model handoff")); };
 const h = await inlineRuntime(t, [statusbar, fixture]);
 let run;
 try {
  preparation(producer, "git", "discovering");
  h.session.agent.streamFunction = (_model, _context, options) => {
   const stream = ai.createAssistantMessageEventStream();
   let finished = false;
   finishRequest = reason => {
    if (finished) return;
    finished = true;
    const message = { role: "assistant", content: [], api: h.model.api, provider: h.model.provider, model: h.model.id,
     usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: reason, errorMessage: "local fixture error", timestamp: Date.now() };
    stream.push({ type: "error", reason, error: message }); stream.end(message);
   };
   options.signal?.addEventListener("abort", () => finishRequest("aborted"), { once: true });
   return stream;
  };
  run = h.session.prompt("local error fixture");
  await waitFor(() => finishRequest, "local transport");
  assert.match(footerLine(h.mode), braille);
  await expectAnimated(h.mode);
  if (outcome === "abort") await h.session.abort(); else finishRequest("error");
  await run;
  assert.match(footerLine(h.mode), braille);
  await expectAnimated(h.mode);
  preparation(producer, "git", null);
  assert.doesNotMatch(footerLine(h.mode), braille);
  for (const state of ["connected", "unavailable", "approval"]) {
   preparation(producer, "mcp", state);
   const line = footerLine(h.mode);
   assert.doesNotMatch(line, braille, `terminal state ${state} shows no activity`);
   await sleep(120);
   assert.equal(footerLine(h.mode), line, `terminal state ${state} must remain static`);
  }
 } finally {
  if (run) { await h.session.abort(); await run.catch(() => {}); }
  preparation(producer, "git", null); preparation(producer, "mcp", null);
  await h.close();
 }
});

for (const withPrompt of [false, true]) test(`installed runtime reconciles a pre-agent preparation failure (blocking prompt=${withPrompt})`, async t => {
 let producer, promptDone;
 const fixture = pi => {
  producer = pi;
  pi.on("before_agent_start", (_event, ctx) => {
   preparation(pi, "prompt", "checkpoint");
   if (withPrompt) promptDone = ctx.ui.confirm("Independent question", "Continue?");
  });
 };
 const h = await inlineRuntime(t, [statusbar, fixture]);
 try {
  preparation(producer, "git", "discovering");
  // Force the real preparation path to reject after before_agent_start, before agent_start.
  h.session._normalizePromptImages = async () => { throw new Error("local preparation failure"); };
  await assert.rejects(h.session.prompt("local preparation failure fixture"), /local preparation failure/);
  assert.equal(h.session.isIdle, true);
  if (withPrompt) {
   await waitFor(() => h.promptEvents.some(event => event.type === "ui_prompt_start" && event.title === "Independent question"), "independent blocking question");
   const frozen = footerLine(h.mode); assert.match(frozen, braille);
   await sleep(250); assert.equal(footerLine(h.mode), frozen, "spinner remains frozen while failure is reconciled");
   preparation(producer, "git", null);
   h.input("\r");
   await promptDone;
   await waitFor(() => h.promptEvents.some(event => event.type === "ui_prompt_end" && event.title === "Independent question"), "independent question completion");
  } else {
   await expectAnimated(h.mode);
   preparation(producer, "git", null);
  }
  await waitFor(() => !braille.test(footerLine(h.mode)), "failed preparation activity to clear");
  preparation(producer, "git", "discovering");
  await expectAnimated(h.mode);
  preparation(producer, "git", null);
  assert.doesNotMatch(footerLine(h.mode), braille);
 } finally {
  h.input("\x1b");
  preparation(producer, "git", null);
  await h.close();
 }
});

test("installed runtime clears an abort requested before agent_start while independent preparation continues", async t => {
 let producer, entered, release;
 const gate = new Promise(resolve => { release = resolve; });
 const fixture = pi => {
  producer = pi;
  pi.on("before_agent_start", async () => { preparation(pi, "prompt", "checkpoint"); entered = true; await gate; });
 };
 const h = await inlineRuntime(t, [statusbar, fixture]);
 let run;
 try {
  preparation(producer, "git", "discovering");
  run = h.session.prompt("abort during preparation");
  await waitFor(() => entered, "pre-agent preparation");
  assert.match(footerLine(h.mode), braille);
  await expectAnimated(h.mode);
  const abort = h.session.abort();
  release();
  await abort; await run;
  assert.match(footerLine(h.mode), braille);
  await expectAnimated(h.mode);
  preparation(producer, "git", null);
  assert.doesNotMatch(footerLine(h.mode), braille);
 } finally {
  release();
  if (run) { await h.session.abort(); await run.catch(() => {}); }
  preparation(producer, "git", null);
  await h.close();
 }
});

test("installed runtime retains an independent user question across aborted settlement", async t => {
 let producer, finishRequest, question;
 const fixture = pi => {
  producer = pi;
  pi.registerCommand("fixture-question", { description: "independent question", handler: (_args, ctx) => { question = ctx.ui.confirm("Independent question", "Continue?"); return question; } });
 };
 const h = await inlineRuntime(t, [statusbar, fixture]);
 let run, command;
 try {
  preparation(producer, "git", "discovering");
  h.session.agent.streamFunction = (_model, _context, options) => {
   const stream = ai.createAssistantMessageEventStream();
   finishRequest = () => {
    const message = { role: "assistant", content: [], api: h.model.api, provider: h.model.provider, model: h.model.id,
     usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "aborted", timestamp: Date.now() };
    stream.push({ type: "error", reason: "aborted", error: message }); stream.end(message);
   };
   options.signal?.addEventListener("abort", finishRequest, { once: true });
   return stream;
  };
  run = h.session.prompt("abort with independent question");
  await waitFor(() => finishRequest, "local transport");
  command = h.session.prompt("/fixture-question");
  await waitFor(() => h.promptEvents.some(event => event.type === "ui_prompt_start" && event.title === "Independent question"), "independent question");
  await h.session.abort(); await run;
  const frozen = footerLine(h.mode); assert.match(frozen, braille);
  await sleep(250); assert.equal(footerLine(h.mode), frozen, "independent question keeps the spinner frozen after abort");
  h.input("\r"); await question; await command;
  await waitFor(() => h.promptEvents.some(event => event.type === "ui_prompt_end" && event.title === "Independent question"), "independent question completion");
  await expectAnimated(h.mode);
  preparation(producer, "git", null);
  assert.doesNotMatch(footerLine(h.mode), braille);
 } finally {
  h.input("\x1b");
  if (run) { await h.session.abort(); await run.catch(() => {}); }
  if (command) await command.catch(() => {});
  preparation(producer, "git", null);
  await h.close();
 }
});

test("installed runtime preserves native compaction diagnostics", async t => {
 let visibleDuringCompaction = false;
 const h = await inlineRuntime(t, [statusbar]);
 const unsubscribe = h.session.subscribe(event => {
  if (event.type === "compaction_start") visibleDuringCompaction = h.mode.activeStatusIndicator?.kind === "compaction";
 });
 try {
  await assert.rejects(h.session.compact(), /Nothing to compact/);
  assert.ok(visibleDuringCompaction, "native compaction indicator remains available");
  assert.notEqual(h.mode.activeStatusIndicator?.kind, "compaction", "compaction diagnostic is cleared afterwards");
 } finally { unsubscribe(); await h.close(); }
});

test("installed runtime preserves retry diagnostics while inline activity survives the retry", async t => {
 const h = await inlineRuntime(t, [statusbar], { enabled: true, maxRetries: 1, baseDelayMs: 500, maxDelayMs: 500 });
 let attempts = 0, finishSecond, run;
 try {
  h.session.agent.streamFunction = (_model, _context, options) => {
   const stream = ai.createAssistantMessageEventStream();
   let finished = false;
   const finish = reason => {
    if (finished) return;
    finished = true;
    const message = { role: "assistant", content: reason === "stop" ? [{ type: "text", text: "retry recovered" }] : [], api: h.model.api, provider: h.model.provider, model: h.model.id,
     usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: reason, errorMessage: reason === "error" ? "HTTP 429 rate limit" : undefined, timestamp: Date.now() };
    if (reason === "stop") stream.push({ type: "done", reason, message });
    else stream.push({ type: "error", reason, error: message });
    stream.end(message);
   };
   options.signal?.addEventListener("abort", () => finish("aborted"), { once: true });
   if (++attempts === 1) setImmediate(() => finish("error")); else finishSecond = () => finish("stop");
   return stream;
  };
  run = h.session.prompt("local retry fixture");
  await waitFor(() => h.mode.activeStatusIndicator?.kind === "retry", "native retry diagnostic");
  await expectAnimated(h.mode);
  assert.equal(h.mode.activeStatusIndicator?.kind, "retry", "retry diagnostic remains displayed");
  await waitFor(() => finishSecond, "retry request");
  await expectAnimated(h.mode);
  finishSecond();
  await run;
  assert.equal(attempts, 2);
  assert.doesNotMatch(footerLine(h.mode), braille);
 } finally {
  if (run) { await h.session.abort(); await run.catch(() => {}); }
  await h.close();
 }
});

test("installed runtime stops footer redraws on footer replacement, reload, session replacement and shutdown", async t => {
 let producer;
 const fixture = pi => {
  producer = pi;
  pi.registerCommand("fixture-replace-footer", { description: "replace fixture footer", handler: async (_args, ctx) => {
   ctx.ui.setFooter(() => ({ render: () => ["replacement footer"], invalidate() {}, dispose() {} }));
  } });
  pi.registerCommand("fixture-reload", { description: "reload fixture", handler: async (_args, ctx) => { await ctx.reload(); } });
  pi.registerCommand("fixture-new", { description: "replace fixture session", handler: async (_args, ctx) => { await ctx.newSession(); } });
 };
 const h = await inlineRuntime(t, [statusbar, fixture]);
 let requests = 0, closed = false;
 const requestRender = h.mode.ui.requestRender.bind(h.mode.ui);
 h.mode.ui.requestRender = (...args) => { requests++; return requestRender(...args); };
 const assertNoTicks = async label => {
  await sleep(160);
  const count = requests;
  await sleep(250);
  assert.equal(requests, count, `no stale activity redraws after ${label}`);
 };
 try {
  preparation(producer, "git", "discovering");
  await expectAnimated(h.mode);
  await h.host.session.prompt("/fixture-replace-footer");
  assert.deepEqual(h.mode.customFooter.render(160), ["replacement footer"]);
  await assertNoTicks("footer replacement");

  await h.host.session.prompt("/fixture-reload");
  assert.equal(h.mode.workingVisible, false, "reload must suppress the native working indicator again");
  assert.doesNotMatch(footerLine(h.mode), braille);
  await assertNoTicks("reload");
  preparation(producer, "git", "discovering");
  await expectAnimated(h.mode);
  await h.host.session.prompt("/fixture-new");
  assert.equal(h.mode.workingVisible, false, "replacement session must suppress the native working indicator");
  assert.doesNotMatch(footerLine(h.mode), braille);
  await assertNoTicks("session replacement");
  preparation(producer, "git", "discovering");
  await expectAnimated(h.mode);
  await h.close(); closed = true;
  await assertNoTicks("shutdown");
 } finally { if (!closed) await h.close(); }
});

test("installed runtime input-to-agent-start boundary separates preparation from local provider delay", async (t) => {
 const root = await createRepository(t);
 const { SessionManager, SettingsManager, DefaultResourceLoader, createAgentSession } = runtime;
 const manager = SessionManager.inMemory(root);
 const model = { id: "latency-fixture", provider: "fixture", api: "openai-completions", contextWindow: 32000, maxTokens: 1000, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
 const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false } });
 let captureDone = false, preparedAt, providerAt, discoveries = 0, captures = 0;
 const loader = new DefaultResourceLoader({ cwd: root, agentDir: root, settingsManager, noExtensions: true, noSkills: true, noThemes: true, noContextFiles: true, noPromptTemplates: true,
  extensionFactories: [createGitTreeCheckpointsExtension({ findGitRepository: async (...args) => { discoveries++; await new Promise(resolve => setTimeout(resolve, 40)); return findGitRepository(...args); }, captureCheckpoint: async (...args) => { const cp = await captureCheckpoint(...args); captureDone = true; captures++; return cp; } }), pi => pi.on("agent_start", () => { preparedAt = performance.now(); assert.ok(captureDone); assert.ok(manager.getEntries().some(e => e.customType === "git-tree-checkpoint")); })] });
 await loader.reload();
 const { session } = await createAgentSession({ cwd: root, agentDir: root, model, settingsManager, resourceLoader: loader, sessionManager: manager, noTools: "builtin" });
 try {
  // Replace only local transport authentication; no credentials or network are used.
  session._modelRuntime.hasConfiguredAuth = () => true;
  session.agent.streamFunction = () => {
   providerAt = performance.now();
   const stream = ai.createAssistantMessageEventStream();
   setTimeout(() => {
    const message = { role: "assistant", content: [{ type: "text", text: "local response" }], api: "openai-completions", provider: "fixture", model: model.id, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() };
    stream.push({ type: "done", reason: "stop", message }); stream.end(message);
   }, 120);
   return stream;
  };
  session.agent.getApiKey = async () => "local-fixture-only";
  await session.bindExtensions({});
  assert.equal(discoveries, 0, "startup must yield before discovery");
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(discoveries, 1, "repository discovery starts before Return");
  const start = performance.now();
  await session.prompt("fixture prompt");
  const end = performance.now();
  assert.ok(preparedAt - start < 1000, "local preparation exceeded 1s");
  assert.ok(end - providerAt >= 100, "fake provider delay must be separate from preparation");
  assert.equal(session.getLastAssistantText(), "local response");
  assert.equal(discoveries, 1);
  console.log(`installed runtime cold: preparation ${(preparedAt - start).toFixed(1)}ms; fake provider ${(end - providerAt).toFixed(1)}ms`);
  const warmStart = performance.now();
  await session.prompt("warm fixture prompt");
  assert.equal(discoveries, 1, "repository discovery is reused");
  assert.equal(captures, 2, "every prompt still captures code");
  console.log(`installed runtime warm: preparation ${(preparedAt - warmStart).toFixed(1)}ms; fake provider ${(performance.now() - providerAt).toFixed(1)}ms`);
 } finally { session.dispose(); }
});

for (const prepared of [false, true]) for (const connectionDelay of [15, 100]) test(`lazy MCP declares tools only after loading (${connectionDelay}ms connection, prepared=${prepared})`, async (t) => {
 const { installReviewedMcp } = await import("../agent/extensions/srt-tool-routing/routed-mcp.mjs");
 const root = await createRepository(t);
 const { SessionManager, SettingsManager, DefaultResourceLoader, createAgentSession, createMcpExtension } = runtime;
 const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false } });
 const model = { id: "mcp-fixture", provider: "fixture", api: "openai-completions", contextWindow: 32000, maxTokens: 1000, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
 const entry = { name: "local", scope: "user", source: path.join(root, "mcp.json"), config: { command: "fixture", exposure: "direct" } };
 const server = { entry, launch: { argv: ["fixture"], cwd: root, env: {} } };
 let starts = 0, approvals = 0, projected;
 const projections = [];
 const client = { policyGeneration: "a".repeat(64), onTerminal: () => () => {}, async openProcess(_argv, options) {
  starts++;
  assert.equal(approvals, 1, "approval preparation precedes connection");
  await new Promise(resolve => setTimeout(resolve, connectionDelay));
  return { policyGeneration: client.policyGeneration, async close() {}, async send(bytes) {
   const message = JSON.parse(bytes.toString());
   let result;
   if (message.method === "initialize") result = { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } };
   else if (message.method === "tools/list") result = { tools: [{ name: "echo", description: "local", inputSchema: { type: "object", properties: {} } }] };
   if (message.id !== undefined) queueMicrotask(() => options.onEvent("stdout", Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\n")));
  } };
 } };
 const loader = new DefaultResourceLoader({ cwd: root, agentDir: root, settingsManager, noExtensions: true, noSkills: true, noThemes: true, noContextFiles: true, noPromptTemplates: true,
  extensionFactories: [pi => installReviewedMcp(pi, { factory: options => createMcpExtension({ ...options, startupWaitMs: 40 }), connect: async () => client,
   approval: { async initialize() { approvals++; }, load: () => ({ servers: [server], errors: [] }), validate: () => server.launch, status: () => "fixture" } })] });
 await loader.reload();
 const { session } = await createAgentSession({ cwd: root, agentDir: root, model, settingsManager, resourceLoader: loader, sessionManager: SessionManager.inMemory(root), noTools: "builtin" });
 try {
  session._modelRuntime.hasConfiguredAuth = () => true;
  session.agent.getApiKey = async () => "fixture";
  session.agent.streamFunction = (_model, context) => {
   projected = ai.getCurrentTools(context.messages).map(tool => tool.name);
   projections.push(projected);
   const stream = ai.createAssistantMessageEventStream();
   const message = { role: "assistant", content: projections.length === 2 ? [{ type: "toolCall", id: "load-local", name: "mcp_connect", arguments: { server: "local" } }] : [{ type: "text", text: "ok" }], api: model.api, provider: model.provider, model: model.id, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: projections.length === 2 ? "toolUse" : "stop", timestamp: Date.now() };
   stream.push({ type: "done", reason: message.stopReason, message }); stream.end(message); return stream;
  };
  await session.bindExtensions({});
  assert.equal(starts, 0); assert.equal(approvals, 0);
  if (prepared) {
   await new Promise(resolve => setTimeout(resolve, connectionDelay + 100));
   assert.equal(starts, 0, "MCP remains disconnected before Return");
   assert.equal(approvals, 1);
  }
  await session.prompt("first");
  assert.equal(projected.includes("mcp__local__echo"), false, "ordinary first prompt never loads MCP");
  assert.equal(starts, 0);
  await new Promise(resolve => setTimeout(resolve, 120));
  await session.prompt("second");
  assert.equal(projections[1].includes("mcp__local__echo"), false);
  assert.ok(projections[2].includes("mcp__local__echo"), "loader declares tools on the immediately following request");
  await session.prompt("reuse");
  assert.equal(starts, 1); assert.equal(approvals, 1);
 } finally { await session._extensionRunner.emit({ type: "session_shutdown", reason: "quit" }); session.dispose(); }
});

for (const immediate of [true, false]) test(`interactive rendering/input continues during preparation (immediate Return=${immediate})`, async t => {
 const fs = await import("node:fs/promises");
 const { InteractiveMode } = await import(pathToFileURL(path.join(piPackageRoot, "dist/modes/interactive/interactive-mode.js")));
 const root = await createRepository(t), agentDir = path.join(root, "agent");
 await fs.mkdir(agentDir);
 let releaseDiscovery, started, firstRender, input, discoveryDone, providerAt, captureAt, responseAt;
 let discoveries = 0, captures = 0, renders = 0;
 const discoveryGate = new Promise(resolve => { releaseDiscovery = resolve; });
 const phases = [];
 const mark = phase => { phases.push({ phase, at: performance.now() }); };
 const { installReviewedMcp } = await import("../agent/extensions/srt-tool-routing/routed-mcp.mjs");
 const { createAsyncWorkspaceApproval } = await import("../agent/extensions/srt-tool-routing/async-authority.mjs");
 await fs.writeFile(path.join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: { personal: { command: "fixture" } } }));
 let mcpConnections = 0;
 const mcpClient = { policyGeneration: "a".repeat(64), onTerminal: () => () => {}, async openProcess(_argv, options) {
  mcpConnections++;
  return { policyGeneration: this.policyGeneration, async close() {}, async send(bytes) {
   const message = JSON.parse(bytes.toString());
   let result;
   if (message.method === "initialize") result = { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } };
   if (message.method === "tools/list") result = { tools: Array.from({ length: 200 }, (_, i) => ({ name: `inspect_${i}`, inputSchema: { type: "object", properties: {} } })) };
   if (message.id !== undefined) queueMicrotask(() => options.onEvent("stdout", Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\n")));
  } };
 } };
 const checkpointExtension = createGitTreeCheckpointsExtension({
  async findGitRepository(...args) { discoveries++; started = true; mark("discovery start"); await discoveryGate; const repo = await findGitRepository(...args); discoveryDone = true; mark("discovery complete"); return repo; },
  async captureCheckpoint(...args) { captureAt = performance.now(); mark("capture start"); const cp = await captureCheckpoint(...args); captures++; mark("capture persisted"); return cp; },
 });
 const settingsManager = runtime.SettingsManager.inMemory({ quietStartup: true, compaction: { enabled: false } });
 const model = { id: "interactive-fixture", provider: "fixture", api: "openai-completions", contextWindow: 32000, maxTokens: 1000, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
 const terminal = { columns: 100, rows: 40, kittyProtocolActive: true, modifyOtherKeysActive: false,
  start(fn) { input = fn; }, stop() {}, drainInput: async () => {},
  write(bytes) { if (bytes.includes("\x1b[?2026h")) { renders++; firstRender ??= performance.now(); } },
  moveBy() {}, hideCursor() {}, showCursor() {}, clearLine() {}, clearFromCursor() {}, clearScreen() {}, setTitle() {}, setProgress() {}, setProgramStatus() {} };
 const host = await runtime.createAgentSessionRuntime(async ({ sessionManager, sessionStartEvent }) => {
  const services = await runtime.createAgentSessionServices({ cwd: root, agentDir, settingsManager, resourceLoaderOptions: {
   noExtensions: true, noSkills: true, noThemes: true, noContextFiles: true, noPromptTemplates: true,
   extensionFactories: [checkpointExtension, pi => installReviewedMcp(pi, { factory: runtime.createMcpExtension, connect: async () => mcpClient, approval: createAsyncWorkspaceApproval({ home: root, agentDir }) })],
  } });
  return { ...(await runtime.createAgentSessionFromServices({ services, sessionManager, sessionStartEvent, model, noTools: "builtin" })), services, diagnostics: services.diagnostics };
 }, { cwd: root, agentDir, sessionManager: runtime.SessionManager.inMemory(root) });
 const mode = new InteractiveMode(host, { terminal });
 const session = host.session;
 try {
  session._modelRuntime.hasConfiguredAuth = () => true;
  session.agent.getApiKey = async () => "fixture";
  session.agent.streamFunction = () => {
   providerAt = performance.now(); mark("provider entry");
   assert.ok(discoveryDone); assert.ok(captures >= 1);
   const stream = ai.createAssistantMessageEventStream();
   setTimeout(() => {
    responseAt = performance.now(); mark("response");
    const message = { role: "assistant", content: [{ type: "text", text: "local" }], api: model.api, provider: model.provider, model: model.id, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() };
    stream.push({ type: "done", reason: "stop", message }); stream.end(message);
   }, 40);
   return stream;
  };
  await mode.init();
  let probes = 0, gap = 0, lastProbe = performance.now();
  const inputProbe = setInterval(() => { const now = performance.now(); gap = Math.max(gap, now - lastProbe); lastProbe = now; input("x"); probes++; mode.ui.requestRender(); }, 2);
  assert.equal(mcpConnections, 0, "typing and ordinary prompts never connect MCP");
  await session._extensionRunner.getCommand("mcp").handler("connect personal", session._extensionRunner.createContext());
  for (let i = 0; i < 300 && !session.getAllTools().some(tool => tool.name === "mcp__personal__inspect_199"); i++) await new Promise(resolve => setTimeout(resolve, 2));
  clearInterval(inputProbe);
  assert.equal(mode.editor.getText(), "x".repeat(probes), "no lost keys during actual MCP worker admission and 200-tool registration");
  assert.ok(gap < 50, `input paused ${gap.toFixed(1)}ms during real preparation`);
  assert.equal(mcpConnections, 1);
  console.log(`interactive MCP burst: ${probes} real key probes; max gap ${gap.toFixed(1)}ms`);
  mode.editor.setText("");
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.ok(firstRender, "readiness is an actual TUI synchronized output write, not an extension hook");
  assert.ok(started, "discovery must start before Return");
  assert.ok(firstRender <= phases.find(p => p.phase === "discovery start").at, "actual first render precedes service initialization");
  assert.equal(discoveryDone, undefined);
  assert.equal(captures, 0, "idle discovery never captures stale code");
  input("typing");
  assert.equal(mode.editor.getText(), "typing");
  const rendersBefore = renders;
  if (!immediate) { releaseDiscovery(); for (let i = 0; i < 100 && !discoveryDone; i++) await new Promise(resolve => setTimeout(resolve, 5)); assert.ok(discoveryDone); }
  await fs.writeFile(path.join(root, "edited-after-discovery.txt"), "fresh at Return\n");
  let done;
  const settled = new Promise(resolve => { done = resolve; });
  const unsub = session.subscribe(event => { if (event.type === "agent_end") done(); });
  const submittedAt = performance.now(); mark("Return");
  mode.onInputCallback = text => { void session.prompt(text); };
  input("\r");
  if (immediate) {
   for (let i = 0; i < 5; i++) { mode.ui.requestRender(true); await new Promise(resolve => setTimeout(resolve, 15)); }
   assert.equal(providerAt, undefined, "provider waits for mandatory fresh capture");
   assert.ok(renders > rendersBefore, "TUI keeps rendering while preparation waits");
   releaseDiscovery();
  }
  await Promise.race([settled, new Promise((_, reject) => setTimeout(() => reject(new Error(`submit timed out: ${JSON.stringify(phases)}`)), 3000))]); unsub();
  assert.equal(discoveries, 1); assert.equal(captures, 1);
  const cp = session.sessionManager.getEntries().find(entry => entry.customType === "git-tree-checkpoint");
  const { execFileSync } = await import("node:child_process");
  assert.equal(execFileSync("git", ["show", `${cp.data.worktreeTree}:edited-after-discovery.txt`], { cwd: root, encoding: "utf8" }), "fresh at Return\n");
  assert.ok(providerAt > captureAt); assert.ok(responseAt - providerAt >= 30);
  console.log(`interactive ${immediate ? "immediate" : "prepared"}: Return→provider ${(providerAt - submittedAt).toFixed(1)}ms; capture→provider ${(providerAt - captureAt).toFixed(1)}ms; provider→response ${(responseAt - providerAt).toFixed(1)}ms; renders ${renders}`);
 } finally { releaseDiscovery(); mode.stop(); await host.dispose(); }
});
