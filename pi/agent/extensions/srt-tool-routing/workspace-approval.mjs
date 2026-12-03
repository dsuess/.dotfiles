import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const fail = (message) => new Error(`Routed MCP approval denied: ${message}`);
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
export function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (object(value)) return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  return value;
}
const digest = (value) => createHash("sha256").update(JSON.stringify(stable(value))).digest("hex");
const snapshotDigest = (snapshot) => digest({ workspace: snapshot.workspace, servers: Object.fromEntries(snapshot.servers.map((server) => [server.entry.name, server])) });
function boundedRead(file, maximum) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > maximum) throw fail("invalid or oversized file");
    const bytes = Buffer.alloc(maximum + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = fs.readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length > maximum) throw fail("file exceeded size limit while reading");
    try { return JSON.parse(bytes.subarray(0, length).toString("utf8")); }
    catch { throw fail("malformed JSON; repair the configuration or approval state before retrying"); }
  } finally { fs.closeSync(fd); }
}
function literal(value, label) {
  if (typeof value !== "string" || value.includes("\0") || value.startsWith("!") || value.startsWith("~") || /\$\{|\$\(/.test(value)) throw fail(`${label}: use literal values, not expansion or command substitution`);
  return value;
}
export function canonicalLocalUrl(value) {
  const raw = literal(value, "url");
  // Check the literal host before WHATWG URL normalizes alternative IPv4 spellings.
  if (!/^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::[0-9]+)?(?:\/|$)/.test(raw) || /[?#\\\s]/.test(raw)) throw fail("HTTP requires a literal loopback URL without credentials, query, or fragment");
  let url;
  try { url = new URL(raw); } catch { throw fail("invalid HTTP URL"); }
  if (url.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(url.hostname) || url.username || url.password) throw fail("invalid loopback endpoint");
  return url.href;
}
const exposures = new Set(["direct", "hidden", "codemode", "codemode-deferred", "deferred"]);

function readDefinitions(file, scope) {
  let source;
  try { source = fs.realpathSync(file); }
  catch (error) { if (error.code === "ENOENT") return { source: file, configs: {} }; throw error; }
  if (scope === "project" && source !== file) throw fail(".pi/mcp.json and its parent must not be symlinks");
  const document = boundedRead(source, 64 * 1024);
  if (fs.realpathSync(file) !== source) throw fail("configuration source changed while reading");
  if (!object(document) || Object.keys(document).some((key) => !["mcpServers", "autoEnableCodemode"].includes(key)) || !object(document.mcpServers)) throw fail("expected an mcpServers object");
  const names = new Set();
  for (const name of Object.keys(document.mcpServers)) {
    const normalized = name.replaceAll("-", "_");
    if (!/^[A-Za-z0-9_-]+$/.test(name) || names.has(normalized)) throw fail("invalid or colliding server name");
    names.add(normalized);
  }
  return { source, configs: document.mcpServers };
}

function normalizeServer(name, config, workspace, source, scope, inheritedSource) {
  if (!object(config) || (config.enabled !== undefined && typeof config.enabled !== "boolean")) throw fail(`${name}: invalid enabled state`);
  if (config.enabled === false) return;
  const http = Object.hasOwn(config, "url");
  const allowed = new Set([...(http ? ["url"] : ["command", "args", "cwd", "env"]), "type", "enabled", "exposure", "toolExposure", "description", "timeout"]);
  const unsupported = Object.keys(config).filter((key) => !allowed.has(key));
  if (unsupported.length || (config.type !== undefined && !(http ? ["http", "streamable-http"] : ["stdio"]).includes(config.type))) throw fail(`${name}: invalid routed transport; remove unsupported fields ${unsupported.join(", ")}`);
  if (config.exposure !== undefined && !exposures.has(config.exposure)) throw fail(`${name}: invalid exposure`);
  if (config.toolExposure !== undefined && (!object(config.toolExposure) || Object.values(config.toolExposure).some((value) => !exposures.has(value)))) throw fail(`${name}: invalid toolExposure`);
  if (config.description !== undefined && typeof config.description !== "string") throw fail(`${name}: invalid description`);
  if (config.timeout !== undefined && (!Number.isFinite(config.timeout) || config.timeout <= 0)) throw fail(`${name}: invalid timeout`);
  let launch, fingerprint, transportConfig;
  if (http) {
    const url = canonicalLocalUrl(config.url);
    launch = { url };
    fingerprint = digest({ name, source, transport: "http", url });
    transportConfig = { ...config, type: "http", url };
  } else {
    const command = literal(config.command, `${name}.command`);
    if (!command) throw fail(`${name}: command is empty`);
    if (config.args !== undefined && !Array.isArray(config.args)) throw fail(`${name}: args must be an array`);
    const args = (config.args ?? []).map((value) => literal(value, `${name}.args`));
    const cwd = fs.realpathSync(path.resolve(workspace, literal(config.cwd ?? workspace, `${name}.cwd`)));
    if (!fs.statSync(cwd).isDirectory()) throw fail(`${name}: cwd is not a directory`);
    if (config.env !== undefined && !object(config.env)) throw fail(`${name}: env must be an object`);
    const env = Object.fromEntries(Object.entries(config.env ?? {}).map(([key, value]) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw fail(`${name}: invalid environment name`);
      return [key, literal(value, `${name}.env`)];
    }));
    const executable = command.includes("/") ? path.resolve(cwd, command) : command;
    launch = { argv: [executable, ...args], cwd, env };
    fingerprint = digest({ name, source, command: executable, args, cwd, env });
    transportConfig = { ...config, command: executable, args, cwd, env };
  }
  // Normalize non-hidden exposure without changing launch authority. No discovery.
  const direct = (value) => value === "hidden" ? "hidden" : "direct";
  const entry = { name, scope, source, config: { ...transportConfig,
    exposure: direct(config.exposure), toolExposure: Object.fromEntries(Object.entries(config.toolExposure ?? {}).map(([key, value]) => [key, direct(value)])) } };
  if (inheritedSource) fingerprint = digest({ fingerprint, inheritedSource });
  return { entry, launch, fingerprint, identity: inheritedSource ? digest({ entry, inheritedSource }) : digest(entry) };
}

/** Project-only compatibility reader used by approval persistence callers. */
export function readWorkspaceServers(ctx) {
  const workspace = fs.realpathSync(ctx.cwd);
  if (ctx.isProjectTrusted?.() !== true) return { workspace, servers: [] };
  const { source, configs } = readDefinitions(path.join(workspace, ".pi/mcp.json"), "project");
  return { workspace, servers: Object.entries(configs).map(([name, config]) => normalizeServer(name, config, workspace, source, "project")).filter(Boolean) };
}

/** User authority is independent of project trust; selected project entries never fall back. */
export function readScopedServers(ctx, agentDir) {
  const workspace = fs.realpathSync(ctx.cwd), errors = [];
  let user = { configs: {} }, project = { configs: {} };
  try { if (agentDir) user = readDefinitions(path.join(agentDir, "mcp.json"), "user"); }
  catch (error) { errors.push(error.message); }
  if (ctx.isProjectTrusted?.() === true) {
    try { project = readDefinitions(path.join(workspace, ".pi/mcp.json"), "project"); }
    catch (error) { return { workspace, servers: [], errors: [...errors, error.message] }; }
  }
  const selected = new Map(Object.entries(user.configs).map(([name, config]) => [name.replaceAll("-", "_"), { name, config, scope: "user", source: user.source }]));
  for (const [name, config] of Object.entries(project.configs)) {
    const key = name.replaceAll("-", "_");
    const base = selected.get(key);
    const overlay = object(config) && Object.keys(config).every((key) => ["enabled", "exposure", "toolExposure"].includes(key));
    selected.set(key, { name, config: overlay && base ? { ...base.config, ...config } : config, scope: "project", source: project.source, inheritedSource: overlay && base ? base.source : undefined });
  }
  const servers = [];
  for (const { name, config, source, scope, inheritedSource } of selected.values()) {
    try {
      const server = normalizeServer(name, config, workspace, source, scope, inheritedSource);
      if (server) servers.push(server);
    } catch (error) { errors.push(`${scope} ${name}: ${error.message}`); }
  }
  return { workspace, servers, errors };
}

/** Private state is deliberately outside agent/ (the Stow tree). */
export class WorkspaceApprovalStore {
  constructor(home = os.homedir()) {
    this.home = fs.realpathSync(home);
    this.directory = path.join(this.home, ".pi/routed-mcp");
    this.file = path.join(this.directory, "approvals.json");
  }
  checkDirectory(create = false) {
    for (const [directory, privateMode] of [[path.join(this.home, ".pi"), false], [this.directory, true]]) {
      try {
        const stat = fs.lstatSync(directory);
        if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & (privateMode ? 0o077 : 0o022))) throw fail("unsafe approval directory");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        if (!create) return false;
        try { fs.mkdirSync(directory, { mode: 0o700 }); }
        catch (creation) { if (creation.code !== "EEXIST") throw creation; }
        return this.checkDirectory(create);
      }
    }
    return true;
  }
  read() {
    if (!this.checkDirectory()) return { version: 1, workspaces: {} };
    try {
      const stat = fs.lstatSync(this.file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() || stat.nlink !== 1 || (stat.mode & 0o077)) throw fail("unsafe approval file");
      const state = boundedRead(this.file, 1024 * 1024);
      if (!object(state) || state.version !== 1 || Object.keys(state).sort().join(",") !== "version,workspaces" || !object(state.workspaces)) throw fail("malformed approval state");
      for (const [workspace, record] of Object.entries(state.workspaces)) {
        if (!path.isAbsolute(workspace) || !object(record) || Object.keys(record).sort().join(",") !== "revision,servers" || typeof record.revision !== "string" || !/^[0-9a-f-]{36}$/.test(record.revision) || !object(record.servers) || Object.entries(record.servers).some(([name, fingerprint]) => !/^[A-Za-z0-9_-]+$/.test(name) || typeof fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(fingerprint))) throw fail("malformed workspace approval");
      }
      return state;
    } catch (error) { if (error.code === "ENOENT") return { version: 1, workspaces: {} }; throw error; }
  }
  async update(mutate) {
    this.checkDirectory(true);
    const lock = path.join(this.directory, "lock");
    let acquired = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      try { fs.mkdirSync(lock, { mode: 0o700 }); acquired = true; break; }
      catch (error) {
        if (error.code !== "EEXIST") throw error;
        try {
          const stat = fs.lstatSync(lock);
          if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw fail("unsafe approval lock");
        } catch (inspection) { if (inspection.code !== "ENOENT") throw inspection; }
        await delay(20);
      }
    }
    if (!acquired) throw fail("approval store is busy; retry after the other writer exits");
    const temporary = path.join(this.directory, `${randomUUID()}.tmp`);
    try {
      const state = this.read();
      mutate(state.workspaces);
      const bytes = Buffer.from(JSON.stringify(state));
      if (bytes.length > 1024 * 1024) throw fail("approval state exceeds its size limit");
      const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      this.checkDirectory();
      // Recheck the target before replacement; never follow an unsafe target.
      this.read();
      fs.renameSync(temporary, this.file);
      const directory = fs.openSync(this.directory, fs.constants.O_RDONLY);
      try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
    } finally {
      fs.rmSync(temporary, { force: true });
      fs.rmdirSync(lock);
    }
  }
  approve(snapshot, verify = () => snapshot) {
    return this.update((workspaces) => {
      if (snapshotDigest(snapshot) !== snapshotDigest(verify())) throw fail("configuration changed before saving approval; retry /mcp approve");
      workspaces[snapshot.workspace] = { revision: randomUUID(), servers: Object.fromEntries(snapshot.servers.filter((server) => server.entry.scope === "project").map((server) => [server.entry.name, server.fingerprint])) };
    });
  }
  revoke(workspace) { return this.update((workspaces) => { delete workspaces[workspace]; }); }
  matching(snapshot) {
    const record = this.read().workspaces[snapshot.workspace];
    return snapshot.servers.filter((server) => server.entry.scope === "project" && record?.servers[server.entry.name] === server.fingerprint).map((server) => ({ ...server, revision: record.revision }));
  }
}

