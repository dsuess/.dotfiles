import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ClientPolicies } from "./client-policy.mjs";
import { createFilesystemConfigurationService } from "./filesystem-configuration.mjs";
import { buildSrtPolicy } from "./srt-policy.mjs";
import { ControllerClient, clientInternals } from "./client.mjs";
import { validateRequest, makeRequest } from "./protocol.mjs";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "client-policies-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home"), workspaceRoot = path.join(root, "workspace"), controllerRoot = path.join(root, "controller");
  for (const directory of [home, workspaceRoot, controllerRoot, path.join(home, ".agents"), path.join(home, "shared"), path.join(root, "generated")]) fs.mkdirSync(directory, { recursive: true });
  const configPath = path.join(root, "config.json"), dockerSocket = path.join(root, "docker.sock");
  fs.writeFileSync(configPath, JSON.stringify({ version: 1, filesystem: { readOnly: ["~/.agents"], readWrite: [] } }));
  fs.writeFileSync(dockerSocket, "socket fixture");
  const validation = { configPath, home, workspaceRoot, controllerRoot };
  const configuration = createFilesystemConfigurationService(validation);
  const buildPolicy = (grants, gitSshIdentity) => buildSrtPolicy({ ...validation, dockerSocket, grants, gitSshIdentity, generatedRoots: [path.join(root, "generated")] });
  const policies = new ClientPolicies({ configuration, validation, buildPolicy });
  return { root, home, configPath, workspaceRoot, controllerRoot, configuration, policies, buildPolicy };
}

async function change(f, connection, access) {
  const candidate = f.configuration.prepare({ type: access ? "add" : "remove", access, path: "~/shared" });
  const prepared = f.policies.prepare(connection, candidate);
  const saved = await f.configuration.commit(candidate);
  f.policies.activate(connection, prepared.preparation, saved.revision);
  return saved;
}

test("connection snapshots isolate lease siblings and new clients load edited defaults", async (t) => {
  const f = fixture(t), first = {}, sibling = {};
  const original = f.policies.capture(first), other = f.policies.capture(sibling);
  assert.equal(original.policy.generation, other.policy.generation);
  const saved = await change(f, first, "rw");
  const current = f.policies.capture(first);
  assert.notEqual(current.policy.generation, original.policy.generation);
  assert.equal(f.policies.capture(sibling), other, "a sibling on the same root lease retains its snapshot");
  assert.equal(f.policies.status(sibling).refreshNeeded, true);
  assert.equal(f.policies.status(first).refreshNeeded, false);
  const later = {};
  assert.equal(f.policies.status(later).effectiveRevision, saved.revision);
  assert.equal(f.policies.capture(later).policy.generation, current.policy.generation);
  assert.deepEqual(current.policy.network, original.policy.network, "filesystem transitions never change network/broker authority");
  assert.deepEqual(current.policy.filesystem.allowCompleteWorkspaceWrites, original.policy.filesystem.allowCompleteWorkspaceWrites);
  assert.ok(current.policy.filesystem.allowRead.includes(path.join(f.home, ".agents")));
  assert.ok(current.policy.filesystem.allowWrite.includes(f.workspaceRoot));
  assert.ok(Object.isFrozen(current.policy.filesystem.allowWrite));
  assert.equal(f.policies.status(first).preparation, undefined, "status exposes no activation capability");
});

test("complete profiles handle rw-to-ro and removal while captured operations retain their authority", async (t) => {
  const f = fixture(t), first = {}, sibling = {};
  f.policies.capture(sibling);
  await change(f, first, "rw");
  const running = f.policies.capture(first), grant = path.join(f.home, "shared");
  assert.ok(running.policy.filesystem.allowWrite.includes(grant));
  await change(f, first, "ro");
  const readonly = f.policies.capture(first);
  assert.ok(readonly.policy.filesystem.allowRead.includes(grant));
  assert.equal(readonly.policy.filesystem.allowWrite.includes(grant), false);
  assert.ok(running.policy.filesystem.allowWrite.includes(grant), "already-started Bash/helper policy is unchanged");
  assert.throws(() => f.policies.capture(first, running.policy.generation), { code: "stale_generation" });
  await change(f, first);
  const removed = f.policies.capture(first);
  assert.equal(removed.policy.filesystem.allowRead.includes(grant), false);
  assert.equal(removed.policy.filesystem.allowWrite.includes(grant), false);
  assert.ok(removed.policy.filesystem.allowWrite.includes(f.workspaceRoot));
  const refresh = f.policies.prepare(sibling, f.configuration.read());
  f.policies.activate(sibling, refresh.preparation, f.configuration.read().revision);
  assert.equal(f.policies.status(sibling).refreshNeeded, false);
});

