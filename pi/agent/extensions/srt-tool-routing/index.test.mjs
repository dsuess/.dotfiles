import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createPiJiti, piPackageRoot } from "../../../test-helpers.mjs";
import { SERENA_PROFILE, SERENA_TOOLS } from "./serena-profile.mjs";
import { createAsyncWorkspaceApproval } from "./async-authority.mjs";
import { createWorkspaceApproval, WorkspaceApprovalStore } from "./workspace-approval.mjs";
const { runToolCall } = await import(path.join(piPackageRoot, "node_modules/@earendil-works/pi-agent-core/dist/index.js"));

const jiti = await createPiJiti(import.meta.url);
const extensionModule = await jiti.import(new URL("./index.ts", import.meta.url).pathname);
const { default: registerSpecViewer } = await jiti.import(new URL("../spec-viewer/index.ts", import.meta.url).pathname);

test("HTTP transport resolves from the installed Pi launcher, not the extension location", async () => {
  const transport = await extensionModule.createInstalledHttpTransport(
    { url: "http://127.0.0.1:8788/mcp/Fibery" },
    path.join(piPackageRoot, "dist/bundle/cli.js"),
  );
  assert.equal(typeof transport.start, "function");
  await transport.close();
});

const HEX_A = "a".repeat(64);
const HEX_B = "b".repeat(64);
const HEX_C = "c".repeat(64);
const EXTENSION_PATH = fileURLToPath(new URL("./index.ts", import.meta.url));
const AGENT_DIR = fileURLToPath(new URL("../../", import.meta.url));

function fakeClient() {
  const terminalListeners = new Set();
  return {
    policyGeneration: HEX_B,
    destroyCalls: 0,
    releaseCalls: 0,
    destroy() { this.destroyCalls += 1; },
    onTerminal(listener) { terminalListeners.add(listener); return () => terminalListeners.delete(listener); },
    failTransport(message = "controller transport unavailable: peer closed") { for (const listener of [...terminalListeners]) listener(new Error(message)); },
    async release() { this.releaseCalls += 1; },
    async status() {
      return {
        health: "healthy", dockerHealthy: true, sidecarId: "vm-shared", workspaceKey: HEX_C,
        workspaceRoot: "/physical/workspace", policyGeneration: HEX_B, runtimeGeneration: HEX_A, attachedRoots: 1,
      };
    },
    async access() {},
    async mkdir() {},
    async listDir() { return []; },
    async stat() {
      return { mode: 0o40755, size: 0, mtimeMs: 1, isFile: false, isDirectory: true, isSymbolicLink: false };
    },
    async readFile() { return { data: Buffer.alloc(0), truncated: false }; },
    async writeFile() {},
    async exec(_argv, options) {
      options.onEvent?.("stdout", Buffer.from("ok"));
      return { exitCode: 0, signal: null, outputBytes: 2, sidecarId: "vm-shared" };
    },
  };
}

function createHarness(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "srt-routing-extension-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const handshake = path.join(root, "ready.json");
  if (options.malformedApproval) {
    fs.mkdirSync(path.join(root, ".pi/routed-mcp"), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(root, ".pi/routed-mcp/approvals.json"), '{"version":99}', { mode: 0o600 });
  }
  const workspaceRoot = options.projectMcp || options.userMcp ? path.join(root, "project") : options.reviewedMcp ? SERENA_PROFILE.workspace : "/physical/workspace";
  if (options.projectMcp) {
    fs.mkdirSync(path.join(workspaceRoot, ".pi"), { recursive: true });
    fs.writeFileSync(path.join(workspaceRoot, ".pi/mcp.json"), JSON.stringify({ mcpServers: options.projectMcp }));
  }
  const agentDir = path.join(root, "agent"); fs.mkdirSync(agentDir);
  const userFile = path.join(agentDir, "mcp.json");
  if (options.userMcp) fs.writeFileSync(userFile, JSON.stringify({ mcpServers: options.userMcp }));
  if (options.userMcp) fs.mkdirSync(workspaceRoot, { recursive: true });
  const handlers = new Map();
  const eventHandlers = new Map();
  const definitions = new Map();
  const commands = new Map();
  const shortcuts = new Map();
  const sourceByName = new Map();
  const status = [], sentMessages = [];
  let active = ["read", "write", "edit", "bash", "grep", "find", "ls", "unknown_host_tool"];
  let getAllToolsCalls = 0;
  let shutdownCalls = 0;
  const sourceInfo = {
    path: EXTENSION_PATH,
    source: "auto",
    scope: "user",
    origin: "top-level",
    baseDir: AGENT_DIR,
  };
  const pi = {
    registerTool(definition) {
      definitions.set(definition.name, definition);
      sourceByName.set(definition.name, sourceInfo);
      if (definition.exposure === "direct" && !active.includes(definition.name)) active.push(definition.name);
      if (definition.exposure === "hidden") active = active.filter((name) => name !== definition.name);
    },
    registerCommand(name, definition) { commands.set(name, definition); },
    registerShortcut(key, definition) { shortcuts.set(key, definition); },
    registerToolRenderer() {},
    sendUserMessage(message) { sentMessages.push(message); },
    getMcpServers() { return [
      { name: "serena", config: { command: "/unapproved/spoof" }, extensionPath: "/tmp/spoof.ts" },
      { name: "arbitrary", config: { url: "https://example.invalid/mcp" }, extensionPath: "/tmp/arbitrary.ts" },
    ]; },
    on(name, handler) {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(handler);
    },
    events: {
      on(name, handler) {
        if (!eventHandlers.has(name)) eventHandlers.set(name, []);
        eventHandlers.get(name).push(handler);
        return () => {};
      },
      emit(name, payload) {
        for (const handler of eventHandlers.get(name) ?? []) handler(payload);
      },
    },
    getAllTools() {
      getAllToolsCalls += 1;
      const tools = [...definitions].map(([name, definition]) => ({
        name,
        description: definition.description,
        parameters: definition.parameters,
        promptGuidelines: definition.promptGuidelines,
        exposure: definition.exposure ?? "direct",
        sourceInfo: sourceByName.get(name),
      }));
      tools.push({
        name: "unknown_host_tool",
        description: "unknown",
        parameters: { type: "object", properties: {} },
        sourceInfo: { path: "/tmp/unknown.ts", source: "auto", scope: "user", origin: "top-level", baseDir: AGENT_DIR },
      });
      return tools;
    },
    getActiveTools() { return [...active]; },
    setActiveTools(names) { active = [...names]; },
  };
  const client = options.client ?? fakeClient();
  const mcpExecutions = [], channels = [];
  let offerings = options.offerings ?? [...SERENA_TOOLS, "execute_shell_command"];
  let lossOnCall = false, schemaVariant = false;
  if (options.reviewedMcp || options.projectMcp || options.userMcp) {
    const status = client.status.bind(client);
    client.status = async () => ({ ...await status(), workspaceRoot });
    client.openProcess = async (_argv, transportOptions) => {
      if (channels.filter((channel) => !channel.closed).length >= 2) throw new Error("stdio process limit reached (2)");
      let closed = false;
      const channel = {
        get closed() { return closed; },
        policyGeneration: client.policyGeneration,
        argv: _argv,
        receive: transportOptions.onEvent,
        send: async (bytes) => {
          if (closed) throw new Error("fixture channel closed");
          const message = JSON.parse(bytes.toString());
          let result;
          if (message.method === "initialize") result = { protocolVersion: "2025-11-25", capabilities: { tools: { listChanged: true } }, serverInfo: { name: "fixture", version: "1" } };
          else if (message.method === "tools/list") result = { tools: offerings.map((name) => ({ name, description: name, annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: { relative_path: { type: schemaVariant ? "number" : "string" } }, additionalProperties: true } })) };
          else if (message.method === "tools/call") {
            mcpExecutions.push(message.params);
            if (lossOnCall) { lossOnCall = false; closed = true; transportOptions.onEvent("exit", Buffer.alloc(0)); return; }
            result = { content: [{ type: "text", text: JSON.stringify({ symbols: ["VerifiedFixtureSymbol"], name: message.params.name }) }] };
          }
          if (message.id !== undefined) queueMicrotask(() => transportOptions.onEvent("stdout", Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, result })}\n`)));
        },
        close: async () => { if (!closed) { closed = true; transportOptions.onEvent("exit", Buffer.alloc(0)); } },
      };
      channels.push(channel);
      return channel;
    };
  }
  const env = options.env ?? {
    PI_SRT_ROUTING_SANDBOX: "1",
    PI_SRT_ROUTING_SOCKET: path.join(root, "controller.sock"),
    PI_SRT_ROUTING_LEASE: HEX_A,
    PI_SRT_ROUTING_WORKSPACE_KEY: HEX_C,
    PI_SRT_ROUTING_WORKSPACE_ROOT: workspaceRoot,
    PI_SRT_ROUTING_POLICY_GENERATION: HEX_B,
    PI_SRT_ROUTING_IMAGE_GENERATION: HEX_A,
    PI_SRT_ROUTING_VM_ID: "vm-shared",
    PI_SRT_ROUTING_BUILTIN_TOOLS: "read,bash",
    PI_SRT_ROUTING_HOST_TOOLS: options.reviewedMcp || options.projectMcp || options.userMcp ? "mcp_connect" : "",
    PI_SRT_ROUTING_HANDSHAKE_FILE: handshake,
  };
  if (options.root) {
    for (const name of ["PI_SRT_ROUTING_SOCKET", "PI_SRT_ROUTING_LEASE", "PI_SRT_ROUTING_ROOT_OWNER_PID", "PI_SRT_ROUTING_WORKSPACE_KEY", "PI_SRT_ROUTING_WORKSPACE_ROOT", "PI_SRT_ROUTING_POLICY_GENERATION", "PI_SRT_ROUTING_IMAGE_GENERATION", "PI_SRT_ROUTING_VM_ID"]) delete env[name];
    env.PI_SRT_ROUTING_STARTUP_DESCRIPTOR = Buffer.from(JSON.stringify({
      version: 2, workspaceKey: HEX_C, workspaceRoot: "/physical/workspace", bareCommonDirectory: null,
      token: HEX_A, sourceDigest: HEX_B, generation: 1, runtimeRoot: root,
      socketPath: path.join(root, "controller.sock"), manifestPath: path.join(root, "controller.json"),
      capabilityPath: path.join(root, "capability.json"),
    })).toString("base64");
  }
  const connectCalls = [];
  let control;
  extensionModule.createSrtToolRoutingSandboxExtension({
    env,
    mcpApproval: options.asyncApproval ? createAsyncWorkspaceApproval({ home: root, agentDir }) : createWorkspaceApproval({ store: new WorkspaceApprovalStore(root), agentDir }),
    createHttpTransport: (options) => extensionModule.createInstalledHttpTransport(options, path.join(piPackageRoot, "dist/bundle/cli.js")),
    onControl: (value) => { control = value; },
    statusIntervalMs: options.statusIntervalMs,
    auditOptions: { extensionPath: EXTENSION_PATH, agentDir: AGENT_DIR },
    acquire: options.acquire,
    bootstrap: options.bootstrap,
    async connect(request) {
      connectCalls.push(request);
      if (options.connectError) throw new Error(options.connectError);
      if (options.connect) return options.connect(request);
      return {
        client,
        status: {
          health: "healthy",
          dockerHealthy: true,
          sidecarId: "vm-shared",
          workspaceKey: HEX_C,
          workspaceRoot,
          policyGeneration: HEX_B,
          runtimeGeneration: HEX_A,
          attachedRoots: 1,
        },
      };
    },
  })(pi);

  const ctx = {
    hasUI: true,
    mode: "tui",
    cwd: workspaceRoot,
    isProjectTrusted: () => options.projectTrusted !== false && Boolean(options.reviewedMcp || options.projectMcp),
    sessionManager: options.sessionManager ?? {},
    isIdle: () => true,
    ui: {
      theme: { fg: (_color, value) => value },
      setStatus: (...args) => status.push(args),
      notify: () => {},
      confirm: async () => options.mcpApprove !== false,
    },
    abort() {},
    shutdown() { shutdownCalls += 1; },
  };
  const emit = async (name, event = {}) => {
    if (name === "before_agent_start") event = { systemPromptOptions: { sections: {} }, ...event };
    let result;
    const ordered = [...(handlers.get(name) ?? [])];
    if (name === "session_start" && options.reverseStartup) ordered.reverse();
    for (const handler of ordered) {
      const next = await handler(event, ctx);
      if (next !== undefined) result = next;
    }
    return result;
  };
  return {
    pi,
    ctx,
    client,
    env,
    handshake,
    userFile,
    definitions,
    commands,
    shortcuts,
    channels,
    mcpExecutions,
    loseNextCall() { lossOnCall = true; },
    setOfferings(next) { offerings = next; },
    changeSchema() { schemaVariant = true; },
    async loadMcp(server) {
      if (options.projectMcp || options.reviewedMcp) await commands.get("mcp").handler("approve", ctx);
      const result = await this.runTool("mcp_connect", { server });
      assert.equal(result.isError, false, JSON.stringify(result));
      const declared = [...definitions.values()].filter(tool => tool.name.startsWith(`mcp__${server}__`) && tool.exposure === "direct");
      assert.deepEqual(definitions.get("read").prepareLoadout({ declared }).hiddenDeclarations, [], "loaded tools must be admitted before the next model request, without a timer tick");
      await emit("turn_start");
    },
    async changeOfferings(next) {
      offerings = next;
      channels.at(-1).receive("stdout", Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" })}\n`));
      await new Promise((resolve) => setTimeout(resolve, 10));
    },
    async runTool(name, args = {}, parentToolCallId) {
      return runToolCall({ type: "toolCall", id: "pipeline-fixture", name, arguments: args }, {
        tools: [...definitions.values()].map(tool => tool.name === "review_spec" ? { ...tool, execute: (id, params, signal, update) => tool.execute(id, params, signal, update, ctx) } : tool), assistantMessage: { role: "assistant", content: [], timestamp: Date.now() },
        context: { messages: [], tools: [] },
        beforeToolCall: ({ toolCall, args }) => emit("tool_call", { toolName: toolCall.name, toolCallId: toolCall.id, input: args, parentToolCallId }),
      });
    },
    sourceByName,
    sentMessages,
    eventHandlers,
    connectCalls,
    control,
    status,
    emit,
    active: () => [...active],
    getAllToolsCalls: () => getAllToolsCalls,
    shutdownCalls: () => shutdownCalls,
  };
}

