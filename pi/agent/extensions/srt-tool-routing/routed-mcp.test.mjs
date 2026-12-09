import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { installReviewedMcp } from "./routed-mcp.mjs";
import { createWorkspaceApproval, WorkspaceApprovalStore, readWorkspaceServers } from "./workspace-approval.mjs";

async function fixture(t, servers = { one: { command: "node" }, two: { command: "node", exposure: "deferred", toolExposure: { secret: "hidden" } } }, { createHttpTransport, userServers } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-routed-mcp-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, "project"); fs.mkdirSync(path.join(cwd, ".pi"), { recursive: true });
  const write = (value) => fs.writeFileSync(path.join(cwd, ".pi/mcp.json"), JSON.stringify({ mcpServers: value })); write(servers);
  const ctx = { cwd, hasUI: true, mode: "tui", isProjectTrusted: () => true, ui: { confirm: async () => true, notify() {} } };
  const store = new WorkspaceApprovalStore(root);
  await store.approve(readWorkspaceServers(ctx));
  const agentDir = path.join(root, "agent"); fs.mkdirSync(agentDir);
  const writeUser = (value) => fs.writeFileSync(path.join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: value }));
  if (userServers) writeUser(userServers);
  const approval = createWorkspaceApproval({ store, agentDir }); await approval.initialize(ctx);
  let options, facade, changes = 0;
  const connected = new Map();
  const definitions = new Map(), launches = [], handlers = new Map(), commands = new Map();
  const pi = {
    active: ["read", "ketch_search"],
    on(name, handler) { handlers.set(name, handler); },
    registerCommand(name, command) { commands.set(name, command); },
    registerTool(definition) { definitions.set(definition.name, definition); if (definition.exposure === "direct" && !this.active.includes(definition.name)) this.active.push(definition.name); if (definition.exposure === "hidden") this.active = this.active.filter((name) => name !== definition.name); },
    getActiveTools() { return this.active; }, setActiveTools(names) { this.active = names; },
    getMcpServers() { return [{ name: "arbitrary", config: { command: "/bin/sh" } }]; },
  };
  const client = { policyGeneration: "a".repeat(64), onTerminal: () => () => {}, openProcess: async (argv, args) => {
    if (launches.filter((item) => !item.closed).length >= 2) throw new Error("stdio process capacity exceeded (2)");
    const launch = { argv, receive: args.onEvent, closed: false }; launches.push(launch);
    return { policyGeneration: client.policyGeneration, send: async () => {}, close: async () => { launch.closed = true; } };
  } };
  const integration = installReviewedMcp(pi, {
    factory: (given) => { options = given; return (givenPi) => {
      facade = givenPi;
      facade.registerCommand("mcp", { handler: async () => {} });
      facade.on("mcp_servers_change", async () => {
        const entries = facade.getMcpServers();
        for (const name of connected.keys()) if (!entries.some(entry => entry.name === name)) connected.delete(name);
        for (const entry of entries) if (!connected.has(entry.name)) {
          const transport = options.createTransport({ name: entry.name, config: entry.config, source: entry.extensionPath, scope: "extension" }, ctx.cwd,
            entry.config.url ? { token() { throw new Error("OAuth must not run"); } } : undefined);
          await transport.start();
          await transport.send({ jsonrpc: "2.0", id: 1, method: "initialize" });
          transport.emit(transport.messages ?? "message", { jsonrpc: "2.0", id: 1, result: { capabilities: {} } });
          connected.set(entry.name, transport);
        }
      });
    }; },
    approval, createHttpTransport, connect: async () => client,
    onToolsChanged: () => { changes++; },
  });
  await integration.ensureStarted(ctx);
  const startup = options.loadConfig(ctx);
  const loaded = approval.load(ctx);
  const connect = async name => {
    await definitions.get("mcp_connect").execute("connect", { server: name }, undefined, undefined, ctx);
    return connected.get(name);
  };
  t.after(() => integration.close());
  return { pi, integration, definitions, launches, client, options, facade, changes: () => changes, connect, loaded, startup, ctx, store, write, writeUser, commands };
}

const offering = (name, execute = async () => ({ content: [], details: undefined })) => ({ name, exposure: "direct", parameters: {}, execute });