test("opaque preparations cannot be selected by siblings and aliases are revalidated before activation/operation", (t) => {
  const f = fixture(t), first = {}, other = {};
  const shared = path.join(f.home, "shared"), alias = path.join(f.home, "alias");
  fs.symlinkSync(shared, alias);
  const candidate = f.configuration.prepare({ type: "add", access: "rw", path: alias });
  const prepared = f.policies.prepare(first, candidate);
  assert.throws(() => f.policies.activate(other, prepared.preparation, candidate.revision), { code: "invalid_preparation" });
  f.policies.activate(first, prepared.preparation, candidate.revision);
  fs.unlinkSync(alias);
  fs.mkdirSync(path.join(f.home, ".ssh"));
  fs.symlinkSync(path.join(f.home, ".ssh"), alias);
  assert.throws(() => f.policies.capture(first), /credential|protected/);
  assert.throws(() => f.policies.prepare(first, candidate), /credential|protected/);
});

test("reload can restore its complete prior snapshot without accepting malformed saved defaults", (t) => {
  const f = fixture(t), first = {};
  const old = f.policies.capture(first).configuration;
  fs.writeFileSync(f.configPath, "invalid json");
  const replacement = {};
  const prepared = f.policies.prepare(replacement, old);
  f.policies.activate(replacement, prepared.preparation, old.revision);
  assert.deepEqual(f.policies.capture(replacement).configuration, old);
  assert.equal(f.policies.status(replacement).refreshNeeded, true);
  assert.match(f.policies.status(replacement).savedError, /invalid JSON/);
  assert.throws(() => f.policies.capture({}), /invalid JSON/);
});

test("duplicate workspace grants survive startup and reload; removing them retains derived access", async (t) => {
  const f = fixture(t), first = {}, sibling = {}, outside = path.join(f.root, "outside"), alias = path.join(f.root, "workspace-alias");
  fs.mkdirSync(outside); fs.symlinkSync(f.workspaceRoot, alias);
  const config = { version: 1, filesystem: { readOnly: [alias], readWrite: [f.workspaceRoot, f.workspaceRoot] } };
  fs.writeFileSync(f.configPath, JSON.stringify(config) + "\n");
  const bytes = fs.readFileSync(f.configPath), original = f.policies.capture(first);
  f.policies.capture(sibling);
  assert.equal(original.configuration.grants.length, 3);
  assert.equal(f.policies.status(first).filesystemGrants.length, 3);
  assert.deepEqual(fs.readFileSync(f.configPath), bytes);
  const external = buildSrtPolicy({ home: f.home, workspaceRoot: outside, controllerRoot: f.controllerRoot, dockerSocket: path.join(f.root, "docker.sock"), grants: original.configuration.grants });
  assert(external.filesystem.allowWrite.includes(f.workspaceRoot));
  assert(external.filesystem.allowRead.includes(alias));
  assert(!external.filesystem.allowCompleteWorkspaceWrites.includes(f.workspaceRoot));
  const candidate = f.configuration.prepare({ type: "remove", path: f.workspaceRoot });
  const prepared = f.policies.prepare(first, candidate), saved = await f.configuration.commit(candidate);
  f.policies.activate(first, prepared.preparation, saved.revision);
  const removed = f.policies.capture(first);
  assert.equal(removed.configuration.grants.length, 0);
  assert(removed.policy.filesystem.allowWrite.includes(f.workspaceRoot));
  assert.equal(f.policies.capture(sibling).configuration.grants.length, 3);
  assert.equal(f.policies.status(sibling).refreshNeeded, true);
  const restored = {}, restore = f.policies.prepare(restored, original.configuration);
  f.policies.activate(restored, restore.preparation, original.configuration.revision);
  assert.equal(f.policies.capture(restored).configuration.grants.length, 3);
  const refresh = f.policies.prepare(sibling, f.configuration.read());
  f.policies.activate(sibling, refresh.preparation, saved.revision);
  assert.equal(f.policies.status(sibling).refreshNeeded, false);
  assert.equal(f.policies.capture(sibling).configuration.grants.length, 0);
});

test("a valid duplicate cannot hide a retargeted alias at capture, prepare, or activation", (t) => {
  const f = fixture(t), alias = path.join(f.home, "alias"), shared = path.join(f.home, "shared"), replacement = path.join(f.root, "replacement");
  fs.mkdirSync(replacement); fs.symlinkSync(shared, alias);
  fs.writeFileSync(f.configPath, JSON.stringify({ version: 1, filesystem: { readOnly: [alias], readWrite: [shared] } }));
  const first = {}, old = f.policies.capture(first).configuration;
  const prepared = f.policies.prepare(first, old);
  fs.unlinkSync(alias); fs.symlinkSync(replacement, alias);
  assert.throws(() => f.policies.capture(first), /symlink target changed/);
  assert.throws(() => f.policies.prepare({}, old), /symlink target changed/);
  assert.throws(() => f.policies.activate(first, prepared.preparation, old.revision), /symlink target changed/);
});

