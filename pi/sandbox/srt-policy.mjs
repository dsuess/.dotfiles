import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveGitSshIdentity, validateFilesystemGrants } from "./filesystem-grants.mjs";
import { resolveBuzzBotKey } from "./host-configuration.mjs";

const TOOL_ROOTS = ["/opt/homebrew", "/usr/local", "/usr/bin", "/bin"];

function within(candidate, root) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}
function directory(value, label) {
  const resolved = fs.realpathSync(value);
  if (!path.isAbsolute(resolved) || !fs.statSync(resolved).isDirectory()) throw new Error(`${label} is not a directory`);
  return resolved;
}
function existing(value, label) {
  const resolved = fs.realpathSync(value);
  if (!path.isAbsolute(resolved)) throw new Error(`${label} is not absolute`);
  return resolved;
}
function aliases(value) {
  const resolved = fs.realpathSync(value);
  const out = new Set([resolved, path.resolve(value)]);
  for (const item of [...out]) {
    if (item === "/var" || item.startsWith("/var/")) out.add(`/private${item}`);
    if (item === "/private" || item.startsWith("/private/")) out.add(item.slice(8) || "/");
  }
  // Never turn a textual /private alias into authority for a different root.
  return [...out].filter((item) => {
    try { return fs.realpathSync(item) === resolved; } catch { return false; }
  });
}
function assertHostReadRoot(pathname, home) {
  const local = path.join(home, ".local");
  const uvCredentials = path.join(local, "share", "uv", "credentials");
  if (pathname === local || within(pathname, uvCredentials) || within(uvCredentials, pathname)) {
    throw new Error("host read root overlaps user-tool credential root");
  }
}

/** Immutable, controller-derived SRT policy. Controller state is never writable. */
export function buildSrtPolicy(options) {
  const home = directory(options.home ?? os.homedir(), "home");
  const workspaceRoot = directory(options.workspaceRoot, "workspace root");
  const controllerRoot = directory(options.controllerRoot ?? options.runtimeRoot, "controller root");
  const common = options.bareCommonDirectory ? directory(options.bareCommonDirectory, "common Git directory") : null;
  const dockerSocket = existing(options.dockerSocket, "Docker socket");
  if (within(dockerSocket, workspaceRoot) || within(dockerSocket, home) || within(dockerSocket, controllerRoot)) throw new Error("Docker socket must be outside writable roots");
  const workspaceAliases = aliases(options.workspaceRoot);
  const commonAliases = common ? aliases(common) : [];
  const stagedHelper = options.stagedHelper ? existing(options.stagedHelper, "staged helper") : null;
  const generatedRoots = (options.generatedRoots ?? []).map((item) => directory(item, "generated tool directory"));
  const toolFiles = (options.toolFiles ?? []).map((item) => existing(item, "reviewed Docker client file"));
  const reads = new Set([...workspaceAliases, ...commonAliases, ...TOOL_ROOTS, ...generatedRoots, ...toolFiles]);
  const writes = new Set([...workspaceAliases, ...commonAliases, ...generatedRoots]);
  if (stagedHelper) reads.add(stagedHelper);
  let gitSshCommand = null;
  if (options.gitSshIdentity) {
    const key = resolveGitSshIdentity({ git: { sshIdentityFile: options.gitSshIdentity } }, { home });
    if (key !== options.gitSshIdentity) throw new Error("Git SSH identity target changed");
    reads.add(key);
    const quote = (value) => `'${value.replace(/'/g, "'\\''")}'`;
    const knownHosts = path.join(home, ".ssh", "known_hosts").replace(/([\\"])/g, "\\$1");
    gitSshCommand = `ssh -F /dev/null -i ${quote(key)} -o IdentitiesOnly=yes -o IdentityAgent=none -o ${quote(`UserKnownHostsFile="${knownHosts}"`)} -o StrictHostKeyChecking=yes`;
  }
  if (options.hostReadManifest?.buzzBotKey) {
    const key = resolveBuzzBotKey(home);
    if (key !== options.hostReadManifest.buzzBotKey) throw new Error("Buzz bot key is unsafe or its target changed");
    reads.add(key);
  }
  for (const file of options.hostReadManifest?.files ?? []) reads.add(existing(file, "host read file"));
  for (const root of options.hostReadManifest?.roots ?? []) {
    const resolved = directory(root, "host read root");
    assertHostReadRoot(resolved, home);
    reads.add(resolved);
  }
  const grants = validateFilesystemGrants(options.grants ?? [], { ...options, home: options.home ?? home, controllerRoot: options.controllerRoot ?? options.runtimeRoot });
  // Validate every saved spelling before composing authority by canonical identity.
  const writableTargets = new Set(grants.filter((grant) => grant.access === "rw").map((grant) => grant.canonicalPath));
  for (const grant of grants) {
    for (const item of aliases(grant.path)) {
      reads.add(item);
      // Derived workspace writes also apply to validated aliases of its children.
      if (within(grant.canonicalPath, workspaceRoot) || writableTargets.has(grant.canonicalPath)) writes.add(item);
    }
  }
  // Explicit, narrow denies must override even a broad workspace grant. This
  // authority store is never part of generated HOME or the Stow agent tree.
  const privateRoots = [...new Set([home, path.resolve(options.home ?? os.homedir())].flatMap(root =>
    [".pi/routed-mcp", ".pi/private-spec-runs"].map(dir => path.join(root, dir))))];
  const archiveRoots = new Set();
  for (const spelling of [home, path.resolve(options.home ?? os.homedir())]) {
    const agent = path.join(spelling, ".pi/agent");
    archiveRoots.add(path.join(agent, "session-archives"));
    // Stow may fold the agent directory. Deny its runtime store at both aliases.
    try { archiveRoots.add(path.join(fs.realpathSync(agent), "session-archives")); } catch { /* not deployed yet */ }
  }
  const socketPaths = [dockerSocket];
  if (fs.existsSync("/var/run/mDNSResponder")) socketPaths.unshift("/var/run/mDNSResponder");
  const policy = {
    // macOS system certificate verification needs trustd.agent for sandboxed clients.
    enableWeakerNetworkIsolation: true,
    filesystem: {
      // SRT's write policy is allow-only.  A home-level denyWrite masks a
      // workspace nested below home, so controller state is protected by the
      // absence of a write grant instead.
      denyRead: [home, controllerRoot, ...privateRoots, ...archiveRoots],
      denyWrite: [controllerRoot, ...privateRoots, ...archiveRoots],
      allowRead: [...reads].sort(),
      allowWrite: [...writes].sort(),
      allowGitConfig: true,
      allowCompleteWorkspaceWrites: [...workspaceAliases, ...commonAliases],
    },
    network: {
      allowedDomains: [], deniedDomains: [], allowUnrestrictedIp: true,
      allowLocalBinding: true, allowUnixSockets: [...new Set(socketPaths.flatMap(aliases))],
    },
  };
  const generationInput = gitSshCommand ? { ...policy, gitSshCommand } : policy;
  return Object.freeze({ ...policy, gitSshCommand, workspaceRoot, bareCommonDirectory: common, controllerRoot, dockerSocket, generation: createHash("sha256").update(JSON.stringify(generationInput)).digest("hex") });
}
export const srtPolicyInternals = Object.freeze({ within, assertHostReadRoot, aliases });
