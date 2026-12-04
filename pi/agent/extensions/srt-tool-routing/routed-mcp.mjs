import { preparation, observeConnection } from "./preparation.mjs";
import { ApprovedHttpTransport } from "./http-transport.mjs";
import { RoutedMcpTransport } from "./mcp-transport.mjs";
import { createAsyncWorkspaceApproval } from "./async-authority.mjs";
import { stable } from "./workspace-approval.mjs";

const same = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
const prefix = (name) => `mcp__${name.replaceAll("-", "_")}__`;

/** Only eligible user and approved project entries reach the upstream manager's routed transport. */
export function installReviewedMcp(pi, { factory, connect, createHttpTransport, prepareLoadout, onToolsChanged = () => {}, onLoaded = async () => {}, approval = createAsyncWorkspaceApproval(), allowConnect = true }) {
  let context;
  let startManager;
  let selectionQueue = Promise.resolve();
  let connectionSignal;
  let initialization;
  let preparationTask;
  let registrationsChanged;
  const shutdown = new AbortController();
  const selected = new Map();
  const connections = new Map();
  let awaitingApproval = false;
  const publishPreparation = () => {
    if (retired) return;
    const states = [...connections.values()];
    preparation(pi, "mcp", [
      ...(awaitingApproval ? ["approval"] : []),
      ...(states.includes("connecting") ? ["connecting"] : []),
      ...(states.includes("unavailable") ? ["unavailable"] : []),
      ...(states.length && states.every(state => state === "connected") ? ["connected"] : []),
    ].join(" + ") || null);
  };
  let retired = false;
  const transports = new Map();
  const records = new Map();
  const live = (record) => Boolean(record && record.desiredDirect && transports.get(record.server.entry.name) === record.transport && !record.transport.closed && record.transport.channel && record.transport.channel.policyGeneration === record.transport.client.policyGeneration);
  const validateServer = async server => {
    await approval.validate(server);
    if (retired) throw new Error("Routed MCP runtime retired");
  };

  const register = (record) => {
    const exposure = live(record) ? "direct" : "hidden";
    pi.registerTool({ ...record.definition, exposure, prepareLoadout, execute: async (...args) => {
      if (records.get(record.definition.name) !== record || !live(record)) throw new Error("Routed MCP tool authority is retired");
      try { await validateServer(record.server); }
      catch (error) { void record.transport.close().catch(() => {}); throw error; }
      if (records.get(record.definition.name) !== record || !live(record)) throw new Error("Routed MCP tool authority retired during validation");
      return record.definition.execute(...args);
    } });
  };
  const retire = (transport) => {
    for (const record of records.values()) if (record.transport === transport) register(record);
    onToolsChanged();
  };
  const close = async () => { await Promise.all([...transports.values()].map((transport) => transport.close())); };
  const ensureStarted = (ctx) => {
    if (retired) return Promise.reject(new Error("Routed MCP runtime retired"));
    if (!initialization) initialization = (async () => {
      context = ctx;
      if (retired) throw new Error("Routed MCP runtime retired");
      await approval.refresh?.(ctx);
      if (retired) throw new Error("Routed MCP runtime retired");
      await startManager?.({ reason: "startup" }, ctx);
      // Eligible connections do not wait behind a project approval dialog.
      void Promise.resolve().then(() => approval.initialize(ctx, false, shutdown.signal, state => { awaitingApproval = state; publishPreparation(); })).catch(error => { if (!retired) ctx.ui?.notify?.(`MCP approval unavailable: ${error.message}`, "warning"); });
    })();
    return initialization;
  };
  // Serialize manager registration changes, including simultaneous model calls.
  // Repeated requests reuse the completed connection; failed attempts are retried
  // only by another explicit request, never by an ordinary prompt.
  const selectServer = (name, ctx, signal, force = false) => {
    const task = selectionQueue.then(async () => {
      signal?.throwIfAborted();
      if (!allowConnect) throw new Error("MCP connections are unavailable in this child tool allowlist");
      if (typeof name !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(name)) throw new Error("Use an exact configured MCP server name from mcp_list");
      await ensureStarted(ctx);
      await approval.refresh?.(ctx);
      signal?.throwIfAborted();
      const server = approval.load(ctx).servers.find(candidate => candidate.entry.name === name);
      const previous = transports.get(name);
      if (!server) {
        await previous?.close();
        selected.delete(name);
        await registrationsChanged?.({ type: "mcp_servers_change" }, ctx);
        throw new Error(`MCP server "${name}" is unavailable: missing, disabled, unsupported, or not approved. Inspect mcp_list and /mcp status; project approval requires /mcp approve.`);
      }
      await validateServer(server);
      const old = selected.get(name);
      const current = old && same(old, server) && previous && !previous.closed && previous.channel?.policyGeneration === previous.client?.policyGeneration;
      if (!force && current && connections.get(name) === "connected") return;
      // Withdraw the old manager entry before adding its replacement, even when
      // its config is identical (connection failure or policy retirement).
      if (old) {
        await previous?.close();
        selected.delete(name);
        await registrationsChanged?.({ type: "mcp_servers_change" }, ctx);
      }
      signal?.throwIfAborted();
      await validateServer(server);
      connectionSignal = AbortSignal.any([shutdown.signal, ...(signal ? [signal] : []),
        AbortSignal.timeout(Math.max(1, Math.ceil(Math.min(server.entry.config.timeout ?? 60, 60) * 1000)))]);
      const cancel = () => { void transports.get(name)?.close().catch(() => {}); };
      connectionSignal.addEventListener("abort", cancel, { once: true });
      selected.set(name, server);
      try {
        await registrationsChanged?.({ type: "mcp_servers_change" }, ctx);
        connectionSignal.throwIfAborted();
        await validateServer(server);
        const transport = transports.get(name);
        if (!transport || transport.closed || connections.get(name) !== "connected") throw new Error(`MCP server "${name}" failed to connect. Inspect /mcp and retry mcp_connect when ready.`);
      } catch (error) {
        await transports.get(name)?.close();
        selected.delete(name);
        await registrationsChanged?.({ type: "mcp_servers_change" }, ctx);
        throw error;
      } finally {
        connectionSignal.removeEventListener("abort", cancel);
        connectionSignal = undefined;
      }
    });
    selectionQueue = task.catch(() => {});
    return task;
  };
  const loader = {
    name: "mcp_connect",
    label: "Connect MCP server",
    description: "Connect one configured, enabled, eligible MCP server on demand and load its tools for the next turn. Use the exact server name from its skill or mcp_list. Reuses live connections; never grants project approval or enables disabled servers.",
    exposure: "direct",
    executionMode: "sequential",
    parameters: { type: "object", properties: { server: { type: "string", minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9_-]+$" } }, required: ["server"], additionalProperties: false },
    prepareLoadout,
    async execute(_id, { server }, signal, _onUpdate, ctx) {
      await selectServer(server, ctx ?? context, signal);
      await onLoaded();
      const toolCount = [...records.values()].filter(record => record.server.entry.name === server && live(record)).length;
      return { content: [{ type: "text", text: `Connected to ${server}. ${toolCount} tools available on the next turn. The connection is reused for this session.` }], details: { server, toolCount } };
    },
  };
  if (allowConnect) pi.registerTool(loader);
  const facade = Object.create(pi);
  facade.on = (name, handler) => {
    if (name === "session_start") {
      startManager = handler;
      return pi.on(name, (_event, ctx) => {
        context = ctx;
        preparation(pi, "mcp", "starting");
        preparationTask = setImmediate(() => {
          preparationTask = null;
          if (!retired) void ensureStarted(ctx).catch(error => ctx.ui?.notify?.(`MCP unavailable: ${error.message}`, "warning"));
        });
      });
    }
    if (name === "mcp_servers_change") { registrationsChanged = handler; return; }
    if (name === "session_shutdown") {
      return pi.on(name, async (event, ctx) => {
        retired = true;
        shutdown.abort();
        if (preparationTask) clearImmediate(preparationTask);
        await close();
        await selectionQueue;
        await initialization?.catch(() => {});
        if (initialization) await handler(event, ctx);
        await approval.close?.();
      });
    }
    if (name === "before_agent_start") return pi.on(name, async (event, ctx) => {
      await ensureStarted(ctx).catch(error => ctx.ui?.notify?.(`MCP unavailable: ${error.message}`, "warning"));
      // An empty manager has nothing to wait for. Loaded servers retain upstream
      // prompt section projection without selecting any dormant server.
      preparation(pi, "prompt", "waiting for MCP");
      try { return await handler(event, ctx); }
      finally { preparation(pi, "prompt", null); }
    });
    return pi.on(name, handler);
  };
  facade.registerCommand = (name, command) => {
    if (name !== "mcp") return pi.registerCommand(name, command);
    pi.registerCommand(name, { ...command, description: "Routed MCP: status, project approval, connect <server>, reconnect <server>",
      handler: async (args, ctx) => {
        const action = args.trim();
        if (action === "approval" || action === "status") { ctx.ui.notify(await approval.status(), "info"); return; }
        if (action === "approve") {
          if (!ctx.hasUI || ctx.mode !== "tui") throw new Error("Routed MCP approval requires an interactive terminal session");
          await ctx.waitForIdle?.();
          await approval.initialize(ctx, true);
          await approval.refresh?.(ctx);
          ctx.ui.notify(await approval.status(), "info");
          return;
        }
        if (action === "revoke") {
          if (!ctx.hasUI || ctx.mode !== "tui") throw new Error("Routed MCP revocation requires an interactive terminal session");
          await ctx.waitForIdle?.();
          await approval.revoke();
          await Promise.all([...transports.values()].filter((transport) => transport.server.entry.scope === "project").map((transport) => transport.close()));
          ctx.ui.notify(await approval.status(), "info");
          return;
        }
        const match = /^(?:connect|reconnect)\s+([A-Za-z0-9_-]+)$/.exec(action);
        if (match) {
          await selectServer(match[1], ctx, undefined, action.startsWith("reconnect"));
          await onLoaded();
          ctx.ui.notify(`Connected to ${match[1]}.`, "info");
          return;
        }
        await ensureStarted(ctx);
        ctx.ui.notify(await approval.status(), "info");
        return command.handler(args, ctx);
      } });
  };
  // Only explicitly selected, scope-validated definitions reach the manager.
  // This is not pi.registerMcpServer: arbitrary extension registrations stay denied.
  facade.getMcpServers = () => retired ? [] : [...selected.values()]
    .map(({ entry }) => ({ name: entry.name, config: entry.config, extensionPath: entry.source }));
  facade.setActiveTools = (requested) => {
    // Manager refreshes may withdraw only their own declarations, never reset
    // core tools, host adapters, or another server's independently live tools.
    const wanted = new Set(requested);
    pi.setActiveTools(pi.getActiveTools().filter((name) => !records.has(name) || wanted.has(name) || live(records.get(name))));
  };
  facade.registerTool = (definition) => {
    const transport = [...transports.values()].find((candidate) => definition.name.startsWith(prefix(candidate.server.entry.name)));
    if (!transport) return; // No resources or discovery plumbing.
    const previous = records.get(definition.name);
    if (definition.exposure === "hidden") {
      // Upstream uses hideTools on reconnect; never bind a withdrawal to a new
      // channel or resurrect a withdrawn offering during declaration refresh.
      if (previous) { previous.desiredDirect = false; register(previous); onToolsChanged(); }
      return;
    }
    if (transport.closed || definition.exposure !== "direct") return;
    const record = { definition, desiredDirect: true, transport, server: transport.server, cwd: transport.cwd };
    records.set(definition.name, record);
    register(record);
    onToolsChanged();
  };
  factory({
    loadConfig: (ctx) => {
      context = ctx;
      const loaded = approval.load(ctx);
      connections.clear();
      if (loaded.errors?.length) connections.set("configuration", "unavailable");
      publishPreparation();
      return { servers: [], errors: loaded.errors ?? [], autoEnableCodemode: false };
    },
    createTransport: (entry, cwd, authProvider) => {
      if (retired) throw new Error("Routed MCP runtime retired");
      connectionSignal?.throwIfAborted();
      if (authProvider && !("url" in entry.config)) throw new Error("Routed MCP does not admit authentication transports");
      const server = selected.get(entry.name);
      const expected = server && { name: server.entry.name, config: server.entry.config, source: server.entry.source, scope: "extension" };
      if (!server || !same(entry, expected) || cwd !== context.cwd) throw new Error("Routed MCP server configuration provenance does not match approval");
      const previous = transports.get(entry.name);
      if (previous && !previous.closed) throw new Error("Routed MCP previous process must retire before reconnect");
      const Transport = server.launch.url ? ApprovedHttpTransport : RoutedMcpTransport;
      const next = new Transport({ connect, createHttpTransport, timeoutMs: Math.max(1, Math.ceil(Math.min((entry.config.timeout ?? 60) * 1000, 60_000))), validate: () => validateServer(server).then(() => server.launch), onRetire: () => retire(next) });
      connections.set(entry.name, "connecting");
      publishPreparation();
      observeConnection(next, state => {
        if (!retired && transports.get(entry.name) === next) { connections.set(entry.name, state); publishPreparation(); }
      });
      next.server = server;
      next.cwd = cwd;
      transports.set(entry.name, next);
      return next;
    },
    updateConfig: () => { throw new Error("Routed MCP configuration is read-only here; edit user mcp.json and reload/reconnect, or project .pi/mcp.json and use /mcp approve. /mcp revoke affects project authority only"); },
    openUrl: () => { throw new Error("Routed MCP does not admit HTTP/OAuth or browser actions"); },
  })(facade);
  return {
    isAdmitted: (tool) => {
      if (tool.name === loader.name) return allowConnect && !retired && tool.parameters === loader.parameters && tool.exposure === "direct";
      const record = records.get(tool.name);
      return Boolean(live(record) && tool.parameters === record.definition.parameters && tool.exposure === "direct");
    },
    validateCurrent: async () => {
      let valid = false;
      for (const transport of transports.values()) {
        if (transport.closed) continue;
        try {
          await validateServer(transport.server);
          if (transport.channel && transport.channel.policyGeneration !== transport.client.policyGeneration) throw new Error("Routed MCP policy generation retired");
          valid = true;
        } catch { void transport.close().catch(() => {}); }
      }
      return valid;
    },
    ensureStarted,
    syncDeclarations: () => { if (allowConnect && !retired) pi.registerTool(loader); for (const record of records.values()) register(record); onToolsChanged(); },
    close,
  };
}