test("configuration bytes are excluded from controller replacement identity; code/dependency files remain", () => {
  const sources = clientInternals.controllerSourceFiles;
  assert.equal(sources.some((file) => path.basename(file) === "config.json"), false);
  for (const name of ["controller.mjs", "protocol.mjs", "client-policy.mjs", "filesystem-grants.mjs", "filesystem-configuration.mjs", "srt-policy.mjs", "apply-srt-workspace-write-patch.mjs", "package-lock.json"]) assert.ok(sources.some((file) => path.basename(file) === name), name);
  assert.equal(new Set(sources).size, sources.length);
});

test("policy RPCs are bounded complete snapshots and operation env cannot select a context", () => {
  const auth = "a".repeat(64), revision = "b".repeat(64);
  const prepare = { config: { version: 1, filesystem: { readOnly: [], readWrite: [] } }, grants: [], revision };
  assert.equal(validateRequest(makeRequest(1, "policy.prepare", auth, prepare)).params, prepare);
  const withGit = { ...prepare, config: { ...prepare.config, git: { sshIdentityFile: "~/.ssh/agent/id_ed25519" } } };
  assert.equal(validateRequest(makeRequest(1, "policy.prepare", auth, withGit)).params, withGit);
  const emptyGit = { ...prepare, config: { ...prepare.config, git: {} } };
  assert.equal(validateRequest(makeRequest(1, "policy.prepare", auth, emptyGit)).params, emptyGit);
  for (const git of [{ sshIdentityFile: "key", extra: true }, null]) {
    assert.throws(() => validateRequest(makeRequest(1, "policy.prepare", auth, { ...prepare, config: { ...prepare.config, git } })));
  }
  assert.throws(() => validateRequest(makeRequest(1, "policy.prepare", auth, { ...prepare, config: { ...prepare.config, network: {} } })), /unknown key/);
  assert.throws(() => validateRequest(makeRequest(1, "policy.prepare", auth, { ...prepare, grants: Array(33).fill({}) })), /bounded/);
  const grant = { path: "/a", canonicalPath: "/a", access: "ro", targetType: "file" };
  assert.equal(validateRequest(makeRequest(1, "policy.prepare", auth, { ...prepare, grants: [grant] })).params.grants[0].targetType, "file");
  for (const targetType of [undefined, "socket"]) assert.throws(() => validateRequest(makeRequest(1, "policy.prepare", auth, { ...prepare, grants: [{ ...grant, targetType }] })), /target type/);
  assert.throws(() => validateRequest(makeRequest(1, "policy.activate", auth, { preparation: auth, revision, context: auth })), /unknown key/);
  assert.throws(() => validateRequest(makeRequest(1, "exec", auth, { argv: ["echo"], cwd: "/workspace", env: {}, timeoutMs: 1, maxOutputBytes: 1, policyGeneration: auth, policyContext: auth })), /unknown key/);
});

test("client validates preparation before commit and atomically updates its effective generation after activation", async () => {
  const client = Object.create(ControllerClient.prototype), revision = "b".repeat(64);
  const saved = { config: { version: 1, filesystem: { readOnly: [], readWrite: [] } }, grants: [], revision };
  client.request = async () => ({ result: {} });
  await assert.rejects(client.preparePolicy(saved), /invalid policy preparation/);
  const prepared = { preparation: "c".repeat(64), policyGeneration: createHash("sha256").update("profile").digest("hex") };
  client.request = async (method, params) => {
    if (method === "policy.prepare") { assert.deepEqual(params, saved); return { result: prepared }; }
    assert.deepEqual(params, { preparation: prepared.preparation, revision });
    return { result: { policyGeneration: prepared.policyGeneration, effectiveRevision: revision } };
  };
  assert.deepEqual(await client.preparePolicy(saved), prepared);
  await client.activatePolicy(prepared, saved);
  assert.equal(client.policyGeneration, prepared.policyGeneration);
  assert.equal(client.effectiveSnapshot, saved);
});