export function createWorkspaceApproval({ store = new WorkspaceApprovalStore(), agentDir, read = (ctx) => readScopedServers(ctx, agentDir) } = {}) {
  let context;
  let attempted = false;
  let error;
  let session;
  const snapshot = () => read(context);
  const projectSnapshot = () => { const current = snapshot(); return { ...current, servers: current.servers.filter((server) => server.entry.scope === "project") }; };
  const load = (ctx) => {
    if (ctx) context = ctx;
    try {
      const current = snapshot();
      const errors = [...(current.errors ?? [])];
      let approved = [];
      try { approved = store.matching(current); } catch (cause) { errors.push(cause.message); }
      const servers = [...current.servers.filter((server) => server.entry.scope === "user"), ...approved];
      if (servers.length < current.servers.length) errors.push("Project MCP needs routed approval; use /mcp approve in an interactive terminal session");
      error = errors.join("\n") || undefined;
      return { ...current, servers, errors };
    }
    catch (cause) { error = cause.message; return { workspace: context?.cwd, servers: [], errors: [error] }; }
  };
  return {
    async initialize(ctx, retry = false, signal, onApproval = () => {}) {
      if (signal?.aborted) return;
      context = ctx;
      if (retry || (ctx.sessionManager && session !== ctx.sessionManager)) attempted = false;
      session = ctx.sessionManager;
      try {
        const current = projectSnapshot();
        const approved = store.matching(current);
        if (!current.servers.length || approved.length === current.servers.length || attempted || !ctx.hasUI || ctx.mode !== "tui") return;
        attempted = true;
        onApproval(true);
        // Arguments and literal env can contain credentials. Only show executable,
        // argument count, working directory, and environment variable names.
        const summary = current.servers.map(({ entry, launch }) => launch.url ? `${entry.name}: ${launch.url} (host HTTP proxy access; not SRT)` : `${entry.name}: ${launch.argv[0]} (${launch.argv.length - 1} arguments)\ncwd: ${launch.cwd}\nenv names: ${Object.keys(launch.env).join(", ") || "none"}`).join("\n\n");
        if (!await ctx.ui.confirm("Approve routed project MCP?", `${current.workspace}\n\n${summary}\n\nStdio launchers can change without reapproval and remain sandboxed. HTTP authorizes host proxy access only; proxy operations are outside SRT. No OAuth or filesystem grants. Non-hidden tools are exposed directly.`, { signal })) return;
        if (signal?.aborted) return;
        const after = projectSnapshot();
        if (snapshotDigest(current) !== snapshotDigest(after)) throw fail("configuration changed during confirmation; use /mcp approve to retry");
        await store.approve(after, projectSnapshot);
        error = undefined;
      } catch (cause) { error = cause.message; if (!signal?.aborted) ctx.ui?.notify?.(error, "warning"); }
      finally { onApproval(false); }
    },
    load,
    validate(server) {
      const current = load().servers.find((candidate) => candidate.entry.name === server.entry.name);
      if (!current || current.revision !== server.revision || current.fingerprint !== server.fingerprint || current.identity !== server.identity) throw fail("approval or configuration changed; reload/reconnect current user configuration or approve project configuration");
      return current.launch;
    },
    status() {
      try {
        const current = snapshot();
        const previousError = error;
        const loaded = load();
        const projects = current.servers.filter((server) => server.entry.scope === "project");
        return `${current.workspace}: ${loaded.servers.filter((server) => server.entry.scope === "project").length}/${projects.length} project servers approved (stdio / local HTTP). Non-hidden tools: direct exposure.\n${current.servers.map((server) => `${server.entry.name} [${server.entry.scope}] (${server.launch.url ?? "sandboxed stdio"}): ${server.entry.scope === "user" ? "user-configured eligible" : loaded.servers.some((approved) => approved.entry.name === server.entry.name) ? "approved" : "approval required"}`).join("\n")}\n/mcp approve and /mcp revoke affect project authority only. Disable or remove user entries in the user mcp.json; /reload or reconnect to refresh.\n${previousError ?? error ?? ""}`;
      } catch (cause) { return cause.message; }
    },
    async revoke() { await store.revoke(fs.realpathSync(context.cwd)); },
  };
}