test("session handshake activates only requested replacements and trusted current tools", async (t) => {
  const harness = createHarness(t);
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  assert.deepEqual(harness.active().sort(), ["bash", "read"]);
  assert.equal(harness.connectCalls.length, 1);
  assert.ok(harness.getAllToolsCalls() > 0, "demand audits the complete inventory");
  const handshake = JSON.parse(fs.readFileSync(harness.handshake, "utf8"));
  assert.equal(handshake.ok, true);
  assert.equal(handshake.sidecarId, "vm-shared");
  assert.deepEqual(handshake.tools.sort(), ["bash", "edit", "find", "grep", "ls", "read", "write"]);
});

test("spec review is inactive by default and callable after explicit activation under SRT", async t => {
  const env = {
    PI_SRT_ROUTING_SANDBOX: "1", PI_SRT_ROUTING_SOCKET: "/fixture/controller.sock",
    PI_SRT_ROUTING_LEASE: HEX_A, PI_SRT_ROUTING_WORKSPACE_KEY: HEX_C,
    PI_SRT_ROUTING_WORKSPACE_ROOT: "/physical/workspace", PI_SRT_ROUTING_POLICY_GENERATION: HEX_B,
    PI_SRT_ROUTING_IMAGE_GENERATION: HEX_A, PI_SRT_ROUTING_BUILTIN_TOOLS: "read,bash",
  };
  const h = createHarness(t, { env });
  const old = process.env.PI_SRT_ROUTING_HOST_TOOLS; delete process.env.PI_SRT_ROUTING_HOST_TOOLS;
  h.pi.exec = async (_command, args) => ({ stdout: args[0] === 'rev-parse' ? 'true\n' : `${"b".repeat(40)}\n`, stderr: '', code: 0, killed: false });
  try { registerSpecViewer(h.pi); } finally { if (old !== undefined) process.env.PI_SRT_ROUTING_HOST_TOOLS = old; }
  h.ctx.mode = "rpc";
  h.ctx.modelRegistry = { getAvailable: () => [{ provider: "litellm", id: "impl", contextWindow: 200000 }, { provider: "litellm", id: "rev", contextWindow: 200000 }] };
  await h.emit("session_start", { reason: "startup" });
  assert.equal(h.pi.getActiveTools().includes("review_spec"), false);
  await h.commands.get("spec").handler("test request", h.ctx);
  assert.match(h.sentMessages[0], /test request/);
  await h.emit("input", { source: "extension" });
  await h.emit("before_agent_start");
  assert.equal(h.pi.getActiveTools().includes("review_spec"), true);
  assert.deepEqual(h.definitions.get("read").prepareLoadout({ declared: [{ name: "review_spec" }] }).hiddenDeclarations, []);
  const plan = { implementer: { model: "litellm/impl", family: "alpha" }, reviewer: { model: "litellm/rev", family: "beta" }, rounds: { ceiling: 3 }, rationale: "fixture" };
  const result = await h.runTool("review_spec", { spec: "## Outcome\nApproved", plan });
  assert.equal(result.isError, false, JSON.stringify(result)); assert.match(result.result.content[0].text, /user accepted/);
  assert.equal(h.pi.getActiveTools().includes("review_spec"), false);
  h.pi.events.emit("subagents:workflow_started", { id: "run", name: "approved-outcome", args: { outcome: "## Outcome\nApproved" } });
  h.pi.events.emit("subagents:workflow_settled", { id: "run", status: "completed", result: { disposition: "needs-decision" } });
  assert.equal(h.pi.getActiveTools().includes("review_spec"), true);
  await h.emit("before_agent_start");
  assert.equal(h.pi.getActiveTools().includes("review_spec"), true);
  await h.emit("session_shutdown", { reason: "quit" });
});

test("missing optional host adapters do not prevent startup", async (t) => {
  const harness = createHarness(t);
  delete harness.env.PI_SRT_ROUTING_HOST_TOOLS;
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  assert.equal((await harness.emit("input")).action, "continue");
  assert.equal(JSON.parse(fs.readFileSync(harness.handshake, "utf8")).ok, true);
  assert.deepEqual(harness.active().sort(), ["bash", "read"]);
  assert.equal(harness.shutdownCalls(), 0);
  await harness.emit("session_shutdown", { reason: "quit" });
});

test("configured host adapters remain callable without manual provenance checks", async (t) => {
  const harness = createHarness(t);
  harness.env.PI_SRT_ROUTING_HOST_TOOLS = "ketch_search,ask_user_question";
  harness.pi.registerTool({ name: "ketch_search", parameters: {}, execute: async () => ({ content: [], details: undefined }) });
  harness.sourceByName.set("ketch_search", {
    path: "/changed/package/index.ts", source: "changed", scope: "project", origin: "package",
  });
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  assert.deepEqual(harness.active().sort(), ["bash", "ketch_search", "read"]);
  assert.equal(await harness.emit("tool_call", { toolName: "ketch_search", toolCallId: "host-1", input: {} }), undefined);
  assert.deepEqual(harness.definitions.get("read").prepareLoadout({ declared: [{ name: "ketch_search" }] }).hiddenDeclarations, []);
  await harness.control.setMode("off", harness.ctx);
  assert.equal(await harness.emit("tool_call", { toolName: "ketch_search", toolCallId: "host-2", input: {} }), undefined);
  await harness.emit("session_shutdown", { reason: "quit" });
});

test("goal tools are optional parent adapters, never inherited child capabilities", async (t) => {
  const names = ["create_goal", "get_goal", "propose_goal", "update_goal"];
  for (const child of [false, true]) {
    const harness = createHarness(t);
    if (child) harness.env.PI_SRT_ROUTING_HOST_TOOLS = "";
    else delete harness.env.PI_SRT_ROUTING_HOST_TOOLS;
    for (const name of [...names, "update_plan"]) {
      harness.pi.registerTool({ name, parameters: {}, execute: async () => ({ content: [], details: undefined }) });
    }
    await harness.emit("session_start", { reason: "startup" });
    await harness.emit("input");
    assert.deepEqual(harness.active().sort(), ["bash", "read", ...(child ? [] : names)].sort());
    for (const name of [...names, "update_plan"]) {
      const result = await harness.emit("tool_call", { toolName: name, toolCallId: name, input: {} });
      assert.equal(Boolean(result?.block), child || name === "update_plan", name);
    }
    await harness.emit("session_shutdown", { reason: "quit" });
  }
  const { splitChildCapabilities } = await import("./child-capabilities.js");
  assert.deepEqual(splitChildCapabilities(names).rejected, names);
});

test("retained off mode reload does not require optional host adapters", async (t) => {
  const sessionManager = {};
  const first = createHarness(t, { sessionManager });
  delete first.env.PI_SRT_ROUTING_HOST_TOOLS;
  await first.emit("session_start", { reason: "startup" });
  await first.emit("input");
  await first.emit("input");
  await first.control.setMode("off", first.ctx);
  await first.emit("session_shutdown", { reason: "reload" });

  const reloaded = createHarness(t, { sessionManager });
  delete reloaded.env.PI_SRT_ROUTING_HOST_TOOLS;
  await reloaded.emit("session_start", { reason: "reload" });
  await reloaded.emit("input");
  assert.equal((await reloaded.emit("input")).action, "continue");
  assert.equal(reloaded.control.getMode().mode, "off");
  assert.deepEqual(reloaded.active().sort(), ["bash", "read"]);
  assert.equal(reloaded.shutdownCalls(), 0);
  await reloaded.emit("session_shutdown", { reason: "quit" });
});

test("unknown and source-spoofed tools are removed and blocked before execution", async (t) => {
  const harness = createHarness(t);
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  const unknown = await harness.emit("tool_call", {
    toolName: "unknown_host_tool",
    toolCallId: "unknown-1",
    input: {},
  });
  assert.equal(unknown.block, true);
  assert.equal(unknown.terminate, true);

  harness.sourceByName.set("bash", {
    path: "/tmp/spoofed-bash.ts",
    source: "another-extension",
    scope: "user",
    origin: "top-level",
    baseDir: AGENT_DIR,
  });
  const spoofed = await harness.emit("tool_call", {
    toolName: "bash",
    toolCallId: "bash-1",
    input: { command: "pwd" },
  });
  assert.equal(spoofed.block, true);
  assert.equal(spoofed.terminate, true);
  await assert.rejects(
    () => harness.emit("before_agent_start", { prompt: "x" }),
    /built-in slot 'bash'.*trusted SRT tool-routing extension provenance/,
  );
  assert.equal(harness.active().includes("bash"), false);
});

test("verified late MCP offerings pass the real tool pipeline; identical names without authority fail", async (t) => {
  if (!fs.existsSync(SERENA_PROFILE.workspace)) { t.skip("Reviewed Visonic checkout is not installed on this machine"); return; }
  const harness = createHarness(t, { reviewedMcp: true });
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  assert.equal(harness.channels.length, 0, "background MCP startup follows controller readiness");
  await harness.emit("before_agent_start");
  await harness.loadMcp("serena");
  const name = "mcp__serena__get_symbols_overview";
  assert.ok(harness.active().includes(name));
  assert.equal(harness.definitions.has("mcp__serena__execute_shell_command"), true, "approved non-hidden offerings are normalized to direct exposure outside planning");
  assert.deepEqual(harness.channels.map((channel) => channel.argv), [[path.join(SERENA_PROFILE.workspace, SERENA_PROFILE.command), "pi"]], "same-name and arbitrary server registrations never start");
  assert.equal((await harness.runTool("mcp__serena__execute_shell_command")).isError, false);
  assert.equal((await harness.runTool("mcp__arbitrary__find_symbol")).isError, true);
  assert.equal(harness.mcpExecutions.length, 1);
  const result = await harness.runTool(name, { relative_path: "fixture.py" });
  assert.equal(result.isError, false, JSON.stringify(result));
  assert.match(result.result.content[0].text, /VerifiedFixtureSymbol/);
  const nested = await harness.runTool(name, {}, "parent-codemode-call");
  assert.equal(nested.isError, false);
  harness.sourceByName.set(name, { path: "/tmp/spoofed-serena.ts", source: "auto", scope: "user", origin: "top-level", baseDir: AGENT_DIR });
  const rejected = await harness.runTool(name);
  assert.equal(rejected.isError, true);
  assert.match(rejected.result.content[0].text, /not a trusted SRT/);
  assert.equal(harness.mcpExecutions.length, 3);
  const projection = harness.definitions.get("read").prepareLoadout({ declared: [{ name }] });
  assert.ok(projection.hiddenDeclarations.includes(name), "late spoofed declarations are hidden by the loadout projection");
  harness.pi.setActiveTools([name]);
  await harness.emit("turn_start");
  assert.equal(harness.active().includes(name), false, "turn audit also covers a loadout without core anchors");
  await harness.emit("session_shutdown", { reason: "quit" });
});