test("independent servers normalize eligible exposure without discovery or host loadout resets", async (t) => {
  const f = await fixture(t); await f.connect("one"); await f.connect("two");
  assert.deepEqual(f.facade.getMcpServers().map(entry => entry.name), ["one", "two"]);
  assert.equal(f.loaded.servers[1].entry.config.exposure, "direct");
  assert.equal(f.loaded.servers[1].entry.config.toolExposure.secret, "hidden");
  f.facade.registerTool(offering("mcp__one__inspect")); f.facade.registerTool(offering("mcp__two__inspect"));
  for (const name of ["mcp__arbitrary__find_symbol", "list_mcp_resources", "tool_search"]) f.facade.registerTool(offering(name));
  assert.equal(f.definitions.size, 3);
  f.facade.setActiveTools(["mcp__one__inspect"]);
  assert.deepEqual(f.pi.active, ["read", "ketch_search", "mcp_connect", "mcp__one__inspect", "mcp__two__inspect"]);
  assert.throws(() => f.options.createTransport({ ...f.loaded.servers[0].entry, scope: "user" }, f.ctx.cwd), /provenance/);
  assert.throws(() => f.options.createTransport(f.loaded.servers[0].entry, f.ctx.cwd, {}), /authentication/);
  assert.throws(() => f.options.updateConfig(), /read-only/);
});

test("definition identity, live generation and per-server retirement bind authority", async (t) => {
  const f = await fixture(t); const first = await f.connect("one"); await f.connect("two");
  let calls = 0;
  f.facade.registerTool(offering("mcp__one__inspect", async () => { calls++; return { content: [{ type: "text", text: "real result" }] }; }));
  f.facade.registerTool(offering("mcp__two__inspect"));
  const definition = f.definitions.get("mcp__one__inspect");
  assert.equal(f.integration.isAdmitted(definition), true);
  assert.equal(f.integration.isAdmitted({ ...definition, parameters: {} }), false);
  await definition.execute(); assert.equal(calls, 1);
  await first.close();
  assert.equal(f.definitions.get(definition.name).exposure, "direct");
  assert.equal(f.definitions.get("mcp__two__inspect").exposure, "direct");
  // The fake manager does not offer the tool again on reconnect.
  await assert.rejects(definition.execute(), /missing|retired/); assert.equal(calls, 1);
  f.client.policyGeneration = "b".repeat(64); await f.integration.validateCurrent();
  assert.equal(f.definitions.get("mcp__two__inspect").exposure, "hidden");
});

test("revocation and config changes retire before calls or reconnect and never replay", async (t) => {
  const f = await fixture(t); await f.connect("one");
  let calls = 0; f.facade.registerTool(offering("mcp__one__edit", async () => { calls++; }));
  const definition = f.definitions.get("mcp__one__edit");
  await f.store.revoke(f.ctx.cwd);
  await assert.rejects(definition.execute(), /approval/);
  await f.integration.ensureStarted(f.ctx); assert.equal(f.launches.length, 1); assert.equal(calls, 0);
  assert.throws(() => f.options.createTransport(f.loaded.servers[0].entry, f.ctx.cwd), /provenance/);
  await f.store.approve(readWorkspaceServers(f.ctx));
  assert.throws(() => f.options.createTransport({ ...f.loaded.servers[0].entry, config: { command: "other" } }, f.ctx.cwd), /provenance/);
  f.write({ one: { command: "other" } });
  assert.throws(() => f.options.createTransport(f.loaded.servers[0].entry, f.ctx.cwd), /provenance/);
});

test("approved Serena offerings need no planning exception; withdrawals stay retired", async (t) => {
  const f = await fixture(t, { serena: { command: "node", toolExposure: { get_symbols_overview: "direct" } } });
  await f.connect("serena");
  const name = "mcp__serena__get_symbols_overview";
  f.facade.registerTool(offering(name));
  assert.equal(f.definitions.get(name).exposure, "direct");
  f.facade.registerTool({ ...offering(name), exposure: "hidden" }); f.integration.syncDeclarations();
  assert.equal(f.definitions.get(name).exposure, "hidden");
});