test("Git identity is snapshot-bound, changes the generation, and detects retargeting", (t) => {
  const f = fixture(t), agent = path.join(f.home, ".ssh/agent"); fs.mkdirSync(agent, { recursive: true });
  for (const name of ["key one", "key two"]) fs.writeFileSync(path.join(agent, name), "key", { mode: 0o600 });
  const config = JSON.parse(fs.readFileSync(f.configPath)), old = {}, current = {};
  const baseline = f.policies.capture(old);
  config.git = { sshIdentityFile: "~/.ssh/agent/key one" }; fs.writeFileSync(f.configPath, JSON.stringify(config));
  const first = f.policies.capture(current);
  assert.notEqual(first.policy.generation, baseline.policy.generation);
  assert.equal(baseline.policy.gitSshCommand, null);
  assert(first.policy.filesystem.allowRead.includes(fs.realpathSync(path.join(agent, "key one"))));
  assert(!first.policy.filesystem.allowRead.includes(path.join(f.home, ".ssh/id_ed25519")));
  assert(first.policy.filesystem.denyRead.includes(fs.realpathSync(f.home)));
  assert.match(first.policy.gitSshCommand, /StrictHostKeyChecking=yes/);
  assert(Object.isFrozen(first.policy));
  config.git.sshIdentityFile = "~/.ssh/agent/key two"; fs.writeFileSync(f.configPath, JSON.stringify(config));
  assert.equal(f.policies.capture(current), first);
  const prepared = f.policies.prepare(current, f.configuration.read());
  f.policies.activate(current, prepared.preparation, f.configuration.read().revision);
  assert.notEqual(f.policies.capture(current).policy.generation, first.policy.generation);
  fs.unlinkSync(path.join(agent, "key one")); fs.symlinkSync(path.join(agent, "key two"), path.join(agent, "key one"));
  const pending = f.policies.prepare(old, { ...f.configuration.read(), config: { ...config, git: { sshIdentityFile: "~/.ssh/agent/key one" } } });
  fs.unlinkSync(path.join(agent, "key one")); fs.writeFileSync(path.join(agent, "key one"), "key", { mode: 0o600 });
  assert.throws(() => f.policies.activate(old, pending.preparation, f.configuration.read().revision), /identity target changed/i);
});

test("file grant snapshots revalidate type at prepare, commit, activation and capture", async (t) => {
  const f = fixture(t), file = path.join(f.home, "file with spaces"), alias = path.join(f.home, "alias-file"), first = {};
  fs.writeFileSync(file, "fixture"); fs.symlinkSync(file, alias);
  const candidate = f.configuration.prepare({ type: "add", access: "rw", path: alias });
  const prepared = f.policies.prepare(first, candidate);
  const saved = await f.configuration.commit(candidate);
  f.policies.activate(first, prepared.preparation, saved.revision);
  const active = f.policies.capture(first);
  const duplicate = f.configuration.prepare({ type: "add", access: "ro", path: file });
  const pending = f.policies.prepare(first, duplicate);
  const bytes = fs.readFileSync(f.configPath);
  fs.unlinkSync(file); fs.mkdirSync(file);
  assert.throws(() => f.policies.capture(first), /target type changed/);
  assert.throws(() => f.policies.prepare(first, duplicate), /target type changed/);
  assert.throws(() => f.policies.activate(first, pending.preparation, saved.revision), /target type changed/);
  await assert.rejects(f.configuration.commit(duplicate), /target type changed/);
  assert.deepEqual(fs.readFileSync(f.configPath), bytes);
  assert.equal(active.configuration.grants.at(-1).targetType, "file");
});

test("file grant downgrade, removal and sibling refresh retain client isolation", async (t) => {
  const f = fixture(t), file = path.join(f.home, "file with spaces"), first = {}, sibling = {};
  fs.writeFileSync(file, "fixture"); f.policies.capture(sibling);
  async function apply(type, access) {
    const candidate = f.configuration.prepare({ type, access, path: "~/file with spaces" });
    const prepared = f.policies.prepare(first, candidate), saved = await f.configuration.commit(candidate);
    f.policies.activate(first, prepared.preparation, saved.revision);
    return saved;
  }
  await apply("add", "rw");
  assert(f.policies.capture(first).policy.filesystem.allowWrite.includes(file));
  assert(!f.policies.capture(sibling).policy.filesystem.allowRead.includes(file));
  await apply("add", "ro");
  assert(f.policies.capture(first).policy.filesystem.allowRead.includes(file));
  assert(!f.policies.capture(first).policy.filesystem.allowWrite.includes(file));
  const refresh = f.policies.prepare(sibling, f.configuration.read());
  f.policies.activate(sibling, refresh.preparation, f.configuration.read().revision);
  assert(f.policies.capture(sibling).policy.filesystem.allowRead.includes(file));
  await apply("remove");
  assert(!f.policies.capture(first).policy.filesystem.allowRead.includes(file));
  assert(f.policies.capture(sibling).policy.filesystem.allowRead.includes(file));
});