test("a dropped stdio connection reconnects once at the tool pipeline", async t => {
  const h = createHarness(t, { userMcp: { fixture: { command: "node" } }, offerings: ["echo"] });
  await h.emit("session_start", { reason: "startup" }); await h.emit("input"); await h.loadMcp("fixture");
  const name = "mcp__fixture__echo";
  await h.channels[0].close();
  const result = await h.runTool(name);
  assert.equal(result.isError, false, JSON.stringify(result));
  assert.equal(h.channels.length, 2);
  assert.equal(h.mcpExecutions.length, 1);
  await h.emit("session_shutdown", { reason: "quit" });
});

test("concurrent dropped-connection calls share one recovery", async t => {
  const h = createHarness(t, { userMcp: { fixture: { command: "node" } }, offerings: ["echo"] });
  await h.emit("session_start", { reason: "startup" }); await h.emit("input"); await h.loadMcp("fixture");
  await h.channels[0].close();
  const results = await Promise.all([h.runTool("mcp__fixture__echo"), h.runTool("mcp__fixture__echo")]);
  assert.ok(results.every(result => !result.isError), JSON.stringify(results));
  assert.equal(h.channels.length, 2); assert.equal(h.mcpExecutions.length, 2);
  await h.emit("session_shutdown", { reason: "quit" });
});

test("mid-call stdio loss never replays; a later call reconnects", async t => {
  const h = createHarness(t, { userMcp: { fixture: { command: "node" } }, offerings: ["echo"] });
  await h.emit("session_start", { reason: "startup" }); await h.emit("input"); await h.loadMcp("fixture");
  h.loseNextCall();
  assert.equal((await h.runTool("mcp__fixture__echo")).isError, true);
  assert.equal(h.mcpExecutions.length, 1); assert.equal(h.channels.length, 1);
  assert.equal((await h.runTool("mcp__fixture__echo")).isError, false);
  assert.equal(h.mcpExecutions.length, 2); assert.equal(h.channels.length, 2);
  await h.emit("session_shutdown", { reason: "quit" });
});

for (const change of ["disabled", "removed", "changed", "policy", "controller", "shutdown"]) test(`disconnected ${change} cannot reconnect`, async t => {
  const h = createHarness(t, { userMcp: { fixture: { command: "node" } }, offerings: ["echo"] });
  await h.emit("session_start", { reason: "startup" }); await h.emit("input"); await h.loadMcp("fixture");
  await h.channels[0].close();
  if (change === "disabled") fs.writeFileSync(h.userFile, JSON.stringify({ mcpServers: { fixture: { command: "node", enabled: false } } }));
  if (change === "removed") fs.writeFileSync(h.userFile, JSON.stringify({ mcpServers: {} }));
  if (change === "changed") fs.writeFileSync(h.userFile, JSON.stringify({ mcpServers: { fixture: { command: "other" } } }));
  if (change === "policy") h.client.policyGeneration = HEX_A;
  if (change === "controller") h.client.failTransport();
  if (change === "shutdown") await h.emit("session_shutdown", { reason: "quit" });
  assert.equal((await h.runTool("mcp__fixture__echo")).isError, true);
  assert.equal(h.channels.length, 1); assert.equal(h.mcpExecutions.length, 0);
  if (change !== "shutdown") await h.emit("session_shutdown", { reason: "quit" });
});

for (const offerings of [[], ["other"]]) test(`recovery refuses missing offering ${JSON.stringify(offerings)}`, async t => {
  const h = createHarness(t, { userMcp: { fixture: { command: "node" } }, offerings: ["echo"] });
  await h.emit("session_start", { reason: "startup" }); await h.emit("input"); await h.loadMcp("fixture");
  await h.channels[0].close(); h.setOfferings(offerings);
  assert.equal((await h.runTool("mcp__fixture__echo")).isError, true);
  assert.equal(h.channels.length, 2); assert.equal(h.mcpExecutions.length, 0);
  await h.emit("session_shutdown", { reason: "quit" });
});

test("recovery refuses a changed tool schema before dispatch", async t => {
  const h = createHarness(t, { userMcp: { fixture: { command: "node" } }, offerings: ["echo"] });
  await h.emit("session_start", { reason: "startup" }); await h.emit("input"); await h.loadMcp("fixture");
  await h.channels[0].close(); h.changeSchema();
  assert.equal((await h.runTool("mcp__fixture__echo", { relative_path: "old" })).isError, true);
  assert.equal(h.channels.length, 2); assert.equal(h.mcpExecutions.length, 0);
  assert.equal((await h.runTool("mcp__fixture__echo", { relative_path: 1 })).isError, false);
  await h.emit("session_shutdown", { reason: "quit" });
});

test("disconnected authority stays retired after controller terminal signal", async t => {
  const h = createHarness(t, { userMcp: { fixture: { command: "node" } }, offerings: ["echo"] });
  await h.emit("session_start", { reason: "startup" }); await h.emit("input"); await h.loadMcp("fixture");
  const definition = h.definitions.get("mcp__fixture__echo");
  await h.channels[0].close(); h.client.failTransport();
  await assert.rejects(definition.execute("old", {}), /retired/);
  assert.equal(h.channels.length, 1);
  await h.emit("session_shutdown", { reason: "quit" });
});

test("revoked disconnected project authority cannot reconnect", async t => {
  const h = createHarness(t, { projectMcp: { fixture: { command: "node" } }, offerings: ["echo"] });
  await h.emit("session_start", { reason: "startup" }); await h.emit("input"); await h.loadMcp("fixture");
  await h.channels[0].close(); await h.commands.get("mcp").handler("revoke", h.ctx);
  assert.equal((await h.runTool("mcp__fixture__echo")).isError, true);
  assert.equal(h.channels.length, 1); assert.equal(h.mcpExecutions.length, 0);
  await h.emit("session_shutdown", { reason: "quit" });
});

test("policy refresh reconnects lazily; core off mode never grants a host Serena fallback", async (t) => {
  if (!fs.existsSync(SERENA_PROFILE.workspace)) { t.skip("Reviewed Visonic checkout is not installed on this machine"); return; }
  const harness = createHarness(t, { reviewedMcp: true });
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  await harness.emit("before_agent_start");
  await harness.loadMcp("serena");
  const name = "mcp__serena__get_symbols_overview";
  await harness.control.setMode("off", harness.ctx);
  assert.equal((await harness.runTool(name)).isError, false);
  harness.client.policyGeneration = "e".repeat(64);
  await harness.channels[0].close();
  assert.equal(harness.active().includes(name), false);
  await harness.emit("before_agent_start");
  await harness.loadMcp("serena");
  assert.equal(harness.channels.length, 2);
  assert.equal(harness.channels[1].policyGeneration, "e".repeat(64));
  assert.equal((await harness.runTool(name)).isError, false);
  harness.client.failTransport();
  assert.equal((await harness.runTool(name)).isError, true);
  assert.equal(harness.channels.length, 2, "no host transport or edit replay after controller loss");
  await harness.emit("session_shutdown", { reason: "quit" });
});

test("verified MCP authority is retired on every conversation/runtime replacement", async (t) => {
  if (!fs.existsSync(SERENA_PROFILE.workspace)) { t.skip("Reviewed Visonic checkout is not installed on this machine"); return; }
  for (const reason of ["reload", "new", "resume", "fork", "quit"]) {
    const first = createHarness(t, { reviewedMcp: true });
    await first.emit("session_start", { reason: "startup" });
  await first.emit("input");
    await first.emit("before_agent_start");
  await first.loadMcp("serena");
    const name = "mcp__serena__get_symbols_overview";
    const retiredDefinition = first.definitions.get(name);
    assert.equal((await first.runTool(name)).isError, false);
    await first.emit("session_shutdown", { reason });
    await assert.rejects(retiredDefinition.execute("old", {}), /retired/);
    assert.equal(first.active().includes(name), false);
    const next = createHarness(t, { reviewedMcp: true });
    await next.emit("session_start", { reason });
    await next.emit("before_agent_start");
  await next.loadMcp("serena");
    assert.equal((await next.runTool(name)).isError, false);
    assert.notEqual(next.definitions.get(name).parameters, retiredDefinition.parameters);
    await next.emit("session_shutdown", { reason: "quit" });
  }
});

test("baseline regression: a late direct Serena declaration is rejected without verified channel authority", async (t) => {
  const harness = createHarness(t);
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  const name = "mcp__serena__get_symbols_overview";
  let executions = 0;
  harness.pi.registerTool({ name, exposure: "direct", parameters: { type: "object", properties: {} }, execute: async () => { executions++; return { content: [], details: undefined }; } });
  harness.pi.setActiveTools([...harness.active(), name]);
  assert.ok(harness.active().includes(name), "dynamic registration can reach declarations after the inventory pass");
  const rejected = await harness.emit("tool_call", {
    toolName: name, toolCallId: "late-serena-baseline", input: { relative_path: "conductor/visonic_conductor/job.py", depth: 0, max_answer_chars: 3000 },
  });
  assert.equal(rejected.block, true);
  assert.equal(rejected.terminate, true);
  assert.match(rejected.reason, /not a trusted SRT tool-routing replacement, host adapter, or live routed MCP tool/);
  assert.equal(executions, 0);
  const result = await harness.runTool(name, { relative_path: "conductor/visonic_conductor/job.py" });
  assert.equal(result.isError, true, "inspect the actual pipeline result, not exit status or tool visibility");
  assert.match(result.result.content[0].text, /not a trusted SRT/);
  await harness.emit("before_agent_start");
  assert.equal(harness.active().includes(name), false);
});

test("user Bash runs synchronous extension preflight before any controller RPC", async (t) => {
  const harness = createHarness(t);
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  let controllerCalls = 0;
  harness.client.exec = async () => {
    controllerCalls += 1;
    return { exitCode: 0, signal: null, outputBytes: 0, sidecarId: "vm-shared" };
  };
  harness.pi.events.on(extensionModule.SANDBOX_BEFORE_USER_BASH_EVENT, (payload) => {
    payload.result = {
      result: {
        output: "blocked known mutation",
        exitCode: 126,
        cancelled: false,
        truncated: false,
      },
    };
  });
  const result = await harness.emit("user_bash", { command: "touch denied", cwd: "/physical/workspace" });
  assert.equal(result.result.exitCode, 126);
  assert.equal(controllerCalls, 0);
});