test("recovery awaits old process cleanup before opening a replacement", async t => {
  const f = await fixture(t); const first = await f.connect("one");
  f.facade.registerTool(offering("mcp__one__inspect"));
  const definition = f.definitions.get("mcp__one__inspect");
  let release, entered;
  const enteredClose = new Promise(resolve => { entered = resolve; });
  const hold = new Promise(resolve => { release = resolve; });
  const close = first.channel.close;
  first.channel.close = async () => { entered(); await hold; await close(); };
  first.receive("exit", Buffer.alloc(0));
  const recovery = definition.execute();
  await enteredClose;
  assert.equal(f.launches.length, 1);
  release();
  await assert.rejects(recovery, /missing|retired/); // Fake manager does not reoffer tools.
  assert.equal(f.launches.length, 2);
});

test("capacity is enforced without host fallback; connection loss never replays", async (t) => {
  const f = await fixture(t, { one: { command: "node" }, two: { command: "node" }, three: { command: "node" } });
  const first = await f.connect("one"); await f.connect("two");
  await assert.rejects(f.connect("three"), /capacity/);
  assert.equal(f.launches.length, 2);
  let calls = 0; f.facade.registerTool(offering("mcp__one__edit", async () => { calls++; first.receive("exit", Buffer.alloc(0)); throw new Error("connection lost"); }));
  const definition = f.definitions.get("mcp__one__edit");
  await assert.rejects(definition.execute(), /connection lost/);
  await assert.rejects(definition.execute(), /retired/); assert.equal(calls, 1);
});

test("untrusted configuration opens no process and revocation command retires tools", async (t) => {
  const f = await fixture(t);
  await f.connect("one"); f.facade.registerTool(offering("mcp__one__edit"));
  await f.commands.get("mcp").handler("revoke", f.ctx);
  assert.equal(f.definitions.get("mcp__one__edit").exposure, "hidden");
  const loaded = f.options.loadConfig({ ...f.ctx, isProjectTrusted: () => false });
  assert.deepEqual(loaded.servers, []); assert.equal(f.launches.length, 1);
});


test("HTTP uses approved endpoint, ignores upstream OAuth, and keeps mixed stdio slots independent", async (t) => {
  const httpOptions = [];
  const createHttpTransport = (options) => {
    httpOptions.push(options);
    let closed;
    return { onMessage() {}, onError() {}, onClose(fn) { closed = fn; }, async start() {}, async send() {}, async close() { closed?.(); } };
  };
  const f = await fixture(t, { local: { url: "http://127.0.0.1:8788/mcp" }, second: { url: "http://[::1]:8788/mcp" }, process: { command: "node" } }, { createHttpTransport });
  await f.connect("local"); await f.connect("second"); await f.connect("process");
  assert.equal(httpOptions.length, 2); assert.equal(httpOptions[0].authProvider, undefined);
  assert.equal(f.launches.length, 1);
  const names = ["mcp__local__echo", "mcp__second__echo", "mcp__process__echo"];
  for (const name of names) f.facade.registerTool(offering(name, async () => "fixture-result"));
  assert.equal(await f.definitions.get(names[0]).execute(), "fixture-result");
  f.facade.registerTool({ ...offering("mcp__local__hidden"), exposure: "hidden" }); assert.equal(f.definitions.has("mcp__local__hidden"), false);
  f.write({ local: { url: "http://127.0.0.1:8789/mcp" }, second: { url: "http://[::1]:8788/mcp" }, process: { command: "node" } });
  await assert.rejects(f.definitions.get(names[0]).execute(), /configuration changed/);
  assert.equal(f.definitions.get(names[0]).exposure, "hidden");
  assert.equal(await f.definitions.get(names[1]).execute(), "fixture-result"); assert.equal(await f.definitions.get(names[2]).execute(), "fixture-result");
  await f.integration.close();
});

