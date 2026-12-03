import { preparation, observeConnection } from "./preparation.mjs";
import { readReviewedSerena, validateReviewedEntry, SERENA_INSPECTION_TOOLS } from "./serena-profile.mjs";
import { ApprovedHttpTransport } from "./http-transport.mjs";
import { RoutedMcpTransport } from "./mcp-transport.mjs";
import { createAsyncWorkspaceApproval } from "./async-authority.mjs";
import { stable } from "./workspace-approval.mjs";

const same = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
const prefix = (name) => `mcp__${name.replaceAll("-", "_")}__`;
const inspectionNames = new Set(SERENA_INSPECTION_TOOLS.map((name) => `mcp__serena__${name}`));

/** Only eligible user and approved project entries reach the upstream manager's routed transport. */
export function installReviewedMcp(pi, { factory, connect, createHttpTransport, prepareLoadout, canDeclare = () => true, onToolsChanged = () => {}, approval = createAsyncWorkspaceApproval() }) {
  let context;
  let managerCommand;
  let startManager;
  let stopManager;
  let reconnecting;
  let initialization;
  let preparationTask;
  let registrationsChanged;
  const shutdown = new AbortController();
  const dynamicEntries = new Set();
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
  let configuredEntries = [];
  const transports = new Map();
  const records = new Map();
  const live = (record) => Boolean(record && record.desiredDirect && transports.get(record.server.entry.name) === record.transport && !record.transport.closed && record.transport.channel && record.transport.channel.policyGeneration === record.transport.client.policyGeneration);
  const inspection = new Map();
  const isInspection = (record) => {
    if (record?.server.entry.scope !== "project" || record?.server.launch.url || !live(record) || !inspectionNames.has(record.definition.name)) return false;
    return inspection.get(record.server)?.has(record.definition.name.slice(prefix("serena").length)) === true;
  };
  const validateServer = async server => {
    await approval.validate(server);
    if (retired) throw new Error("Routed MCP runtime retired");
    if (server.entry.scope !== "project" || server.launch.url || server.entry.name !== "serena") return;
    try {
      const reviewed = approval.inspection
        ? await approval.inspection(server, context.cwd, context?.isProjectTrusted?.() === true)
        : (() => { const entry = readReviewedSerena({ cwd: context.cwd, projectTrusted: context?.isProjectTrusted?.() === true }); return { entry, launch: validateReviewedEntry(entry, context.cwd) }; })();
      inspection.set(server, new Set(same(reviewed.launch, server.launch) ? Object.entries(reviewed.entry.config.toolExposure).filter(([, exposure]) => exposure === "direct").map(([name]) => name) : []));
    } catch { inspection.delete(server); }
  };

  const register = (record) => {
    const exposure = live(record) && canDeclare(record.definition.name, isInspection(record)) ? "direct" : "hidden";
    pi.registerTool({ ...record.definition, exposure, prepareLoadout, execute: async (...args) => {
      if (records.get(record.definition.name) !== record || !live(record)) throw new Error("Routed MCP tool authority is retired");
      try { await validateServer(record.server); }
      catch (error) { void record.transport.close().catch(() => {}); throw error; }
      if (records.get(record.definition.name) !== record || !live(record)) throw new Error("Routed MCP tool authority retired during validation");
      if (!canDeclare(record.definition.name, isInspection(record))) throw new Error("Planning mode blocks unreviewed routed MCP tools");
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
      void Promise.resolve().then(() => approval.initialize(ctx, false, shutdown.signal, state => { awaitingApproval = state; publishPreparation(); })).then(async () => {
        if (!retired) await registrationsChanged?.({ type: "mcp_servers_change" }, ctx);
      }).catch(error => { if (!retired) ctx.ui?.notify?.(`MCP approval unavailable: ${error.message}`, "warning"); });
    })();
    return initialization;
  };
  const restart = async (ctx) => {
    await initialization;
    await close();
    await stopManager?.({ reason: "reload" }, ctx);
    initialization = null;
    await ensureStarted(ctx);
  };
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
      stopManager = handler;
      return pi.on(name, async (event, ctx) => {
        retired = true;
        shutdown.abort();
        if (preparationTask) clearImmediate(preparationTask);
        await close();
        await initialization?.catch(() => {});
        if (initialization) await handler(event, ctx);
        await approval.close?.();
      });
    }
    if (name === "before_agent_start") return pi.on(name, async (event, ctx) => {
      await ensureStarted(ctx).catch(error => ctx.ui?.notify?.(`MCP unavailable: ${error.message}`, "warning"));
      // Preserve upstream's bounded direct-server readiness and section projection.
      preparation(pi, "prompt", "waiting for MCP");
      try { return await handler(event, ctx); }
      finally { preparation(pi, "prompt", null); }
    });
    return pi.on(name, handler);
  };
  facade.registerCommand = (name, command) => {
    if (name !== "mcp") return pi.registerCommand(name, command);
    managerCommand = command;
    pi.registerCommand(name, { ...command, description: "Routed MCP: user eligibility, project approval, status, reconnect",
      handler: async (args, ctx) => {
        const action = args.trim();
        if (action === "approval" || action === "status") { ctx.ui.notify(await approval.status(), "info"); return; }
        if (action === "approve") {
          if (!ctx.hasUI || ctx.mode !== "tui") throw new Error("Routed MCP approval requires an interactive terminal session");
          await ctx.waitForIdle?.();
          await approval.initialize(ctx, true);
          await restart(ctx);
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
        if (/^reconnect(?:\s|$)/.test(action)) {
          await approval.refresh?.(ctx);
          const current = approval.load(ctx).servers.map((server) => server.entry);
          // Upstream reconnect retains its original entry. Refresh the manager
          // when configuration changed, rather than reusing stale authority.
          if (!same(current, configuredEntries)) {
            await ctx.waitForIdle?.();
            await restart(ctx);
            ctx.ui.notify(await approval.status(), "info");
            return;
          }
        }
        await ensureStarted(ctx);
        ctx.ui.notify(await approval.status(), "info");
        return command.handler(args, ctx);
      } });
  };
  // Upstream's dynamic registration boundary adds newly approved definitions
  // without restarting eligible connections or resetting its first-prompt wait.
  facade.getMcpServers = () => retired ? [] : approval.load(context).servers
    .filter(server => !configuredEntries.some(entry => entry.name === server.entry.name))
    .map(server => { dynamicEntries.add(server.entry.name); return { name: server.entry.name, config: server.entry.config, extensionPath: server.entry.source }; });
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
      // channel or resurrect a withdrawn offering on planning exit.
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
      configuredEntries = loaded.servers.map((server) => server.entry);
      connections.clear();
      dynamicEntries.clear();
      for (const entry of configuredEntries) connections.set(entry.name, "connecting");
      if (loaded.errors?.length) connections.set("configuration", "unavailable");
      publishPreparation();
      return { servers: configuredEntries, errors: loaded.errors ?? [], autoEnableCodemode: false };
    },
    createTransport: (entry, cwd, authProvider) => {
      if (authProvider && !("url" in entry.config)) throw new Error("Routed MCP does not admit authentication transports");
      const server = approval.load().servers.find((candidate) => candidate.entry.name === entry.name);
      const expected = entry.scope === "extension" && dynamicEntries.has(entry.name) ? { ...server?.entry, scope: "extension" } : server?.entry;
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
      const record = records.get(tool.name);
      return Boolean(live(record) && tool.parameters === record.definition.parameters && tool.exposure === "direct" && canDeclare(tool.name, isInspection(record)));
    },
    isInspection: (name) => isInspection(records.get(name)),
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
    ensureConnected: async (ctx) => {
      try { await ensureStarted(ctx ?? context); }
      catch (error) {
        if (!retired) { preparation(pi, "mcp", "unavailable"); (ctx ?? context)?.ui?.notify?.(`MCP unavailable: ${error.message}`, "warning"); }
        return; // Optional MCP failure is not a permanent core-execution gate.
      }
      if (!managerCommand || !context) return;
      if (!reconnecting) reconnecting = (async () => {
        // No automatic retry after revocation/config changes. Only a still
        // matching approval can authorize a fresh connection; calls never replay.
        for (const transport of transports.values()) if (transport.closed) {
          try { await validateServer(transport.server); } catch { continue; }
          await managerCommand.handler(`reconnect ${transport.server.entry.name}`, ctx);
        }
      })().finally(() => { reconnecting = null; });
      await reconnecting;
    },
    syncDeclarations: () => { for (const record of records.values()) register(record); onToolsChanged(); },
    close,
  };
}