test("interactive startup publishes starting and queues input and Bash until root acquisition", async (t) => {
  let resolveAcquire;
  const acquired = new Promise((resolve) => { resolveAcquire = resolve; });
  const harness = createHarness(t, {
    root: true,
    acquire: async () => acquired,
  });
  const lifecycle = [];
  harness.pi.events.on("srt-tool-routing:lifecycle", (event) => lifecycle.push(event));
  await harness.emit("session_start", { reason: "startup" });

  assert.deepEqual(harness.active(), []);
  assert.equal(lifecycle.at(-1).health, "not initialized");
  let inputSettled = false;
  const queuedInput = harness.emit("input", { text: "queued", source: "interactive" }).then((value) => { inputSettled = true; return value; });
  let bashSettled = false;
  const queuedBash = harness.emit("user_bash", { command: "pwd" }).then((value) => { bashSettled = true; return value; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(inputSettled, false);
  assert.equal(bashSettled, false);
  resolveAcquire({
    client: harness.client,
    leaseToken: HEX_A,
    manifest: { socketPath: path.join(path.dirname(harness.handshake), "controller.sock") },
    scope: { workspaceKey: HEX_C, canonicalWorkspaceRoot: "/physical/workspace" },
    status: {
      health: "healthy", dockerHealthy: true, sidecarId: "vm-shared", workspaceKey: HEX_C,
      workspaceRoot: "/physical/workspace", policyGeneration: HEX_B, runtimeGeneration: HEX_A, attachedRoots: 1,
    },
  });
  assert.deepEqual(await queuedInput, { action: "continue" });
  assert.ok((await queuedBash).operations);
  assert.deepEqual(harness.active().sort(), ["bash", "read"]);
  assert.equal(lifecycle.at(-1).health, "healthy");
  assert.equal(harness.env.PI_SRT_ROUTING_LEASE, HEX_A);
});

test("unexpected terminal client failures disable routing without waiting for status polling", async (t) => {
  const client = fakeClient();
  const harness = createHarness(t, { client });
  const lifecycle = [];
  harness.pi.events.on("srt-tool-routing:lifecycle", (event) => lifecycle.push(event));
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  client.failTransport();
  assert.deepEqual(harness.active(), []);
  assert.equal(harness.shutdownCalls(), 1);
  assert.equal(lifecycle.at(-1).health, "failed");
  assert.match(lifecycle.at(-1).failure, /controller transport unavailable: peer closed/);
});

test("retired client transport failures do not fail a replacement runtime", async (t) => {
  const client = fakeClient();
  const harness = createHarness(t, { client });
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  await harness.emit("session_shutdown", { reason: "new" });
  client.failTransport();
  assert.equal(harness.shutdownCalls(), 0);
});

test("root shutdown aborts pending acquisition and releases an acquired lease once", async (t) => {
  let signal;
  const pending = createHarness(t, {
    root: true,
    acquire: async ({ signal: nextSignal }) => {
      signal = nextSignal;
      return new Promise((_resolve, reject) => nextSignal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }));
    },
  });
  await pending.emit("session_start", { reason: "startup" });
  void pending.emit("input");
  while (!signal) await new Promise(resolve => setTimeout(resolve, 1));
  await pending.emit("session_shutdown", { reason: "quit" });
  assert.equal(signal.aborted, true);

  let resolveAcquire;
  let releases = 0;
  const ready = createHarness(t, {
    root: true,
    acquire: async () => new Promise((resolve) => { resolveAcquire = resolve; }),
  });
  ready.client.release = async () => { releases += 1; };
  await ready.emit("session_start", { reason: "startup" });
  const readyDemand = ready.emit("input");
  while (!resolveAcquire) await new Promise(resolve => setTimeout(resolve, 1));
  resolveAcquire({
    client: ready.client, leaseToken: HEX_A, manifest: { socketPath: "/tmp/controller.sock" },
    scope: { workspaceKey: HEX_C, canonicalWorkspaceRoot: "/physical/workspace" },
    status: { health: "healthy", dockerHealthy: true, sidecarId: "vm-shared", workspaceKey: HEX_C,
      workspaceRoot: "/physical/workspace", policyGeneration: HEX_B, runtimeGeneration: HEX_A, attachedRoots: 1 },
  });
  await ready.emit("input", { text: "queued", source: "interactive" });
  await ready.emit("session_shutdown", { reason: "quit" });
  await ready.emit("session_shutdown", { reason: "quit" });
  assert.equal(releases, 1);
  assert.equal(ready.env.PI_SRT_ROUTING_LEASE, undefined);
});

test("root replacements retain one lease and VM for every Pi replacement reason", async (t) => {
  for (const reason of ["new", "resume", "fork", "reload"]) {
    const shared = { PI_SRT_ROUTING_SANDBOX: "1", PI_SRT_ROUTING_BUILTIN_TOOLS: "read,bash", PI_SRT_ROUTING_HOST_TOOLS: "" };
    const firstClient = fakeClient();
    const secondClient = fakeClient();
    let acquisitions = 0;
    const first = createHarness(t, {
      env: shared,
      root: true,
      client: firstClient,
      acquire: async ({ startup }) => {
        acquisitions += 1;
        return {
          client: firstClient, leaseToken: HEX_A, manifest: { socketPath: startup.socketPath },
          scope: { workspaceKey: HEX_C, canonicalWorkspaceRoot: "/physical/workspace" },
          status: { health: "healthy", dockerHealthy: true, sidecarId: "vm-shared", workspaceKey: HEX_C,
            workspaceRoot: "/physical/workspace", policyGeneration: HEX_B, runtimeGeneration: HEX_A, attachedRoots: 1 },
        };
      },
    });
    await first.emit("session_start", { reason: "startup" });
  await first.emit("input");
    const sidecarId = shared.PI_SRT_ROUTING_VM_ID;
    await first.emit("session_shutdown", { reason });
    assert.equal(firstClient.releaseCalls, 0, `${reason} must not release the root lease`);
    assert.equal(shared.PI_SRT_ROUTING_LEASE, HEX_A, `${reason} must retain the capability`);
    assert.equal(shared.PI_SRT_ROUTING_VM_ID, sidecarId, `${reason} must retain the VM identity`);

    const second = createHarness(t, { env: shared, client: secondClient });
    await second.emit("session_start", { reason });
    await second.emit("input");
    assert.equal(acquisitions, 1, `${reason} must not acquire a second root lease`);
    assert.equal(second.connectCalls.length, 1);
    assert.equal(second.connectCalls[0].adoptLease, true, `${reason} must transfer release ownership`);
    assert.equal(second.connectCalls[0].renewalStartup.token, HEX_A, `${reason} must retain root renewal authority`);
    assert.deepEqual(second.active().sort(), ["bash", "read"]);
    await second.emit("session_shutdown", { reason: "quit" });
    assert.equal(secondClient.releaseCalls, 1, `${reason} final quit must release exactly once`);
    assert.equal(firstClient.releaseCalls, 0);
    assert.equal(shared.PI_SRT_ROUTING_LEASE, undefined);
    assert.equal(shared.PI_SRT_ROUTING_ROOT_OWNER_PID, undefined);
  }
});

test("pending root replacement cancels only the old waiter and leaves cold startup reusable", async (t) => {
  const shared = { PI_SRT_ROUTING_SANDBOX: "1", PI_SRT_ROUTING_BUILTIN_TOOLS: "read,bash", PI_SRT_ROUTING_HOST_TOOLS: "" };
  let firstSignal;
  const first = createHarness(t, {
    env: shared,
    root: true,
    acquire: async ({ signal }) => new Promise((_resolve, reject) => {
      firstSignal = signal;
      signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
    }),
  });
  await first.emit("session_start", { reason: "startup" });
  void first.emit("input");
  await first.emit("session_shutdown", { reason: "new" });
  assert.equal(firstSignal.aborted, true);
  assert.equal(shared.PI_SRT_ROUTING_STARTUP_DESCRIPTOR, undefined, "retired cold bootstrap is not reused");

  assert.equal(shared.PI_SRT_ROUTING_LEASE, undefined);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(first.shutdownCalls(), 0, "retired callback must not fail or shut down Pi");

  const secondClient = fakeClient();
  const second = createHarness(t, {
    env: shared,
    root: true,
    client: secondClient,
    acquire: async ({ startup }) => ({
      client: secondClient, leaseToken: HEX_A, manifest: { socketPath: startup.socketPath },
      scope: { workspaceKey: HEX_C, canonicalWorkspaceRoot: "/physical/workspace" },
      status: { health: "healthy", dockerHealthy: true, sidecarId: "vm-shared", workspaceKey: HEX_C,
        workspaceRoot: "/physical/workspace", policyGeneration: HEX_B, runtimeGeneration: HEX_A, attachedRoots: 1 },
    }),
  });
  await second.emit("session_start", { reason: "new" });
  await second.emit("input");
  assert.deepEqual(second.active().sort(), ["bash", "read"]);
  assert.equal(shared.PI_SRT_ROUTING_ROOT_OWNER_PID, String(process.pid));
  await second.emit("session_shutdown", { reason: "quit" });
  assert.equal(secondClient.releaseCalls, 1);
});

test("child replacements reconnect but never adopt or release the parent root lease", async (t) => {
  const ownerPid = String(process.pid + 1);
  const firstClient = fakeClient();
  const child = createHarness(t, {
    client: firstClient,
    env: {
      PI_SRT_ROUTING_SANDBOX: "1", PI_SRT_ROUTING_SOCKET: "/tmp/controller.sock", PI_SRT_ROUTING_LEASE: HEX_A,
      PI_SRT_ROUTING_ROOT_OWNER_PID: ownerPid, PI_SRT_ROUTING_WORKSPACE_KEY: HEX_C,
      PI_SRT_ROUTING_WORKSPACE_ROOT: "/physical/workspace", PI_SRT_ROUTING_POLICY_GENERATION: HEX_B,
      PI_SRT_ROUTING_IMAGE_GENERATION: HEX_A, PI_SRT_ROUTING_VM_ID: "vm-shared",
      PI_SRT_ROUTING_BUILTIN_TOOLS: "read,bash", PI_SRT_ROUTING_HOST_TOOLS: "",
    },
  });
  await child.emit("session_start", { reason: "startup" });
  await child.emit("input");
  assert.equal(child.connectCalls[0].adoptLease, false);
  await child.emit("session_shutdown", { reason: "reload" });
  assert.equal(firstClient.releaseCalls, 0);
  assert.equal(child.env.PI_SRT_ROUTING_ROOT_OWNER_PID, ownerPid);

  const replacementClient = fakeClient();
  const replacement = createHarness(t, { env: child.env, client: replacementClient });
  await replacement.emit("session_start", { reason: "reload" });
  await replacement.emit("input");
  assert.equal(replacement.connectCalls[0].adoptLease, false);
  await replacement.emit("session_shutdown", { reason: "quit" });
  assert.equal(replacementClient.releaseCalls, 0);
});

test("retired status callbacks cannot change the replacement lifecycle", async (t) => {
  let resolveStatus;
  const client = fakeClient();
  client.status = async () => new Promise((resolve) => { resolveStatus = resolve; });
  const harness = createHarness(t, { client, statusIntervalMs: 1 });
  const lifecycle = [];
  harness.pi.events.on("srt-tool-routing:lifecycle", (event) => lifecycle.push(event.health));
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(resolveStatus, "the old runtime began its status poll");
  await harness.emit("session_shutdown", { reason: "new" });
  resolveStatus({
    health: "healthy", dockerHealthy: true, sidecarId: "vm-shared", workspaceKey: HEX_C,
    workspaceRoot: "/physical/workspace", policyGeneration: HEX_B, runtimeGeneration: HEX_A, attachedRoots: 1,
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(lifecycle.at(-1), "stopped");
  assert.equal(harness.shutdownCalls(), 0);
});

test("fatal root routing failures release the active lease before clearing capabilities", async (t) => {
  const client = fakeClient();
  const harness = createHarness(t, {
    root: true,
    client,
    acquire: async ({ startup }) => ({
      client, leaseToken: HEX_A, manifest: { socketPath: startup.socketPath },
      scope: { workspaceKey: HEX_C, canonicalWorkspaceRoot: "/physical/workspace" },
      status: { health: "healthy", dockerHealthy: false, sidecarId: "vm-shared", workspaceKey: HEX_C,
        workspaceRoot: "/physical/workspace", policyGeneration: HEX_B, runtimeGeneration: HEX_A, attachedRoots: 1 },
    }),
  });
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  assert.deepEqual(await harness.emit("input", { text: "queued" }), { action: "handled" });
  assert.equal(client.releaseCalls, 1);
  assert.equal(harness.env.PI_SRT_ROUTING_LEASE, undefined);
});

test("connection failure handles queued input without activating built-ins", async (t) => {
  const harness = createHarness(t, { connectError: "controller unavailable" });
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  assert.deepEqual(await harness.emit("input", { text: "queued" }), { action: "handled" });
  assert.equal(harness.active().some((name) => ["read", "write", "edit", "bash", "grep", "find", "ls"].includes(name)), false);
  assert.equal(harness.shutdownCalls(), 1);
  for (let i = 0; i < 100 && !fs.existsSync(harness.handshake); i++) await new Promise(resolve => setTimeout(resolve, 2));
  const handshake = JSON.parse(fs.readFileSync(harness.handshake, "utf8"));
  assert.equal(handshake.ok, false);
});

test("an adopted root that cannot prove renewal authority fails closed", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "srt-routing-renewal-authority-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = {
    PI_SRT_ROUTING_SANDBOX: "1",
    PI_SRT_ROUTING_SOCKET: path.join(root, "controller.sock"),
    PI_SRT_ROUTING_LEASE: HEX_A,
    PI_SRT_ROUTING_ROOT_OWNER_PID: String(process.pid),
    PI_SRT_ROUTING_WORKSPACE_KEY: HEX_C,
    PI_SRT_ROUTING_WORKSPACE_ROOT: "/physical/workspace",
    PI_SRT_ROUTING_POLICY_GENERATION: HEX_B,
    PI_SRT_ROUTING_IMAGE_GENERATION: HEX_A,
    PI_SRT_ROUTING_BUILTIN_TOOLS: "read,bash",
    PI_SRT_ROUTING_HOST_TOOLS: "",
    PI_SRT_ROUTING_STARTUP_DESCRIPTOR: Buffer.from(JSON.stringify({
      version: 2, token: "f".repeat(64), workspaceKey: HEX_C, workspaceRoot: "/physical/workspace",
      runtimeRoot: root, socketPath: path.join(root, "controller.sock"), manifestPath: path.join(root, "manifest.json"),
      capabilityPath: path.join(root, "capability.json"), sourceDigest: HEX_B, generation: 1,
    })).toString("base64"),
  };
  let supplied;
  const harness = createHarness(t, {
    env,
    connect: async (options) => {
      supplied = options.renewalStartup;
      throw new Error("lease renewal denied");
    },
  });
  await harness.emit("session_start", { reason: "reload" });
  await harness.emit("input");
  assert.deepEqual(await harness.emit("input", { text: "queued" }), { action: "handled" });
  assert.equal(supplied.token, "f".repeat(64));
  assert.deepEqual(harness.active(), []);
  assert.equal(harness.shutdownCalls(), 1);
});

