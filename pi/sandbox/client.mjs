import { randomBytes } from "node:crypto";
import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { discoverRepositoryScope } from "./repository-scope.mjs";
import { atomicJson, processMatches, processStartIdentity, readPrivateJson, sourceDigest, validateDescriptor, validateManifest } from "./capability.mjs";
import { encodeFrame, FrameDecoder, makeRequest, validateResponse } from "./protocol.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const controller = path.join(HERE, "controller.mjs");
const sourceFiles = [controller, path.join(HERE, "capability.mjs"), path.join(HERE, "protocol.mjs"), path.join(HERE, "stdio-sessions.mjs"), path.join(HERE, "managed-exec.mjs"), path.join(HERE, "operation-helper.mjs"), path.join(HERE, "host-configuration.mjs"), path.join(HERE, "filesystem-grants.mjs"), path.join(HERE, "filesystem-configuration.mjs"), path.join(HERE, "client-policy.mjs"), path.join(HERE, "srt-policy.mjs"), path.join(HERE, "docker-sidecar.mjs"), path.join(HERE, "docker-client-env.mjs"), path.join(HERE, "temp-command.mjs"), path.join(HERE, "srt-compatibility-canary.mjs"), path.join(HERE, "apply-srt-workspace-write-patch.mjs"), path.join(HERE, "package.json"), path.join(HERE, "package-lock.json")];
// Darwin limits AF_UNIX paths to 104 bytes; do not put controller sockets in
// the otherwise conventional, but too long, ~/Library/Caches hierarchy.
const privateRoot = (key) => path.join("/tmp", `pi-srt-${process.getuid()}`, "c", key);
const CONTROL_TIMEOUT_MS = 30_000;
const POLICY_TIMEOUT_MS = 60_000;
const DOCKER_RESET_TIMEOUT_MS = 120_000;
const FILESYSTEM_TIMEOUT_MS = 90_000;
const TRANSPORT_GRACE_MS = 30_000;
const MAX_CONSECUTIVE_CONTROL_TIMEOUTS = 3;
const brokerRootFor = (key) => path.join("/tmp", `pi-srt-${process.getuid()}`, "b", key);
function privateDirectory(directory) { fs.mkdirSync(directory, { recursive: true, mode: 0o700 }); fs.chmodSync(directory, 0o700); return directory; }
function stateIsUsable(descriptor) {
  try { const manifest = readPrivateJson(descriptor.manifestPath); const capability = validateDescriptor(readPrivateJson(descriptor.capabilityPath)); const socket = fs.lstatSync(descriptor.socketPath); return validateManifest(manifest, capability) && capability.sourceDigest === descriptor.sourceDigest && capability.workspaceKey === descriptor.workspaceKey && capability.workspaceRoot === descriptor.workspaceRoot && socket.isSocket() && (socket.mode & 0o077) === 0 ? capability : null; } catch { return null; }
}
function removeStale(descriptor) { for (const file of [descriptor.socketPath, descriptor.manifestPath, descriptor.capabilityPath]) fs.rmSync(file, { force: true }); }
function controllerProcesses(output) {
  const matches = [];
  for (const line of String(output).split("\n")) {
    const found = line.match(/^\s*(\d+)\s+.*?\s(\/[^\s]+\/controller\.mjs)\s+([A-Za-z0-9+/=]+)\s*$/);
    if (!found) continue;
    try { if (fs.realpathSync.native(found[2]) !== fs.realpathSync.native(controller)) continue; } catch { continue; }
    try { matches.push({ pid: Number(found[1]), descriptor: validateDescriptor(JSON.parse(Buffer.from(found[3], "base64").toString("utf8"))) }); } catch {}
  }
  return matches;
}
function removeOrphanControllers(workspaceKey, keepPid = null) {
  let output = ""; try { output = execFileSync("/bin/ps", ["-axo", "pid=,command="], { encoding: "utf8" }); } catch { return; }
  const stopped = [];
  for (const item of controllerProcesses(output)) {
    if (item.descriptor.workspaceKey !== workspaceKey || item.pid === keepPid) continue;
    const identity = processStartIdentity(item.pid);
    if (!identity || !processMatches(item.pid, identity)) continue;
    try { process.kill(item.pid, "SIGTERM"); stopped.push({ pid: item.pid, identity }); } catch {}
  }
  for (let attempt = 0; attempt < 50 && stopped.some((item) => processMatches(item.pid, item.identity)); attempt += 1) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
  if (stopped.some((item) => processMatches(item.pid, item.identity))) throw new Error("orphaned controller did not stop");
  return stopped.length;
}
function descriptorFor(launchDir) {
  const scope = discoverRepositoryScope({ launchDirectory: launchDir, pathValue: process.env.PATH });
  const runtimeRoot = privateDirectory(privateRoot(scope.workspaceKey)); const brokerRoot = privateDirectory(brokerRootFor(scope.workspaceKey));
  const base = { version: 2, workspaceKey: scope.workspaceKey, workspaceRoot: fs.realpathSync(scope.canonicalWorkspaceRoot), bareCommonDirectory: scope.bareCommonDirectory ? fs.realpathSync(scope.bareCommonDirectory) : null, runtimeRoot, brokerRoot, socketPath: path.join(runtimeRoot, "controller.sock"), dockerSocket: path.join(brokerRoot, "docker.sock"), manifestPath: path.join(runtimeRoot, "manifest.json"), capabilityPath: path.join(runtimeRoot, "capability.json"), sourceDigest: sourceDigest(sourceFiles), generation: 1 };
  const existing = stateIsUsable(base);
  if (existing) {
    let pid = null; try { pid = readPrivateJson(base.manifestPath).pid; } catch {}
    if (removeOrphanControllers(base.workspaceKey, pid) === 0) return existing;
  }
  try {
    const manifest = readPrivateJson(base.manifestPath);
    // A live controller from a different reviewed source generation is stale,
    // not reusable. Terminate only the PID proven by its start identity before
    // atomically replacing its state.
    if (processMatches(manifest.pid, manifest.processStartIdentity)) {
      process.kill(manifest.pid, "SIGTERM");
      for (let attempt = 0; attempt < 50 && processMatches(manifest.pid, manifest.processStartIdentity); attempt += 1) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
      if (processMatches(manifest.pid, manifest.processStartIdentity)) throw new Error("stale controller did not stop");
    }
  } catch (error) { if (error?.message === "stale controller did not stop") throw error; }
  removeOrphanControllers(base.workspaceKey);
  removeStale(base); return { ...base, token: randomBytes(32).toString("hex") };
}
function start(descriptor) { if (stateIsUsable(descriptor)) return null; const child = spawn(process.execPath, [controller, Buffer.from(JSON.stringify(descriptor)).toString("base64")], { detached: true, stdio: "ignore", cwd: descriptor.workspaceRoot, env: process.env }); child.unref(); return child.pid; }
function waitForPublishedState(descriptor) {
  let ready;
  for (let attempt = 0; attempt < 750; attempt += 1) {
    ready = stateIsUsable(descriptor); if (ready) return ready;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
  throw new Error("controller did not publish ready state");
}
function withStartupLock(workspaceKey, operation) {
  const runtimeRoot = privateDirectory(privateRoot(workspaceKey)); const lock = path.join(runtimeRoot, "startup.lock");
  const staleMs = 10_000;
  const deadline = Date.now() + staleMs + 5_000;
  while (Date.now() < deadline) {
    try {
      fs.mkdirSync(lock, { mode: 0o700 });
      try { return operation(); } finally { fs.rmSync(lock, { recursive: true, force: true }); }
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > staleMs) { fs.rmSync(lock, { recursive: true, force: true }); continue; } } catch {}
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  throw new Error("timed out waiting for controller startup lock");
}
// Keep synchronous trusted bootstrap (filesystem locks, process inspection and
// publication polling) outside Pi's UI thread. Do not kill the helper on abort:
// collect its descriptor and retire only the controller it actually started.
export function beginControllerStartupAsync({ launchDirectory = process.cwd(), signal } = {}) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [path.join(HERE, "client-cli.mjs"), "preflight", "--launch-dir", launchDirectory],
      { maxBuffer: 1024 * 1024 }, (error, stdout) => {
        if (error) return reject(error);
        try {
          const descriptor = validateDescriptor(JSON.parse(Buffer.from(stdout, "base64").toString("utf8")));
          if (signal?.aborted) { stopStartedController(descriptor); signal.throwIfAborted(); }
          resolve(descriptor);
        } catch (failure) { reject(failure); }
      });
  });
}