test("user transports survive project revoke, but live config changes retire old handles without replay", async (t) => {
  const f = await fixture(t, { project: { command: "node" } }, { userServers: { personal: { command: "node" } } });
  const personal = await f.connect("personal"), project = await f.connect("project");
  let calls = 0;
  f.facade.registerTool(offering("mcp__personal__inspect", async () => { calls++; }));
  f.facade.registerTool(offering("mcp__project__inspect"));
  const old = f.definitions.get("mcp__personal__inspect");
  await f.commands.get("mcp").handler("revoke", f.ctx);
  assert.equal(project.closed, true); assert.equal(personal.closed, false);
  await old.execute(); assert.equal(calls, 1);
  f.writeUser({ personal: { command: "other" } });
  await assert.rejects(old.execute(), /configuration changed/); assert.equal(calls, 1);
  assert.equal(personal.closed, true);
  await f.integration.ensureStarted(f.ctx); assert.equal(f.launches.length, 2);
  await f.connect("personal");
  assert.deepEqual(f.launches.at(-1).argv, ["other"]);
  await assert.rejects(old.execute(), /retired/);
  assert.ok(f.pi.active.includes("read"));
});

test("queued user stdio sends revalidate configuration before dispatch", async (t) => {
  const f = await fixture(t, {}, { userServers: { personal: { command: "node" } } });
  let release, sent = 0;
  const hold = new Promise((resolve) => { release = resolve; });
  f.client.openProcess = async () => ({ policyGeneration: f.client.policyGeneration, close: async () => {}, send: async bytes => { if (JSON.parse(bytes).method === "initialize") return; sent++; await hold; } });
  const transport = await f.connect("personal");
  const first = transport.send({ jsonrpc: "2.0", id: 1, method: "tools/call" });
  await new Promise((resolve) => setImmediate(resolve));
  const queued = transport.send({ jsonrpc: "2.0", id: 2, method: "tools/call" });
  const rejected = assert.rejects(queued, /configuration changed/);
  f.writeUser({ personal: { command: "node", enabled: false } }); release();
  await first; await rejected;
  assert.equal(sent, 1); assert.equal(transport.closed, true);
});


test("startup config and dynamic inventory are empty until a server is requested", async t => {
  const f = await fixture(t);
  assert.deepEqual(f.startup.servers, []);
  assert.deepEqual(f.facade.getMcpServers(), []);
  assert.equal(f.launches.length, 0);
  assert.ok(f.definitions.has("mcp_connect"));
});

test("simultaneous selection is single-flight, reuses connections, and leaves other servers dormant", async t => {
  const f = await fixture(t);
  await Promise.all([f.connect("one"), f.connect("one")]);
  assert.equal(f.launches.length, 1);
  assert.deepEqual(f.facade.getMcpServers().map(entry => entry.name), ["one"]);
  await f.integration.ensureStarted(f.ctx);
  await f.commands.get("mcp").handler("status", f.ctx);
  await f.commands.get("mcp").handler("approve", f.ctx);
  assert.equal(f.launches.length, 1, "prompts, status and approval never select dormant servers");
  await f.connect("two");
  assert.equal(f.launches.length, 2);
});

test("missing, disabled, unsupported and unapproved selections never launch or change configuration", async t => {
  const f = await fixture(t, {}, { userServers: {
    disabled: { command: "node", enabled: false }, remote: { url: "https://example.invalid/mcp" },
  } });
  for (const name of ["missing", "disabled", "remote"]) await assert.rejects(f.connect(name), /unavailable/);
  await assert.rejects(f.connect("one extra"), /exact configured/);
  f.write({ project: { command: "node" } });
  await assert.rejects(f.connect("project"), /not approved/);
  assert.equal(f.launches.length, 0);
});

test("disabled live server retires; explicit retry after a failed connection does not affect siblings", async t => {
  const f = await fixture(t, {}, { userServers: { personal: { command: "node" }, sibling: { command: "node" } } });
  const sibling = await f.connect("sibling");
  const open = f.client.openProcess;
  f.client.openProcess = async () => { throw new Error("fixture unavailable"); };
  await assert.rejects(f.connect("personal"), /fixture unavailable/);
  assert.equal(sibling.closed, false);
  f.client.openProcess = open;
  const personal = await f.connect("personal");
  f.writeUser({ personal: { command: "node", enabled: false }, sibling: { command: "node" } });
  await assert.rejects(f.connect("personal"), /unavailable/);
  assert.equal(personal.closed, true);
  assert.equal(sibling.closed, false);
});