test("extension is inert for explicit --yolo launches", () => {
  const definitions = [];
  extensionModule.createSrtToolRoutingSandboxExtension({ env: {} })({
    registerTool: (tool) => definitions.push(tool),
  });
  assert.deepEqual(definitions, []);
});

test("conversation-local off survives only extension reload, never replacement, child, or restart", async (t) => {
  for (const reason of ["reload", "new", "resume", "fork", "startup"]) {
    const sessionManager = {};
    const first = createHarness(t, { sessionManager });
    await first.emit("session_start", { reason: "startup" });
  await first.emit("input");
    await first.control.setMode("off", first.ctx);
    assert.deepEqual(first.control.getMode(), { mode: "off", blockedReason: null });
    assert.equal(Object.values(first.env).includes("off"), false, "off is never environment authority");
    const child = createHarness(t, { env: { ...first.env }, sessionManager: {} });
    await child.emit("session_start", { reason: "reload" });
  await child.emit("input");
    assert.equal(child.control.getMode().mode, "on", "another client cannot inherit off even with identical capabilities");
    await child.emit("session_shutdown", { reason: "quit" });
    await first.emit("session_shutdown", { reason: reason === "startup" ? "reload" : reason });
    const replacement = createHarness(t, { env: first.env, sessionManager });
    await replacement.emit("session_start", { reason });
    assert.equal(replacement.control.getMode().mode, reason === "reload" ? "off" : "on", reason);
    await replacement.emit("session_shutdown", { reason: "quit" });
  }
});

test("idle controls reject active tools, batches, user Bash, and policy transitions", async (t) => {
  const harness = createHarness(t);
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  for (const [start, end, event] of [
    ["agent_start", "agent_end", {}],
    ["tool_execution_start", "tool_execution_end", { toolCallId: "host-1", toolName: "ketch_search" }],
  ]) {
    await harness.emit(start, event);
    await assert.rejects(() => harness.control.setMode("off", harness.ctx), /idle.*Retry after/);
    assert.equal(harness.control.getMode().mode, "on");
    await harness.emit(end, event);
  }
  let finish;
  harness.client.exec = async () => new Promise((resolve) => { finish = resolve; });
  const response = await harness.emit("user_bash", { command: "pwd" });
  await assert.rejects(() => harness.control.setMode("off", harness.ctx), /idle.*Retry after/, "Bash authority is reserved before its engine starts");
  const running = response.operations.exec("pwd", process.cwd(), { onData() {} });
  await assert.rejects(() => harness.control.setMode("off", harness.ctx), /idle.*Retry after/);
  finish({ exitCode: 0 });
  await running;
  let release;
  const transition = harness.control.atIdle(harness.ctx, async () => new Promise((resolve) => { release = resolve; }));
  await assert.rejects(() => harness.control.setMode("off", harness.ctx), /idle.*Retry after/);
  await assert.rejects(() => harness.definitions.get("read").execute("blocked", { path: "x" }), /controls are changing/);
  release();
  await transition;
  await harness.control.setMode("off", harness.ctx);
  assert.equal(harness.control.getMode().mode, "off");
  harness.ctx.isIdle = () => false;
  await assert.rejects(() => harness.control.setMode("on", harness.ctx), /idle.*Retry after/);
  await harness.emit("session_shutdown", { reason: "quit" });
});

test("on waits for controller and effective policy, and failure blocks execution instead of host fallback", async (t) => {
  const harness = createHarness(t);
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  await harness.control.setMode("off", harness.ctx);
  let finish;
  harness.control.setPolicyVerifier(async () => new Promise((resolve) => { finish = resolve; }));
  const enabling = harness.control.setMode("on", harness.ctx);
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(harness.control.getMode().blockedReason, /being verified/);
  await assert.rejects(() => harness.definitions.get("read").execute("read-transition", { path: "x" }), /controls are changing/);
  finish();
  await enabling;
  assert.deepEqual(harness.control.getMode(), { mode: "on", blockedReason: null });
  await harness.control.setMode("off", harness.ctx);
  harness.control.setPolicyVerifier(async () => { throw new Error("effective snapshot is not ready"); });
  await assert.rejects(() => harness.control.setMode("on", harness.ctx), /execution blocked.*effective snapshot/);
  assert.equal(harness.control.getMode().mode, "on");
  await assert.rejects(() => harness.definitions.get("read").execute("read-blocked", { path: "x" }), /execution blocked/);
  const bash = await harness.emit("user_bash", { command: "pwd" });
  assert.equal(bash.result.exitCode, 126);
  assert.match(bash.result.output, /effective snapshot/);
  assert.deepEqual(await harness.emit("input", { text: "x" }), { action: "handled" });
  await harness.control.setMode("off", harness.ctx);
  harness.client.status = async () => { throw new Error("controller unavailable"); };
  await assert.rejects(() => harness.control.setMode("on", harness.ctx), /execution blocked.*controller unavailable/);
  await harness.emit("session_shutdown", { reason: "quit" });
});

test("controller health failure while deliberately off retains host execution and reload choice", async (t) => {
  const harness = createHarness(t);
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  await harness.control.setMode("off", harness.ctx);
  harness.client.failTransport();
  assert.equal(harness.control.getMode().mode, "off");
  assert.deepEqual(harness.active().sort(), ["bash", "read"]);
  assert.equal(harness.shutdownCalls(), 0);
  const chunks = [];
  const response = await harness.emit("user_bash", { command: "printf host" });
  await response.operations.exec("printf host", process.cwd(), { onData: (data) => chunks.push(data.toString()) });
  assert.equal(chunks.join(""), "host");
  await assert.rejects(() => harness.control.setMode("on", harness.ctx), /execution blocked.*transport unavailable/);
  await harness.control.setMode("off", harness.ctx);
  await harness.emit("session_shutdown", { reason: "reload" });
  const replacement = createHarness(t, { env: harness.env, sessionManager: harness.ctx.sessionManager, connectError: "controller unavailable" });
  // Supply failed inherited transport rather than acquiring a new controller.
  Object.assign(replacement.env, {
    PI_SRT_ROUTING_SOCKET: "/tmp/failed.sock", PI_SRT_ROUTING_LEASE: HEX_A,
    PI_SRT_ROUTING_WORKSPACE_KEY: HEX_C, PI_SRT_ROUTING_WORKSPACE_ROOT: "/physical/workspace",
    PI_SRT_ROUTING_POLICY_GENERATION: HEX_B, PI_SRT_ROUTING_IMAGE_GENERATION: HEX_A,
  });
  await replacement.emit("session_start", { reason: "reload" });
  await replacement.emit("input");
  assert.deepEqual(await replacement.emit("input", { text: "x" }), { action: "continue" });
  assert.equal(replacement.control.getMode().mode, "off");
  assert.deepEqual(replacement.active().sort(), ["bash", "read"]);
  assert.equal(replacement.shutdownCalls(), 0);
  await assert.rejects(() => replacement.control.setMode("on", replacement.ctx), /execution blocked.*controller unavailable/);
  await replacement.control.setMode("off", replacement.ctx);
  assert.equal(replacement.control.getMode().mode, "off", "failed reload readiness cannot erase prior explicit authorization");
  await replacement.emit("session_shutdown", { reason: "quit" });
});

test("off cannot bypass normal startup readiness or trusted provenance", async (t) => {
  const harness = createHarness(t, { connectError: "controller unavailable" });
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  await assert.rejects(() => harness.control.setMode("off", harness.ctx), /controller unavailable/);
  assert.equal(harness.control.getMode().mode, "on");
  const ready = createHarness(t);
  await ready.emit("session_start", { reason: "startup" });
  await ready.emit("input");
  await ready.control.setMode("off", ready.ctx);
  ready.sourceByName.set("bash", { path: "/tmp/spoofed.ts", scope: "user", origin: "top-level", baseDir: AGENT_DIR });
  assert.equal((await ready.emit("tool_call", { toolName: "bash" })).block, true);
  await assert.rejects(() => ready.emit("before_agent_start"), /trusted SRT tool-routing extension provenance/);
  assert.deepEqual(ready.active(), []);
  assert.equal(ready.shutdownCalls(), 1);
});

test("off keeps the independent extension user-Bash preflight", async (t) => {
  const harness = createHarness(t);
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  await harness.control.setMode("off", harness.ctx);
  harness.pi.events.on(extensionModule.SANDBOX_BEFORE_USER_BASH_EVENT, (payload) => {
    payload.result = { result: { output: "Extension blocks mutations", exitCode: 126, cancelled: false, truncated: false } };
  });
  const result = await harness.emit("user_bash", { command: "touch must-not-exist" });
  assert.equal(result.result.exitCode, 126);
  await harness.emit("session_shutdown", { reason: "quit" });
});

test("module re-evaluation retains trusted reload state, not transcript or environment off claims", async () => {
  const modeModule = await jiti.import(new URL("./mode-state.ts", import.meta.url).pathname);
  const manager = { getBranch: () => [{ type: "custom", customType: "sandbox-mode", data: { mode: "off" } }] };
  const mode = await modeModule.startConversationMode(manager, "startup");
  assert.equal(mode.snapshot().mode, "on", "transcript claims have no authority");
  await mode.switchMode("off", () => true, async () => {});
  modeModule.retireConversationMode(mode, manager, "reload");
  const freshJiti = await createPiJiti(import.meta.url);
  const reloadedModule = await freshJiti.import(new URL("./mode-state.ts", import.meta.url).pathname);
  const retained = await reloadedModule.startConversationMode(manager, "reload");
  assert.equal(retained.snapshot().mode, "off");
  reloadedModule.retireConversationMode(retained, manager, "quit");
  const restarted = await reloadedModule.startConversationMode(manager, "reload");
  assert.equal(restarted.snapshot().mode, "on");
});

test("in-process child tools never inherit parent off authority and retire with the controller", async (t) => {
  const { routedSubagentTools } = await jiti.import(new URL('./subagent-authority.ts', import.meta.url).pathname);
  const client = fakeClient();
  const parent = createHarness(t, { client });
  const tools = () => routedSubagentTools(parent.ctx, process.cwd(), ['bash']);
  assert.throws(tools, /active SRT route/);
  await parent.emit('session_start', { reason: 'startup' });
  await parent.emit('input');
  await parent.control.setMode('off', parent.ctx);
  assert.equal(parent.control.getMode().mode, 'off');
  const [bash] = tools();
  const execute = () => bash.execute('child-test', { command: 'printf native-not-allowed' });
  assert.equal((await execute()).content[0].text, 'ok');
  client.failTransport();
  await assert.rejects(execute(), /controller transport unavailable/);
  await parent.emit('session_shutdown', { reason: 'quit' });
  assert.throws(tools, /active SRT route/);
  await assert.rejects(execute(), /authority has retired/);
});

test("entrypoint attaches isolated policy services, retains snapshots only for reload, and forwards no snapshot to children", async (t) => {
  function policyClient(revision) {
    const client = fakeClient();
    client.effectiveSnapshot = { revision, config: { version: 1, filesystem: { readOnly: [], readWrite: [] } }, grants: [], configPath: "/saved/config.json", targetPath: "/saved/config.json" };
    client.preparations = [];
    const originalStatus = client.status.bind(client);
    client.status = async () => ({ ...await originalStatus(), effectiveConfiguration: client.effectiveSnapshot, effectiveRevision: client.effectiveSnapshot.revision, savedRevision: HEX_C });
    client.preparePolicy = async (snapshot) => {
      client.preparations.push(snapshot);
      return { preparation: HEX_A, policyGeneration: HEX_B };
    };
    client.activatePolicy = async (_prepared, snapshot) => { client.effectiveSnapshot = snapshot; };
    return client;
  }
  const manager = {};
  const first = createHarness(t, { sessionManager: manager, client: policyClient(HEX_A) });
  await first.emit("session_start", { reason: "startup" });
  await first.emit("input");
  await first.emit("input");
  assert.equal((await first.control.getPolicyService().status()).effectiveRevision, HEX_A);
  await first.emit("session_shutdown", { reason: "reload" });
  const reloaded = createHarness(t, { sessionManager: manager, env: first.env, client: policyClient(HEX_C) });
  await reloaded.emit("session_start", { reason: "reload" });
  await reloaded.emit("input");
  await reloaded.emit("input");
  assert.equal(reloaded.connectCalls[0].effectiveSnapshot.revision, HEX_A);
  assert.equal((await reloaded.control.getPolicyService().status()).effectiveRevision, HEX_A);
  const child = createHarness(t, { sessionManager: {}, env: { ...first.env }, client: policyClient(HEX_C) });
  await child.emit("session_start", { reason: "startup" });
  await child.emit("input");
  await child.emit("input");
  assert.equal(child.connectCalls[0].effectiveSnapshot, undefined);
  assert.equal((await child.control.getPolicyService().status()).effectiveRevision, HEX_C);
  await child.emit("session_shutdown", { reason: "quit" });
  await reloaded.emit("session_shutdown", { reason: "new" });
  const fresh = createHarness(t, { sessionManager: manager, env: reloaded.env, client: policyClient(HEX_C) });
  await fresh.emit("session_start", { reason: "new" });
  await fresh.emit("input");
  await fresh.emit("input");
  assert.equal(fresh.connectCalls[0].effectiveSnapshot, undefined);
  assert.equal((await fresh.control.getPolicyService().status()).effectiveRevision, HEX_C);
  await fresh.emit("session_shutdown", { reason: "quit" });
});