export function beginControllerStartup({ launchDirectory }) {
  const scope = discoverRepositoryScope({ launchDirectory, pathValue: process.env.PATH });
  return withStartupLock(scope.workspaceKey, () => {
    const descriptor = descriptorFor(launchDirectory);
    const startupPid = start(descriptor);
    try { return { ...waitForPublishedState(descriptor), ...(startupPid ? { startupPid } : {}) }; }
    catch (error) {
      if (startupPid) { try { process.kill(startupPid, "SIGTERM"); } catch {} }
      throw error;
    }
  });
}
export class ControllerClient {
  constructor(descriptor) {
    this.descriptor = validateDescriptor({ ...descriptor });
    this.policyGeneration = descriptor.policyGeneration;
    this.sequence = 0;
    this.pending = new Map();
    this.processStreams = new Map();
    this.renewalAuthority = null;
    this.renewal = null;
    this.leaseEpoch = 0;
    this.terminalError = null;
    this.terminalListeners = new Set();
    this.readySettled = false;
    this.consecutiveControlTimeouts = 0;
    this.socket = net.createConnection(descriptor.socketPath);
    this.ready = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.socket.once("connect", () => {
      if (this.terminalError) return;
      this.readySettled = true;
      this.resolveReady();
    });
    this.socket.on("error", () => this.terminate("socket error"));
    this.socket.on("close", () => this.terminate("peer closed"));
    const decoder = new FrameDecoder((frame) => {
      this.consecutiveControlTimeouts = 0;
      const response = validateResponse(frame);
      const processStream = this.processStreams.get(response.id);
      if (response.type === "event" && processStream) {
        if (response.event === "exit") this.processStreams.delete(response.id);
        processStream(response.event, Buffer.from(response.data, "base64"));
        return;
      }
      const item = this.pending.get(response.id);
      if (!item) return;
      if (response.type === "event") {
        item.events.push([response.event, Buffer.from(response.data, "base64")]);
        return;
      }
      this.settle(response.id, response.ok, response.ok
        ? { result: response.result, events: item.events }
        : Object.assign(new Error(response.error.message), { code: response.error.code }));
    });
    this.socket.on("data", (data) => {
      try { decoder.push(data); } catch { this.terminate("protocol failure"); }
    });
  }
  transportError(reason) {
    return Object.assign(new Error(`controller transport unavailable: ${reason}`), { code: "controller_transport" });
  }
  settle(id, ok, value) {
    const item = this.pending.get(id);
    if (!item) return;
    this.pending.delete(id);
    clearTimeout(item.timer);
    if (item.immediate) clearImmediate(item.immediate);
    ok ? item.resolve(value) : item.reject(value);
  }
  terminate(reason) {
    if (this.terminalError) return this.terminalError;
    const error = this.transportError(reason);
    this.terminalError = error;
    if (!this.readySettled) {
      this.readySettled = true;
      this.rejectReady(error);
    }
    for (const id of [...this.pending.keys()]) this.settle(id, false, error);
    this.processStreams.clear();
    try { this.socket.destroy(); } catch {}
    for (const listener of this.terminalListeners) {
      try { listener(error); } catch {}
    }
    this.terminalListeners.clear();
    return error;
  }
  onTerminal(listener) {
    if (this.terminalError) listener(this.terminalError);
    else this.terminalListeners.add(listener);
    return () => this.terminalListeners.delete(listener);
  }
  deadlineFor(method, params) {
    if (method === "exec" || method === "exec.managed") return (params.timeoutMs ?? 3_600_000) + TRANSPORT_GRACE_MS;
    if (method.startsWith("fs.")) return FILESYSTEM_TIMEOUT_MS;
    if (method === "docker.reset") return DOCKER_RESET_TIMEOUT_MS;
    if (method === "policy.activate" || method === "policy.prepare") return POLICY_TIMEOUT_MS;
    return CONTROL_TIMEOUT_MS;
  }
  configureLeaseRenewal(startup) {
    const authority = validateDescriptor({ ...startup });
    if (
      authority.workspaceKey !== this.descriptor.workspaceKey ||
      authority.workspaceRoot !== this.descriptor.workspaceRoot ||
      authority.socketPath !== this.descriptor.socketPath
    ) {
      throw new Error("renewal startup descriptor does not match the inherited lease");
    }
    this.renewalAuthority = {
      token: authority.token,
      workspaceKey: authority.workspaceKey,
      leaseToken: this.descriptor.token,
    };
  }
  static async connectInherited(options) {
    const client = new ControllerClient({
      ...options,
      version: 2,
      token: options.leaseToken,
      runtimeRoot: path.dirname(options.socketPath),
      manifestPath: options.manifestPath ?? path.join(path.dirname(options.socketPath), "manifest.json"),
      capabilityPath: options.capabilityPath ?? path.join(path.dirname(options.socketPath), "capability.json"),
      sourceDigest: options.sourceDigest ?? "0".repeat(64),
      generation: options.generation ?? 1,
    });
    try {
      if (options.adoptLease && options.renewalStartup) client.configureLeaseRenewal(options.renewalStartup);
      await client.ready;
      if (options.effectiveSnapshot) {
        const prepared = await client.preparePolicy(options.effectiveSnapshot);
        await client.activatePolicy(prepared, options.effectiveSnapshot);
      }
      return { client, status: await client.status() };
    } catch (error) {
      client.destroy();
      throw error;
    }
  }
  async requestOnce(method, params, auth = this.descriptor.token, stream, onId) {
    await this.ready;
    if (this.terminalError) throw this.terminalError;
    const id = ++this.sequence;
    if (stream) this.processStreams.set(id, stream);
    return new Promise((resolve, reject) => {
      const onTimeout = () => {
        const entry = this.pending.get(id);
        if (!entry) return;
        // Yield one poll+check cycle so responses already buffered in the socket
        // (e.g. after laptop sleep/wake or an event-loop stall) can settle first.
        entry.immediate = setImmediate(() => {
          if (!this.pending.has(id)) return;
          if (method === "exec" || method === "exec.managed" || method.startsWith("fs.")) {
            this.processStreams.delete(id);
            void this.requestOnce("cancel", { requestId: id }).catch(() => {});
            this.settle(id, false, Object.assign(new Error(`request timeout for ${method}`), { code: "request_timeout" }));
            return;
          }
          this.consecutiveControlTimeouts += 1;
          this.processStreams.delete(id);
          if (this.consecutiveControlTimeouts >= MAX_CONSECUTIVE_CONTROL_TIMEOUTS) {
            this.terminate(`response timeout for ${method}`);
            return;
          }
          this.settle(id, false, Object.assign(new Error(`response timeout for ${method}`), { code: "request_timeout" }));
        });
        entry.immediate.unref?.();
      };
      const timer = setTimeout(onTimeout, this.deadlineFor(method, params));
      timer.unref?.();
      this.pending.set(id, { resolve, reject, events: [], timer, immediate: null });
      let frame;
      try { frame = encodeFrame(makeRequest(id, method, auth, params)); } catch (error) {
        this.settle(id, false, error);
        return;
      }
      try {
        this.socket.write(frame, (error) => {
          if (error) this.terminate("socket write failure");
        });
        onId?.(id);
      } catch {
        this.terminate("socket write failure");
      }
    });
  }
  async renewLease(observedEpoch) {
    if (this.leaseEpoch !== observedEpoch) return;
    if (!this.renewal) {
      const authority = this.renewalAuthority;
      this.renewal = (async () => {
        const response = await this.requestOnce("lease.renew", {
          workspaceKey: authority.workspaceKey,
          leaseToken: authority.leaseToken,
        }, authority.token);
        if (response.result?.leaseToken !== authority.leaseToken) {
          throw Object.assign(new Error("controller returned an invalid lease renewal"), { code: "invalid_response" });
        }
        this.leaseEpoch += 1;
      })();
    }
    try {
      await this.renewal;
    } finally {
      if (this.renewal) this.renewal = null;
    }
  }
  async request(method, params) {
    const leaseEpoch = this.leaseEpoch;
    try {
      return await this.requestOnce(method, params);
    } catch (error) {
      if (
        method === "lease.release" ||
        !this.renewalAuthority ||
        !["lease_expired", "invalid_lease"].includes(error?.code)
      ) {
        throw error;
      }
      await this.renewLease(leaseEpoch);
      return this.requestOnce(method, params);
    }
  }
  async status() {
    const status = (await this.request("status", { policyGeneration: this.policyGeneration })).result;
    if (status.effectiveConfiguration) this.effectiveSnapshot = status.effectiveConfiguration;
    // An inherited lease does not carry its parent's effective grants. Each
    // connection initializes independently, even on an existing controller.
    if (this.policyGeneration === undefined || !this.policyInitialized) {
      this.policyGeneration = status.policyGeneration;
      this.policyInitialized = true;
    }
    return status;
  }
  async preparePolicy(snapshot) {
    const prepared = (await this.request("policy.prepare", { config: snapshot.config, grants: snapshot.grants, revision: snapshot.revision })).result;
    if (!/^[a-f0-9]{64}$/.test(prepared?.preparation ?? "") || !/^[a-f0-9]{64}$/.test(prepared?.policyGeneration ?? "")) throw new Error("Controller returned an invalid policy preparation");
    return prepared;
  }
  async activatePolicy(prepared, saved) {
    const result = (await this.request("policy.activate", { preparation: prepared.preparation, revision: saved.revision })).result;
    if (result.policyGeneration !== prepared.policyGeneration || result.effectiveRevision !== saved.revision) throw new Error("Controller did not activate the prepared policy");
    this.policyGeneration = result.policyGeneration;
    this.policyInitialized = true;
    this.effectiveSnapshot = saved;
    return result;
  }
  async access(filePath, mode = 0) { return (await this.request("fs.access", { path: filePath, mode, policyGeneration: this.policyGeneration })).result; }
  async mkdir(filePath, options = {}) { return (await this.request("fs.mkdir", { path: filePath, recursive: Boolean(options.recursive), mode: options.mode ?? 0o755, policyGeneration: this.policyGeneration })).result; }
  async listDir(filePath) { return (await this.request("fs.listDir", { path: filePath, policyGeneration: this.policyGeneration })).result; }
  async stat(filePath) { return (await this.request("fs.stat", { path: filePath, policyGeneration: this.policyGeneration })).result; }
  async rename(oldPath, newPath) { return (await this.request("fs.rename", { oldPath, newPath, policyGeneration: this.policyGeneration })).result; }
  async deleteFile(filePath, options = {}) { return (await this.request("fs.deleteFile", { path: filePath, force: Boolean(options.force), recursive: Boolean(options.recursive), policyGeneration: this.policyGeneration })).result; }
  async heartbeat() { return (await this.request("lease.heartbeat", {})).result; }
  async readFile(filePath, options = {}) { const result = (await this.request("fs.readFile", { path: filePath, offset: options.offset ?? 0, limit: options.limit ?? 524288, policyGeneration: this.policyGeneration })).result; return { data: Buffer.from(result.data, "base64"), truncated: result.truncated }; }
  async writeFile(filePath, data) { return (await this.request("fs.writeFile", { path: filePath, data: Buffer.from(data).toString("base64"), policyGeneration: this.policyGeneration })).result; }
  async exec(argv, options) { await this.ready; if (options.signal?.aborted) throw Object.assign(new Error("operation cancelled"), { code: "cancelled" }); const requestId = this.sequence + 1; const abort = () => { void this.request("cancel", { requestId }).catch(() => {}); }; options.signal?.addEventListener("abort", abort, { once: true }); try { const answer = await this.request("exec", { argv, cwd: options.cwd, env: options.env ?? {}, timeoutMs: options.timeoutMs ?? 3600000, maxOutputBytes: options.maxOutputBytes ?? 16777216, policyGeneration: this.policyGeneration }); for (const [stream, data] of answer.events) options.onEvent?.(stream, data); return answer.result; } finally { options.signal?.removeEventListener("abort", abort); } }
  async execManaged(argv, options) {
    await this.ready;
    if (options.signal?.aborted) throw Object.assign(new Error('operation cancelled'), { code: 'cancelled' });
    let requestId, cancellation;
    const abort = () => {
      if (requestId !== undefined && !cancellation) {
        cancellation = this.requestOnce('cancel', { requestId });
        cancellation.catch(() => {}); // Observed below after the execution settles.
      }
    };
    options.signal?.addEventListener('abort', abort, { once: true });
    const stream = (name, data) => options.onEvent?.(name, data);
    try {
      const leaseEpoch = this.leaseEpoch;
      const runAttempt = () => this.requestOnce('exec.managed', { argv, cwd: options.cwd, env: options.env ?? {}, timeoutMs: options.timeoutMs ?? 3600000, maxOutputBytes: options.maxOutputBytes ?? 16777216, policyGeneration: this.policyGeneration }, this.descriptor.token, stream, id => {
        requestId = id;
        if (options.signal?.aborted) abort();
      });
      let answer;
      try {
        answer = await runAttempt();
      } catch (error) {
        if (!this.renewalAuthority || !["lease_expired", "invalid_lease"].includes(error?.code) || options.signal?.aborted) {
          throw error;
        }
        if (requestId !== undefined) this.processStreams.delete(requestId);
        await this.renewLease(leaseEpoch);
        answer = await runAttempt();
      }
      if (cancellation) await cancellation;
      return answer.result;
    } finally {
      options.signal?.removeEventListener('abort', abort);
      try { if (cancellation) await cancellation; }
      finally { if (requestId !== undefined) this.processStreams.delete(requestId); }
    }
  }
  async openProcess(argv, { cwd, env = {}, onEvent }) {
    const policyGeneration = this.policyGeneration;
    // No automatic replay: transport loss may mean the server already started
    // or executed a request. MCP callers must reconnect explicitly.
    let answer;
    const stream = (name, data) => onEvent?.(name, data);
    try {
      answer = await this.requestOnce("process.open", { argv, cwd, env, policyGeneration }, this.descriptor.token, stream);
    } catch (error) {
      for (const [id, listener] of this.processStreams) if (listener === stream) this.processStreams.delete(id);
      throw error;
    }
    const { handle } = answer.result;
    if (!/^[a-f0-9]{64}$/.test(handle ?? "") || answer.result.policyGeneration !== policyGeneration) throw this.terminate("invalid stdio handle");
    let closed = false;
    return {
      handle, policyGeneration,
      send: async (data) => {
        if (closed) throw this.transportError("stdio channel closed");
        data = Buffer.from(data);
        for (let offset = 0; offset < data.length; offset += 65536) await this.requestOnce("process.input", { handle, policyGeneration, data: data.subarray(offset, offset + 65536).toString("base64") });
      },
      close: async () => {
        if (closed) return;
        closed = true;
        try { await this.requestOnce("process.close", { handle, policyGeneration }); }
        finally { for (const [id, listener] of this.processStreams) if (listener === stream) this.processStreams.delete(id); }
      },
    };
  }
  async resetDocker() { return (await this.request("docker.reset", { policyGeneration: this.policyGeneration })).result; }
  async release() { try { await this.request("lease.release", {}); } finally { this.destroy(); } }
  destroy() { this.terminate("client destroyed"); }
}
async function waitForClient(descriptor) { let last; for (let attempt = 0; attempt < 250; attempt += 1) { try { const client = new ControllerClient(descriptor); await client.ready; return client; } catch (error) { last = error; await new Promise((resolve) => setTimeout(resolve, 20)); } } throw last ?? new Error("controller did not become ready"); }
export async function acquireControllerLease({ startup, clientId }) {
  const client = await waitForClient(startup);
  let acquired;
  try {
    acquired = (await client.request("lease.acquire", { workspaceKey: startup.workspaceKey, clientId })).result;
    client.descriptor.token = acquired.leaseToken;
    client.configureLeaseRenewal(startup);
    const status = await client.status();
    client.policyGeneration = status.policyGeneration;
    return {
      client,
      status,
      leaseToken: acquired.leaseToken,
      scope: { workspaceKey: startup.workspaceKey, canonicalWorkspaceRoot: startup.workspaceRoot },
      manifest: { socketPath: startup.socketPath, manifestPath: startup.manifestPath },
    };
  } catch (error) {
    // Loading invalid new defaults on a shared controller must not leak the
    // newly acquired root lease or disturb existing clients.
    if (acquired) await client.release().catch(() => {});
    else client.destroy();
    throw error;
  }
}
export function stopStartedController(startup) { try { const manifest = readPrivateJson(startup.manifestPath); if (validateManifest(manifest, startup)) process.kill(manifest.pid, "SIGTERM"); } catch {} }

export const clientInternals = Object.freeze({ controllerProcesses, controllerSourceFiles: Object.freeze([...sourceFiles]) });
