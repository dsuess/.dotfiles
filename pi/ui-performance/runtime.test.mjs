import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { createPiJiti, piPackageRoot } from "../test-helpers.mjs";
import { createRepository } from "../agent/extensions/git-tree-checkpoints/test/fixtures.mjs";
const runtime = await import(pathToFileURL(path.join(piPackageRoot, "dist/index.js")));
const ai = await import(pathToFileURL(path.join(piPackageRoot, "node_modules/@earendil-works/pi-ai/dist/index.js")));
const jiti = await createPiJiti(import.meta.url);
const { createGitTreeCheckpointsExtension } = await jiti.import("../agent/extensions/git-tree-checkpoints/index.ts");
const { captureCheckpoint, findGitRepository } = await import("../agent/extensions/git-tree-checkpoints/git-checkpoints.js");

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