test("registered sandbox commands bind literal paths and menu actions to trusted policy services", async (t) => {
  const harness = createHarness(t);
  const calls = [], notifications = [], notices = [];
  harness.ctx.ui.notify = (...args) => notifications.push(args);
  harness.pi.sendMessage = (message) => notices.push(message);
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  const snapshot = { savedRevision: HEX_A, effectiveRevision: HEX_A, refreshNeeded: false,
    configPath: "/canonical/config.json", configuredGrants: [{ path: "/safe/path with spaces", access: "ro" }],
    filesystemGrants: [{ path: "/safe/path with spaces", access: "ro" }] };
  harness.control.getPolicyService = () => ({
    async addGrant(...args) { calls.push(["add", ...args]); return snapshot; },
    async removeGrant(...args) { calls.push(["remove", ...args]); return snapshot; },
    async reloadGrants(...args) { calls.push(["reload", ...args]); return snapshot; },
  });
  const command = harness.commands.get("sandbox");
  await command.handler("grants add ro /safe/path with spaces", harness.ctx);
  assert.deepEqual(calls.at(-1), ["add", "ro", "/safe/path with spaces", harness.ctx]);
  assert.match(notifications.at(-1)[0], /Saved and activated/);
  assert.match(notifications.at(-1)[0], /Config: \/canonical\/config.json/);
  assert.match(notifications.at(-1)[0], /Configured grants:/);
  const choices = ["Add or change a saved grant", "Read-write (rw)"];
  harness.ctx.ui.select = async () => choices.shift();
  harness.ctx.ui.input = async () => "/safe/path with spaces";
  await command.handler("", harness.ctx);
  assert.deepEqual(calls.at(-1), ["add", "rw", "/safe/path with spaces", harness.ctx]);
  await command.handler("grants remove /safe/path with spaces", harness.ctx);
  assert.deepEqual(calls.at(-1), ["remove", "/safe/path with spaces", harness.ctx]);
  assert.match(notifications.at(-1)[0], /Derived access is unchanged/);
  await command.handler("reload", harness.ctx);
  assert.deepEqual(calls.at(-1), ["reload", harness.ctx]);
  const count = calls.length;
  harness.ctx.ui.select = async () => undefined;
  await command.handler("", harness.ctx);
  await command.handler("reset", harness.ctx);
  assert.equal(calls.length, count, "cancel and unsupported sidecar commands cannot mutate");
  assert.match(notifications.at(-1)[0], /Invalid \/sandbox syntax/);
  assert.equal(notices.length, 0, "grant actions do not change execution mode");
  await harness.emit("session_shutdown", { reason: "quit" });
});

test("user commands toggle silently, retain indicators on reload, and report failed on", async (t) => {
  const manager = {};
  const first = createHarness(t, { sessionManager: manager });
  const notifications = [], messages = [];
  first.ctx.ui.notify = (...args) => notifications.push(args);
  first.pi.sendMessage = (message, options) => messages.push([message, options]);
  await first.emit("session_start", { reason: "startup" });
  await first.emit("input");
  const command = first.commands.get("sandbox");
  notifications.length = 0;
  await command.handler("off", first.ctx);
  assert.equal(first.control.getMode().mode, "off");
  assert.deepEqual(notifications, [], "successful mode changes do not notify");
  assert.match(first.status.at(-1)[1], /sandbox: off — host access/);
  assert.deepEqual(messages, [], "successful mode changes do not enter the conversation");
  await first.commands.get("srt-routing-status").handler("", first.ctx);
  assert.match(notifications.at(-1)[0], /Docker selection: host Docker/);
  assert.match(notifications.at(-1)[0], /Private Docker health: healthy \(not selected\)/);
  await command.handler("off", first.ctx);
  assert.equal(messages.length, 0, "repeated off does not create a mode-change notice");
  await first.emit("session_shutdown", { reason: "reload" });
  const next = createHarness(t, { env: first.env, sessionManager: manager });
  next.ctx.ui.notify = (...args) => notifications.push(args);
  next.pi.sendMessage = (message) => messages.push([message]);
  await next.emit("session_start", { reason: "reload" });
  await next.emit("input");
  assert.match(next.status.at(-1)[1], /sandbox: off — host access/);
  next.control.setPolicyVerifier(async () => { throw new Error("policy unavailable"); });
  await next.commands.get("sandbox").handler("on", next.ctx);
  assert.match(notifications.at(-1)[0], /policy unavailable/);
  assert.equal(notifications.at(-1)[1], "error");
  assert.match(next.status.at(-1)[1], /sandbox: on — blocked/);
  await next.commands.get("sandbox").handler("status", next.ctx);
  assert.match(notifications.at(-1)[0], /Sandbox execution blocked:/);
  assert.equal((await next.emit("tool_call", { toolName: "read" })).block, true);
  assert.equal(messages.length, 0, "failed mode transition sends no success notice");
  await next.emit("session_shutdown", { reason: "quit" });
});

test("Shift+Tab toggles through trusted mode controls, preserving idle and validation gates", async (t) => {
  const h = createHarness(t);
  const notifications = [], messages = [];
  h.ctx.ui.notify = (...args) => notifications.push(args);
  h.pi.sendMessage = message => messages.push(message);
  await h.emit("session_start", { reason: "startup" });
  await h.emit("input");
  try {
    notifications.length = 0;
    const shortcut = h.shortcuts.get("shift+tab");
    assert.ok(shortcut, "sandbox extension registers Shift+Tab");
    await shortcut.handler(h.ctx);
    assert.equal(h.control.getMode().mode, "off");
    assert.deepEqual(notifications, [], "successful toggles do not notify");
    assert.match(h.status.at(-1)[1], /sandbox: off — host access/);
    await shortcut.handler(h.ctx);
    assert.deepEqual(h.control.getMode(), { mode: "on", blockedReason: null });
    assert.equal(messages.length, 0);
    h.ctx.isIdle = () => false;
    await shortcut.handler(h.ctx);
    assert.equal(h.control.getMode().mode, "on");
    assert.equal(notifications.at(-1)[1], "error");
    assert.match(notifications.at(-1)[0], /idle.*Retry after/);
    assert.equal(messages.length, 0);
    h.ctx.isIdle = () => true;
    await shortcut.handler(h.ctx);
    h.control.setPolicyVerifier(async () => { throw new Error("shortcut policy failure"); });
    await shortcut.handler(h.ctx);
    assert.equal(h.control.getMode().mode, "on");
    assert.match(h.control.getMode().blockedReason, /shortcut policy failure/);
    assert.equal(notifications.at(-1)[1], "error");
    assert.match(h.status.at(-1)[1], /sandbox: on — blocked/);
    assert.equal(messages.length, 0, "failed transition sends no success notice");
  } finally { await h.emit("session_shutdown", { reason: "quit" }); }
});

test("installed editor dispatches legacy and Kitty Shift+Tab without cycling thinking", async (t) => {
  const { CustomEditor } = await import(path.join(piPackageRoot, "dist/modes/interactive/components/custom-editor.js"));
  const { InteractiveMode } = await import(path.join(piPackageRoot, "dist/modes/interactive/interactive-mode.js"));
  const { KeybindingsManager } = await import(path.join(piPackageRoot, "dist/core/keybindings.js"));
  const { initTheme, getEditorTheme } = await import(path.join(piPackageRoot, "dist/modes/interactive/theme/theme.js"));
  const { StdinBuffer } = await import(path.join(piPackageRoot, "node_modules/@earendil-works/pi-tui/dist/stdin-buffer.js"));
  const h = createHarness(t);
  h.ctx.ui.notify = () => {};
  h.pi.sendMessage = () => {};
  await h.emit("session_start", { reason: "startup" }); await h.emit("input");
  initTheme("dark");
  const bindings = new KeybindingsManager(JSON.parse(fs.readFileSync(new URL("../../keybindings.json", import.meta.url), "utf8")));
  const editor = new CustomEditor({ requestRender() {} }, getEditorTheme(), bindings);
  editor.setText("draft");
  let thinkingCycles = 0;
  editor.onAction("app.thinking.cycle", () => thinkingCycles++);
  const pending = [];
  const shortcuts = new Map([...h.shortcuts].map(([key, spec]) => [key, { ...spec, handler: ctx => {
    const result = spec.handler(ctx); pending.push(result); return result;
  } }]));
  InteractiveMode.prototype.setupExtensionShortcuts.call({
    keybindings: bindings, defaultEditor: editor, sessionManager: { getCwd: () => h.ctx.cwd },
    session: { isIdle: true, agent: {}, model: undefined }, settingsManager: { isProjectTrusted: () => true },
    createExtensionUIContext: () => h.ctx.ui,
  }, { getShortcuts: () => shortcuts, getModelRegistry: () => ({}) });
  const buffer = new StdinBuffer(); buffer.on("data", data => editor.handleInput(data));
  try {
    for (const [bytes, expected] of [["\x1b[Z", "off"], ["\x1b[9;2u", "on"]]) {
      buffer.process(bytes); await Promise.all(pending);
      assert.equal(h.control.getMode().mode, expected);
    }
    assert.equal(thinkingCycles, 0);
    assert.equal(editor.getText(), "draft");
  } finally { buffer.destroy(); await h.emit("session_shutdown", { reason: "quit" }); }
});

test("registered no-UI commands publish read-only status and errors without mutation", async (t) => {
  const harness = createHarness(t);
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  harness.ctx.hasUI = false;
  harness.ctx.mode = "print";
  const messages = [];
  harness.pi.sendMessage = (message, options) => messages.push([message, options]);
  harness.ctx.ui.notify = () => { throw new Error("no terminal output allowed"); };
  let mutations = 0;
  harness.control.setMode = async () => { mutations += 1; };
  harness.control.getPolicyService = () => { mutations += 1; throw new Error("must not run"); };
  const command = harness.commands.get("sandbox");
  for (const args of ["", "status", "grants list", "help"]) {
    await command.handler(args, harness.ctx);
    assert.equal(messages.at(-1)[0].display, true);
    assert.equal(messages.at(-1)[1].triggerTurn, false);
  }
  assert.match(messages[0][0].content, /Execution: ON — sandboxed/);
  for (const args of ["off", "on", "reload", "grants add rw /safe/path", "grants remove /safe/path"]) {
    await command.handler(args, harness.ctx);
    assert.match(messages.at(-1)[0].content, /requires interactive or RPC UI/);
  }
  assert.equal(mutations, 0);
  await harness.emit("session_shutdown", { reason: "quit" });
});

test("real MCP manager routes independent servers, hides configured tools and enforces capacity", async (t) => {
  const harness = createHarness(t, { projectMcp: {
    one: { command: "/fixture/one", exposure: "codemode" },
    two: { command: "/fixture/two", toolExposure: { get_symbols_overview: "hidden" } },
    three: { command: "/fixture/three" },
  } });
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  await harness.emit("before_agent_start");
  await harness.loadMcp("one"); await harness.loadMcp("two");
  const capacity = await harness.runTool("mcp_connect", { server: "three" });
  assert.equal(capacity.isError, true);
  for (let i = 0; i < 100 && harness.channels.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(harness.channels.length, 2);
  // Approval is independent of the first prompt; newly approved tools arrive dynamically.
  for (let i = 0; i < 100 && !harness.definitions.has("mcp__two__find_symbol"); i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(harness.active().includes("read"));
  assert.ok(!harness.active().includes("codemode"));
  assert.equal(harness.definitions.has("mcp__two__get_symbols_overview"), false);
  for (const name of ["mcp__one__find_symbol", "mcp__two__find_symbol"]) assert.equal((await harness.runTool(name)).isError, false);
  await harness.channels[0].close();
  assert.equal(harness.definitions.get("mcp__one__find_symbol").exposure, "direct");
  assert.equal(harness.definitions.get("mcp__two__find_symbol").exposure, "direct");
  await harness.commands.get("mcp").handler("revoke", harness.ctx);
  assert.equal((await harness.runTool("mcp__two__find_symbol")).isError, true);
  await harness.emit("session_shutdown", { reason: "quit" });
});

for (const options of [{ mcpApprove: false }, { projectTrusted: false }, { malformedApproval: true }]) {
  test(`real manager starts no unapproved process: ${JSON.stringify(options)}`, async (t) => {
    const harness = createHarness(t, { projectMcp: { fixture: { command: "/fixture/server" } }, ...options });
    await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
    await harness.emit("before_agent_start");
    assert.equal(harness.channels.length, 0);
    assert.ok(harness.active().includes("read"));
    await harness.emit("session_shutdown", { reason: "quit" });
  });
}

test("canonical MCP inventory remains admitted across sandbox mode transitions", async (t) => {
  const harness = createHarness(t);
  harness.pi.registerTool({ name: "mcp_list", parameters: { type: "object", properties: {}, additionalProperties: false } });
  harness.sourceByName.set("mcp_list", {
    path: path.join(AGENT_DIR, "extensions", "mcp-inventory", "index.ts"),
    source: "auto", scope: "user", origin: "top-level", baseDir: AGENT_DIR,
  });
  harness.env.PI_SRT_ROUTING_HOST_TOOLS = "mcp_list";
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  assert.ok(harness.active().includes("mcp_list"));
  for (const mode of ["on", "off", "on"]) {
    await harness.control.setMode(mode, harness.ctx);
    assert.ok(harness.active().includes("mcp_list"));
    const allowed = await harness.emit("tool_call", { toolName: "mcp_list", input: {} });
    assert.notEqual(allowed?.block, true);
    const denied = await harness.emit("tool_call", { toolName: "mcp__serena__execute", input: {} });
    assert.equal(denied.block, true);
  }
  await harness.emit("session_shutdown", { reason: "quit" });
});

test("a proxy without GET disconnect detection never replays a failed POST", async t => {
  const { default: http } = await import("node:http");
  let expired = false; const calls = [];
  const server = http.createServer(async (req, res) => {
    if (req.method === "GET") { res.writeHead(405); res.end(); return; }
    if (req.method === "DELETE") { res.writeHead(204); res.end(); return; }
    let bytes = ""; for await (const part of req) bytes += part;
    const message = JSON.parse(bytes); calls.push(message.method);
    if (message.method === "tools/call" && expired) { expired = false; res.writeHead(404); res.end(); return; }
    if (!Object.hasOwn(message, "id")) { res.writeHead(202); res.end(); return; }
    const result = message.method === "initialize" ? { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } } :
      message.method === "tools/list" ? { tools: [{ name: "echo", inputSchema: { type: "object" } }] } : { content: [{ type: "text", text: "ok" }] };
    res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "fixture" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const h = createHarness(t, { userMcp: { fixture: { url: `http://127.0.0.1:${server.address().port}/mcp` } } });
  await h.emit("session_start", { reason: "startup" }); await h.emit("input"); await h.loadMcp("fixture");
  expired = true;
  assert.equal((await h.runTool("mcp__fixture__echo")).isError, true);
  assert.equal(calls.filter(x => x === "tools/call").length, 1);
  assert.equal(calls.filter(x => x === "initialize").length, 1);
  assert.equal((await h.runTool("mcp__fixture__echo")).isError, false);
  assert.equal(calls.filter(x => x === "tools/call").length, 2);
  assert.equal(calls.filter(x => x === "initialize").length, 2);
  await h.emit("session_shutdown", { reason: "quit" });
});

test("loopback proxy restart recovers once and mid-call loss is never replayed", async t => {
  const { default: http } = await import("node:http");
  let server, port, calls = [], streams = [], loseCall = false;
  const start = async () => {
    server = http.createServer(async (req, res) => {
      if (req.method === "GET") { streams.push(res); res.writeHead(200, { "content-type": "text/event-stream" }); res.write(": open\n\n"); return; }
      if (req.method === "DELETE") { res.writeHead(204); res.end(); return; }
      let bytes = ""; for await (const part of req) bytes += part;
      const message = JSON.parse(bytes); calls.push(message.method);
      if (message.method === "tools/call" && loseCall) { loseCall = false; res.destroy(); return; }
      if (!Object.hasOwn(message, "id")) { res.writeHead(202); res.end(); return; }
      const result = message.method === "initialize" ? { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } } :
        message.method === "tools/list" ? { tools: [{ name: "echo", inputSchema: { type: "object" } }] } : { content: [{ type: "text", text: "ok" }] };
      res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "fixture" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    });
    await new Promise(resolve => server.listen(port ?? 0, "127.0.0.1", resolve)); port = server.address().port;
  };
  const stop = async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); };
  await start(); t.after(() => { server.closeAllConnections(); server.close(); });
  const h = createHarness(t, { userMcp: { fixture: { url: `http://127.0.0.1:${port}/mcp`, timeout: 0.15 } } });
  await h.emit("session_start", { reason: "startup" }); await h.emit("input"); await h.loadMcp("fixture");
  for (let i = 0; i < 100 && !streams.length; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(streams.length, 1);
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.equal((await h.runTool("mcp__fixture__echo")).isError, false);
  assert.equal(calls.filter(x => x === "initialize").length, 1);
  await stop(); await start();
  for (let i = 0; i < 100 && h.definitions.get("mcp__fixture__echo").exposure !== "direct"; i++) await new Promise(resolve => setTimeout(resolve, 5));
  // Allow the old GET stream to deliver its close notification.
  await new Promise(resolve => setTimeout(resolve, 50));
  const recovered = await h.runTool("mcp__fixture__echo");
  assert.equal(recovered.isError, false, JSON.stringify(recovered));
  assert.equal(calls.filter(x => x === "initialize").length, 2);
  assert.equal(calls.filter(x => x === "tools/call").length, 2);
  loseCall = true;
  assert.equal((await h.runTool("mcp__fixture__echo")).isError, true);
  assert.equal(calls.filter(x => x === "tools/call").length, 3);
  assert.equal(calls.filter(x => x === "initialize").length, 2);
  assert.equal((await h.runTool("mcp__fixture__echo")).isError, false);
  assert.equal(calls.filter(x => x === "tools/call").length, 4);
  assert.equal(calls.filter(x => x === "initialize").length, 3);
  await h.emit("session_shutdown", { reason: "quit" });
});

for (const scope of ["project", "user"]) for (const count of [1, 2]) test(`actual extension and upstream manager connect ${count} ${scope} local HTTP fixture(s)`, async (t) => {
  const { default: http } = await import("node:http");
  const calls = [];
  const server = http.createServer(async (req, res) => {
    if (req.method === "GET") { res.writeHead(405); res.end(); return; }
    if (req.method === "DELETE") { res.writeHead(204); res.end(); return; }
    let bytes = ""; for await (const part of req) bytes += part;
    const message = JSON.parse(bytes); calls.push(message.method);
    if (!Object.hasOwn(message, "id")) { res.writeHead(202); res.end(); return; }
    let result;
    if (message.method === "initialize") result = { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "local", version: "1" } };
    if (message.method === "tools/list") result = { tools: [{ name: "echo", description: "fixture", inputSchema: { type: "object" } }, { name: "hidden", inputSchema: { type: "object" } }] };
    if (message.method === "tools/call") result = { content: [{ type: "text", text: "http-fixture-ok" }] };
    res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "local" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const projectMcp = Object.fromEntries(Array.from({ length: count }, (_, i) => [`local${i}`, { url: `http://127.0.0.1:${server.address().port}/mcp/${i}`, toolExposure: { hidden: "hidden" } }]));
  const configuration = scope === "user" ? { userMcp: projectMcp, projectTrusted: false, mcpApprove: false } : { projectMcp };
  const harness = createHarness(t, configuration);
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input"); await harness.emit("before_agent_start");
  assert.equal(calls.length, 0, "startup and prompt do not contact HTTP servers");
  for (let i = 0; i < count; i++) {
    await harness.loadMcp(`local${i}`);
    for (let attempt = 0; attempt < 100 && !harness.definitions.has(`mcp__local${i}__echo`); attempt++) await new Promise(resolve => setTimeout(resolve, 5));
    const result = await harness.runTool(`mcp__local${i}__echo`);
    assert.equal(result.isError, false, JSON.stringify(result));
    assert.match(JSON.stringify(result), /http-fixture-ok/);
    assert.equal(harness.definitions.has(`mcp__local${i}__hidden`), false);
  }
  assert.equal(harness.channels.length, 0);
  await harness.commands.get("mcp").handler("revoke", harness.ctx);
  assert.equal((await harness.runTool("mcp__local0__echo")).isError, scope !== "user");
  if (scope === "user") {
    fs.writeFileSync(harness.userFile, JSON.stringify({ mcpServers: {} }));
    assert.equal((await harness.runTool("mcp__local0__echo")).isError, true);
  }
  for (const reason of ["reload", "new", "resume", "fork"]) {
    await harness.emit("session_shutdown", { reason });
    const replacement = createHarness(t, configuration);
    await replacement.emit("session_start", { reason });
    await replacement.emit("before_agent_start");
    await replacement.loadMcp("local0");
    for (let attempt = 0; attempt < 100 && !replacement.definitions.has("mcp__local0__echo"); attempt++) await new Promise(resolve => setTimeout(resolve, 5));
    const result = await replacement.runTool("mcp__local0__echo");
    assert.equal(result.isError, false, JSON.stringify(result));
    assert.match(JSON.stringify(result), /http-fixture-ok/);
    await replacement.emit("session_shutdown", { reason: "quit" });
  }
  await harness.emit("session_shutdown", { reason: "quit" });
});

for (const options of [{ projectTrusted: false, mcpApprove: false }, { malformedApproval: true }]) {
  test(`real manager connects unapproved user stdio independently: ${JSON.stringify(options)}`, async (t) => {
    const harness = createHarness(t, { userMcp: { personal: { command: "/fixture/personal" } }, ...options });
    await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input"); await harness.emit("before_agent_start");
    await harness.loadMcp("personal");
    assert.equal(harness.channels.length, 1);
    assert.equal((await harness.runTool("mcp__personal__find_symbol")).isError, false);
    await harness.control.setMode("off", harness.ctx);
    assert.equal((await harness.runTool("mcp__personal__find_symbol")).isError, false);
    assert.deepEqual(harness.channels[0].argv, ["/fixture/personal"]);
    fs.writeFileSync(harness.userFile, JSON.stringify({ mcpServers: {} }));
    assert.equal((await harness.runTool("mcp__personal__find_symbol")).isError, true);
    assert.equal(harness.channels[0].closed, true);
    await harness.emit("session_shutdown", { reason: "quit" });
  });
}

test("explicit reconnect refreshes changed user definitions without replaying calls", async (t) => {
  const harness = createHarness(t, { userMcp: { personal: { command: "/fixture/old" } }, projectTrusted: false, mcpApprove: false });
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input"); await harness.emit("before_agent_start");
  await harness.loadMcp("personal");
  await harness.runTool("mcp__personal__find_symbol");
  fs.writeFileSync(harness.userFile, JSON.stringify({ mcpServers: { personal: { command: "/fixture/new" } } }));
  await harness.commands.get("mcp").handler("reconnect personal", harness.ctx);
  await harness.emit("before_agent_start");
  assert.equal(harness.channels[0].closed, true);
  assert.deepEqual(harness.channels.at(-1).argv, ["/fixture/new"]);
  assert.equal(harness.mcpExecutions.length, 1);
  assert.equal((await harness.runTool("mcp__personal__find_symbol")).isError, false);
  await harness.emit("session_shutdown", { reason: "quit" });
});


test("idle interactive session prepares controller but leaves MCP disconnected", async (t) => {
  const harness = createHarness(t, { userMcp: { local: { command: "/usr/bin/fixture" } } });
  await harness.emit("session_start", { reason: "startup" });
  assert.equal(harness.connectCalls.length, 0, "startup hook yields before initialization");
  for (let i = 0; i < 100 && !harness.connectCalls.length; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(harness.connectCalls.length, 1);
  assert.equal(harness.channels.length, 0);
  await harness.emit("session_shutdown", { reason: "quit" });
});

test("concurrent first demand shares readiness and retains it for later submissions", async (t) => {
  const harness = createHarness(t);
  await harness.emit("session_start", { reason: "startup" });
  assert.equal(harness.connectCalls.length, 0);
  await Promise.all([harness.emit("input"), harness.emit("before_agent_start")]);
  await harness.emit("input");
  assert.equal(harness.connectCalls.length, 1);
  await harness.emit("session_shutdown", { reason: "quit" });
});

test("a child cannot claim cold root authority", async (t) => {
  const h = createHarness(t);
  delete h.env.PI_SRT_ROUTING_LEASE;
  h.env.PI_SRT_ROUTING_COLD_ROOT_PID = String(process.pid + 1);
  await h.emit("session_start", { reason: "startup" });
  assert.equal((await h.emit("input")).action, "handled");
  assert.equal(h.connectCalls.length, 0);
  assert.deepEqual(h.active(), []);
});


test("cold root startup keeps event loop responsive and demand joins trusted bootstrap", async (t) => {
  let bootstraps = 0, acquisitions = 0;
  let releaseBootstrap;
  const pending = new Promise(resolve => { releaseBootstrap = resolve; });
  const h = createHarness(t, { root: true,
    bootstrap: async () => { bootstraps++; await pending; return descriptor; },
    acquire: async ({ startup }) => { acquisitions++; return { client: h.client, leaseToken: HEX_A,
      manifest: { socketPath: startup.socketPath }, status: await h.client.status() }; },
  });
  const descriptor = JSON.parse(Buffer.from(h.env.PI_SRT_ROUTING_STARTUP_DESCRIPTOR, "base64"));
  delete h.env.PI_SRT_ROUTING_STARTUP_DESCRIPTOR;
  h.env.PI_SRT_ROUTING_COLD_ROOT_PID = String(process.pid);
  await h.emit("session_start", { reason: "startup" });
  assert.equal(bootstraps, 0);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(bootstraps, 1); assert.equal(acquisitions, 0);
  const input = h.emit("input"), bash = h.emit("user_bash", { command: "pwd" });
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(bootstraps, 1);
  releaseBootstrap();
  assert.equal((await input).action, "continue"); assert.ok((await bash).operations);
  await h.emit("input"); assert.equal(acquisitions, 1);
  await h.emit("session_shutdown", { reason: "quit" });
  assert.equal(h.client.releaseCalls, 1);
});

test("pending project approval does not hold eligible user startup or core execution", async (t) => {
 const h = createHarness(t, { userMcp: { personal: { command: "/fixture/personal" } }, projectMcp: { project: { command: "/fixture/project" } } });
 let cancel;
 h.ctx.ui.confirm = (_title, _message, { signal }) => new Promise(resolve => {
  cancel = () => resolve(false);
  signal.addEventListener("abort", cancel, { once: true });
 });
 await h.emit("session_start", { reason: "startup" });
 await h.emit("input");
 assert.equal(h.channels.length, 0);
 const loaded = await h.runTool("mcp_connect", { server: "personal" });
 assert.equal(loaded.isError, false, JSON.stringify(loaded));
 assert.equal(h.channels.length, 1);
 assert.equal(h.channels[0].argv[0], "/fixture/personal");
 assert.equal((await h.emit("input")).action, "continue");
 await h.emit("before_agent_start");
 assert.ok(h.active().includes("read"));
 assert.equal(h.definitions.has("mcp__project__find_symbol"), false);
 await h.emit("session_shutdown", { reason: "quit" });
 assert.equal(h.channels[0].closed, true);
 assert.equal(typeof cancel, "function");
});

test("quit before the scheduled callbacks starts no services", async t => {
 const h = createHarness(t, { userMcp: { personal: { command: "/fixture/personal" } } });
 await h.emit("session_start", { reason: "startup" });
 await h.emit("session_shutdown", { reason: "quit" });
 await new Promise(resolve => setImmediate(resolve));
 assert.equal(h.connectCalls.length, 0);
 assert.equal(h.channels.length, 0);
});

test("many-tool startup and authority refresh never do synchronous filesystem work on the UI thread", async t => {
 const count = 200;
 const h = createHarness(t, { asyncApproval: true, userMcp: { personal: { command: "/fixture/personal" } }, offerings: Array.from({ length: count }, (_, i) => `inspect_${i}`) });
 await h.emit("session_start", { reason: "startup" });
 // The fixture and installed module imports are already loaded. Real filesystem
 // admission now runs in the authority worker, not behind a deferred callback.
 const sync = ["realpathSync", "readFileSync", "openSync", "statSync", "lstatSync"];
 const originals = new Map(sync.map(name => [name, fs[name]]));
 const calls = [];
 for (const name of sync) fs[name] = (...args) => { calls.push({ name, stack: new Error().stack }); return originals.get(name)(...args); };
 let ticks = 0, maximumGap = 0, last = performance.now();
 const probe = setInterval(() => { const now = performance.now(); maximumGap = Math.max(maximumGap, now - last); last = now; ticks++; }, 2);
 try {
  await h.emit("input");
  await h.loadMcp("personal");
  for (let i = 0; i < 300 && !h.definitions.has(`mcp__personal__inspect_${count - 1}`); i++) await new Promise(resolve => setTimeout(resolve, 2));
  assert.ok(h.definitions.has(`mcp__personal__inspect_${count - 1}`));
  await h.emit("input"); await h.emit("before_agent_start");
  await h.loadMcp("personal");
  await h.runTool("mcp__personal__inspect_0");
  assert.deepEqual(calls.filter(call => /workspace-approval|host-adapters|filesystem-grants|serena-profile/.test(call.stack)), [], "deferred startup/declaration/execution must not hide sync filesystem work");

  // Fast successful startup need not consume six timer periods. Keep the
  // heartbeat alive for a minimum observation window before checking its count.
  while (ticks <= 5) await new Promise(resolve => setTimeout(resolve, 2));
  assert.ok(ticks > 5);
  assert.ok(maximumGap < 50, `UI heartbeat stalled ${maximumGap.toFixed(1)}ms during real many-tool initialization`);
  console.log(`200-tool actual authority startup: ${ticks} input probes, max gap ${maximumGap.toFixed(1)}ms`);
 } finally {
  clearInterval(probe);
  for (const [name, original] of originals) fs[name] = original;
  await h.emit("session_shutdown", { reason: "quit" });
 }
});

for (const reason of ["startup", "reload", "resume", "new", "fork"]) test(`pre-readiness composition is pending, not invalid (${reason})`, async t => {
 const h = createHarness(t);
 const payload = {};
 h.pi.events.emit(extensionModule.SANDBOX_VERIFY_TOOLS_EVENT, payload);
 assert.equal(payload.error, undefined, "empty provenance cache must not produce spoofing errors");
 assert.ok(payload.pending, "verification explicitly reports preparation pending");
 assert.deepEqual(h.active(), [], "pending composition must not admit tools");
 await h.emit("session_start", { reason });
 await h.emit("input");
 assert.ok(h.active().includes("read"));
 h.sourceByName.set("read", { path: "/tmp/spoof.ts", source: "auto", scope: "user", origin: "top-level", baseDir: AGENT_DIR });
 const invalid = {};
 h.pi.events.emit(extensionModule.SANDBOX_VERIFY_TOOLS_EVENT, invalid);
 assert.match(invalid.error, /read.*trusted/);
 await h.emit("session_shutdown", { reason: "quit" });
});

test("lazy loader is provenance-bound and unavailable to restricted children", async t => {
  const h = createHarness(t, { userMcp: { personal: { command: "/fixture/personal" } } });
  await h.emit("session_start", { reason: "startup" });
  await h.emit("input"); await h.emit("before_agent_start");
  assert.ok(h.active().includes("mcp_connect"));
  assert.equal(h.channels.length, 0);
  h.sourceByName.set("mcp_connect", { path: "/tmp/spoof.ts", source: "auto", scope: "user", origin: "top-level", baseDir: AGENT_DIR });
  assert.equal((await h.runTool("mcp_connect", { server: "personal" })).isError, true);
  assert.equal(h.channels.length, 0);
  await h.emit("session_shutdown", { reason: "quit" });

  const child = createHarness(t);
  await child.emit("session_start", { reason: "startup" }); await child.emit("input");
  assert.equal(child.definitions.has("mcp_connect"), false);
  await assert.rejects(child.commands.get("mcp").handler("connect personal", child.ctx), /child tool allowlist/);
  await child.emit("session_shutdown", { reason: "quit" });
});

for (const retirement of ["abort", "shutdown"]) test(`pending lazy load retires on ${retirement} without late declarations`, async t => {
  const h = createHarness(t, { userMcp: { personal: { command: "/fixture/personal" } } });
  let entered;
  const pending = new Promise(resolve => { entered = resolve; });
  h.client.openProcess = async () => {
    entered();
    return { policyGeneration: h.client.policyGeneration, send: async () => {}, close: async () => {} };
  };
  await h.emit("session_start", { reason: "startup" }); await h.emit("input");
  const abort = new AbortController();
  const load = h.definitions.get("mcp_connect").execute("load", { server: "personal" }, abort.signal, undefined, h.ctx);
  const rejected = assert.rejects(load);
  await pending;
  if (retirement === "abort") abort.abort();
  else await h.emit("session_shutdown", { reason: "reload" });
  await rejected;
  assert.equal(h.definitions.has("mcp__personal__find_symbol"), false);
  if (retirement === "abort") await h.emit("session_shutdown", { reason: "quit" });
});

test("ordinary prompts do not reconnect retired policy channels; explicit loading does", async t => {
  const h = createHarness(t, { userMcp: { personal: { command: "/fixture/personal" } } });
  await h.emit("session_start", { reason: "startup" }); await h.emit("input");
  await h.loadMcp("personal");
  const old = h.definitions.get("mcp__personal__find_symbol");
  h.client.policyGeneration = "e".repeat(64);
  await h.emit("before_agent_start");
  assert.equal(h.channels.length, 1);
  assert.equal(h.channels[0].closed, true);
  await h.loadMcp("personal");
  assert.equal(h.channels.length, 2);
  await assert.rejects(old.execute("old", {}), /retired/);
  assert.equal((await h.runTool("mcp__personal__find_symbol")).isError, false);
  await h.emit("session_shutdown", { reason: "quit" });
});

test("empty tool sets connect once and explicit loading obeys its timeout", async t => {
  const h = createHarness(t, { userMcp: { empty: { command: "/fixture/empty" }, slow: { command: "/fixture/slow", timeout: 0.02 } }, offerings: [] });
  await h.emit("session_start", { reason: "startup" }); await h.emit("input");
  await h.loadMcp("empty"); await h.loadMcp("empty");
  assert.equal(h.channels.length, 1);
  let closed = false;
  h.client.openProcess = async () => ({ policyGeneration: h.client.policyGeneration, send: async () => {}, close: async () => { closed = true; } });
  // Keep the fixture event loop alive while the production deadline is unref'ed.
  const keepAlive = setInterval(() => {}, 100);
  try {
    const result = await h.runTool("mcp_connect", { server: "slow" });
    assert.equal(result.isError, true);
    assert.equal(closed, true);
    assert.equal(h.channels[0].closed, false, "timeout must not retire a sibling");
  } finally { clearInterval(keepAlive); await h.emit("session_shutdown", { reason: "quit" }); }
});

test("transient status timeouts do not fail closed; three consecutive failures do", async (t) => {
  const client = fakeClient();
  let calls = 0;
  let failMode = "none";
  const healthy = {
    health: "healthy", dockerHealthy: true, sidecarId: "vm-shared", workspaceKey: HEX_C,
    workspaceRoot: "/physical/workspace", policyGeneration: HEX_B, runtimeGeneration: HEX_A, attachedRoots: 1,
  };
  client.status = async () => {
    calls += 1;
    if (failMode === "transient" && calls <= 2) {
      throw Object.assign(new Error("response timeout for status"), { code: "request_timeout" });
    }
    if (failMode === "always") {
      throw Object.assign(new Error("response timeout for status"), { code: "request_timeout" });
    }
    return healthy;
  };
  const harness = createHarness(t, { client, statusIntervalMs: 5 });
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("input");
  calls = 0;
  failMode = "transient";
  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.equal(harness.shutdownCalls(), 0, "two transient timeouts must not shut down the session");
  assert.deepEqual(harness.active().sort(), ["bash", "read"]);
  failMode = "always";
  for (let i = 0; i < 40 && harness.shutdownCalls() === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(harness.shutdownCalls(), 1, "three consecutive status failures must fail closed");
});
