import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadFilesystemGrants, validateFilesystemConfiguration } from "./filesystem-grants.mjs";
import { acquireControllerLease, beginControllerStartup, ControllerClient, stopStartedController } from "./client.mjs";

async function acquire(startup, name) {
  return acquireControllerLease({ startup, clientId: name });
}

test("controller publishes a private manifest, shares root leases, and frames helper results", async (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "pi-srt-controller-"));
  fs.writeFileSync(path.join(workspace, "input.txt"), "controller result\n");
  const startup = beginControllerStartup({ launchDirectory: workspace });
  t.after(() => { stopStartedController(startup); fs.rmSync(workspace, { recursive: true, force: true }); });
  const first = await acquire(startup, "first");
  const second = await acquire(startup, "second");
  assert.equal(first.status.workspaceRoot, fs.realpathSync(workspace));
  assert.equal(first.status.sidecarId, null, "readiness must not create a Docker sidecar");
  assert.deepEqual(first.status.filesystemGrants, loadFilesystemGrants({ workspaceRoot: workspace, controllerRoot: startup.runtimeRoot }).map(({ canonicalPath, access }) => ({ path: canonicalPath, access })));
  const manifest = JSON.parse(fs.readFileSync(startup.manifestPath, "utf8"));
  assert.match(manifest.tokenDigest, /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(manifest).includes(startup.token), false, "manifest never persists the token");
  const read = await first.client.readFile(path.join(workspace, "input.txt"));
  assert.equal(read.data.toString(), "controller result\n");
  await first.client.release();
  assert.equal((await second.client.status()).attachedRoots, 1);
  await second.client.release();
});

test("controller executes a reviewed PATH fixture by bare executable name", async (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "pi-srt-path-fixture-"));
  const fixtureDirectory = path.join(workspace, "fixture-bin");
  fs.mkdirSync(fixtureDirectory);
  const fixture = path.join(fixtureDirectory, "path-fixture");
  fs.writeFileSync(fixture, "#!/bin/sh\nprintf 'fixture:%s' \"$1\"\n");
  fs.chmodSync(fixture, 0o755);
  const originalPath = process.env.PATH;
  let startup;
  try {
    process.env.PATH = `${fixtureDirectory}:${originalPath}`;
    startup = beginControllerStartup({ launchDirectory: workspace });
  } finally {
    process.env.PATH = originalPath;
  }
  t.after(() => { stopStartedController(startup); fs.rmSync(workspace, { recursive: true, force: true }); });
  const attached = await acquire(startup, "path-fixture");
  const chunks = [];
  const result = await attached.client.exec(["path-fixture", "ok"], {
    cwd: workspace,
    onEvent: (stream, data) => { if (stream === "stdout") chunks.push(data); },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(Buffer.concat(chunks).toString(), "fixture:ok");
  await attached.client.release();
});

test("controller forwards ordinary secret values but strips control authority", async (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "pi-srt-environment-"));
  const originalNpmCache = process.env.NPM_CONFIG_CACHE;
  const originalLauncherChain = process.env.PI_LAUNCHER_CHAIN;
  process.env.NPM_CONFIG_CACHE = "/Users/dsuess/.npm";
  process.env.PI_LAUNCHER_CHAIN = "/parent/launcher:/installed/pi";
  let startup;
  try {
    startup = beginControllerStartup({ launchDirectory: workspace });
  } finally {
    if (originalNpmCache === undefined) delete process.env.NPM_CONFIG_CACHE;
    else process.env.NPM_CONFIG_CACHE = originalNpmCache;
    if (originalLauncherChain === undefined) delete process.env.PI_LAUNCHER_CHAIN;
    else process.env.PI_LAUNCHER_CHAIN = originalLauncherChain;
  }
  t.after(() => { stopStartedController(startup); fs.rmSync(workspace, { recursive: true, force: true }); });
  const attached = await acquire(startup, "environment");
  const chunks = [];
  await attached.client.exec(["/bin/bash", "-lc", "printf '%s|%s|%s|%s|' \"$SYNTHETIC_SECRET\" \"${PI_SRT_ROUTING_TOKEN-unset}\" \"${SSH_AUTH_SOCK-unset}\" \"$NPM_CONFIG_CACHE\"; if [ \"$PATH\" = request-path ]; then printf request-path; else printf controller-path; fi"], {
    cwd: workspace, env: { SYNTHETIC_SECRET: "raw-secret-value", PI_SRT_ROUTING_TOKEN: "must-not-cross", SSH_AUTH_SOCK: "/private/agent", PATH: "request-path" },
    onEvent: (stream, data) => { if (stream === "stdout") chunks.push(data); },
  });
  assert.equal(Buffer.concat(chunks).toString(), "raw-secret-value|||/Users/dsuess/.npm|controller-path");
  for (const env of [{}, { PI_LAUNCHER_CHAIN: "/caller/launcher:/installed/pi" }]) {
    const launcherChunks = [];
    const result = await attached.client.exec(["/bin/bash", "-c", "printf '%s' \"${PI_LAUNCHER_CHAIN-unset}\""], {
      cwd: workspace, env,
      onEvent: (stream, data) => { if (stream === "stdout") launcherChunks.push(data); },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(launcherChunks).toString(), "unset", "inherited and override launcher history must not cross into independent commands");
  }
  await attached.client.release();
});

test("controller maps the guest uv cache into generated writable state", async (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "pi-srt-uv-cache-"));
  const startup = beginControllerStartup({ launchDirectory: workspace });
  t.after(() => { stopStartedController(startup); fs.rmSync(workspace, { recursive: true, force: true }); });
  const attached = await acquire(startup, "uv-cache");
  const chunks = [];
  let result;
  try {
    result = await attached.client.exec(["/bin/bash", "-lc", "mkdir -p \"$UV_CACHE_DIR\" && printf cached > \"$UV_CACHE_DIR/value\" && printf '%s' \"$UV_CACHE_DIR\""], {
      cwd: workspace, env: { UV_CACHE_DIR: "/root/.cache/uv" },
      onEvent: (stream, data) => { if (stream === "stdout") chunks.push(data); },
    });
  } finally {
    await attached.client.release();
  }
  const expected = path.join("/tmp", `pi-srt-${process.getuid()}`, "g", startup.workspaceKey, String(startup.generation), "cache", "uv");
  assert.equal(result.exitCode, 0);
  assert.equal(Buffer.concat(chunks).toString(), expected);
  assert.equal(fs.readFileSync(path.join(expected, "value"), "utf8"), "cached");
});

test("controller inherits its startup PATH, keeps Docker first, and confines user tools", (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "pi-srt-path-"));
  const workspaceBin = path.join(workspace, "bin");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pi-srt-home-"));
  const userToolBin = path.join(home, ".local/bin");
  // The controller validates saved home-relative grants before startup. Give
  // this synthetic HOME the same directory layout without touching real grants.
  const saved = JSON.parse(fs.readFileSync(new URL("./config.json", import.meta.url), "utf8"));
  for (const grant of [...saved.filesystem.readOnly, ...saved.filesystem.readWrite]) {
    if (grant.startsWith("~/")) fs.mkdirSync(path.join(home, grant.slice(2)), { recursive: true });
  }
  if (saved.git?.sshIdentityFile?.startsWith("~/")) {
    const key = path.join(home, saved.git.sshIdentityFile.slice(2));
    fs.mkdirSync(path.dirname(key), { recursive: true }); fs.writeFileSync(key, "test identity", { mode: 0o600 });
  }
  for (const directory of [workspaceBin, userToolBin, path.join(home, ".agents"), path.join(home, ".local/share/uv/tools"), path.join(home, ".local/share/uv/python"), path.join(home, ".local/share/uv/credentials"), path.join(home, ".serena")]) fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(workspaceBin, "workspace-tool"), "#!/bin/sh\nprintf workspace-tool\n"); fs.chmodSync(path.join(workspaceBin, "workspace-tool"), 0o755);
  fs.writeFileSync(path.join(userToolBin, "user-tool"), "#!/bin/sh\nprintf user-tool\n"); fs.chmodSync(path.join(userToolBin, "user-tool"), 0o755);
  fs.writeFileSync(path.join(home, ".serena/serena_config.yml"), "project: generated-copy\n");
  const originalHome = process.env.HOME, originalPath = process.env.PATH;
  const inheritedPath = `${userToolBin}:${workspaceBin}:${originalPath}`;
  let startup;
  try {
    process.env.HOME = home;
    process.env.PATH = inheritedPath;
    startup = beginControllerStartup({ launchDirectory: workspace });
  } finally {
    process.env.HOME = originalHome;
    process.env.PATH = originalPath;
  }
  t.after(() => { stopStartedController(startup); fs.rmSync(workspace, { recursive: true, force: true }); fs.rmSync(home, { recursive: true, force: true }); });
  const command = `printf '%s\\n%s\\n%s\\n%s\\n%s\\n%s\\n%s\\n%s\\n%s\\n' "$PATH" "$UV_TOOL_BIN_DIR" "$UV_TOOL_DIR" "$UV_PYTHON_INSTALL_DIR" "$(command -v user-tool)" "$(user-tool)" "$(command -v workspace-tool)" "$(command -v docker)" "$(cat "$HOME/.serena/serena_config.yml")"; if printf blocked 2>/dev/null > ${JSON.stringify(path.join(userToolBin, "write-test"))}; then printf user-tool-writable; else printf user-tool-readonly; fi; if printf blocked 2>/dev/null > "$UV_TOOL_DIR/write-test"; then printf uv-tool-writable; else printf uv-tool-readonly; fi`;
  const output = execFileSync(process.execPath, [new URL("./client-cli.mjs", import.meta.url).pathname, "bash", Buffer.from(JSON.stringify(startup)).toString("base64"), workspace, command], { encoding: "utf8" }).trimEnd().split("\n");
  assert.equal(output[0], `${path.dirname(output[7])}:${path.join(startup.runtimeRoot, `generation-${startup.generation}`, "temp-bin")}:${inheritedPath}`);
  assert.equal(output[1], fs.realpathSync(userToolBin));
  assert.equal(output[2], fs.realpathSync(path.join(home, ".local/share/uv/tools")));
  assert.equal(output[3], fs.realpathSync(path.join(home, ".local/share/uv/python")));
  assert.equal(output[4], path.join(userToolBin, "user-tool"));
  assert.equal(output[5], "user-tool");
  assert.equal(output[6], path.join(workspaceBin, "workspace-tool"));
  assert.match(output[7], /\/docker$/);
  assert.equal(output[8], "project: generated-copy");
  assert.match(output.slice(9).join("\n"), /^user-tool-readonlyuv-tool-readonly$/);
});

test("controller signs Git commits with an explicit SSH read grant", async (t) => {
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-srt-signing-workspace-")));
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-srt-signing-home-")));
  const saved = JSON.parse(fs.readFileSync(new URL("./config.json", import.meta.url), "utf8"));
  for (const grant of [...saved.filesystem.readOnly, ...saved.filesystem.readWrite]) {
    if (!grant.startsWith("~/")) continue;
    const target = path.join(home, grant.slice(2));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (fs.existsSync(path.join(os.homedir(), grant.slice(2))) && fs.statSync(path.join(os.homedir(), grant.slice(2))).isFile()) fs.writeFileSync(target, "");
    else fs.mkdirSync(target, { recursive: true });
  }
  const dir = path.join(home, ".ssh/git"), key = path.join(dir, "signing"); fs.mkdirSync(dir, { recursive: true });
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]);
  fs.writeFileSync(path.join(home, ".gitconfig"), "[user]\n name = Sandbox Test\n email = test@example.invalid\n signingkey = ~/.ssh/git/signing\n[gpg]\n format = ssh\n[commit]\n gpgsign = true\n");
  execFileSync("git", ["init", "-q", workspace]);
  const previousHome = process.env.HOME; let startup;
  try { process.env.HOME = home; startup = beginControllerStartup({ launchDirectory: workspace }); }
  finally { process.env.HOME = previousHome; }
  t.after(() => { stopStartedController(startup); fs.rmSync(workspace, { recursive: true, force: true }); fs.rmSync(home, { recursive: true, force: true }); });
  const { client } = await acquire(startup, "signing"); t.after(() => client.release().catch(() => {}));
  const original = (await client.status()).effectiveConfiguration;
  const config = { ...original, config: { ...original.config, filesystem: { ...original.config.filesystem, readOnly: [...original.config.filesystem.readOnly, dir] } } };
  config.grants = validateFilesystemConfiguration(config.config, { home, workspaceRoot: workspace, controllerRoot: startup.runtimeRoot });
  const prepared = await client.preparePolicy(config); await client.activatePolicy(prepared, config);
  let stderr = "";
  const result = await client.exec(["git", "commit", "--allow-empty", "-m", "signed"], { cwd: workspace, onEvent: (stream, data) => { if (stream === "stderr") stderr += data; } });
  assert.equal(result.exitCode, 0, stderr);
  assert.match(execFileSync("git", ["cat-file", "-p", "HEAD"], { cwd: workspace, encoding: "utf8" }), /gpgsig -----BEGIN SSH SIGNATURE-----/);
});

test("controller cancels a process group on timeout", async (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "pi-srt-timeout-"));
  const startup = beginControllerStartup({ launchDirectory: workspace });
  t.after(() => { stopStartedController(startup); fs.rmSync(workspace, { recursive: true, force: true }); });
  const attached = await acquire(startup, "timeout");
  const result = await attached.client.exec(["/bin/bash", "-lc", "trap '' TERM; sleep 10"], {
    cwd: workspace, timeoutMs: 50, maxOutputBytes: 1024,
  });
  assert.equal(result.cancelled, true);
  await attached.client.release();
});

test("controller gives Buildx writable state without making Docker configuration writable", async (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "pi-srt-buildx-state-"));
  const startup = beginControllerStartup({ launchDirectory: workspace });
  t.after(() => { stopStartedController(startup); fs.rmSync(workspace, { recursive: true, force: true }); });
  const attached = await acquire(startup, "buildx-state");
  const chunks = [];
  const result = await attached.client.exec(["/bin/bash", "-lc", "printf '%s\\n%s\\n' \"$BUILDX_CONFIG\" \"$DOCKER_CONFIG\"; mkdir -p \"$BUILDX_CONFIG/state/nested\"; printf mutable > \"$BUILDX_CONFIG/state/nested/value\"; if printf tampered > \"$DOCKER_CONFIG/config.json\"; then printf config-writable; else printf config-protected; fi; printf '\\n'; if rm \"$DOCKER_CONFIG/cli-plugins/docker-buildx\"; then printf plugin-writable; else printf plugin-protected; fi"], {
    cwd: workspace, env: { BUILDX_CONFIG: path.join(workspace, "caller-selected-buildx") },
    onEvent: (stream, data) => { if (stream === "stdout") chunks.push(data); },
  });
  assert.equal(result.exitCode, 0);
  const [buildxConfig, dockerConfig, configResult, pluginResult] = Buffer.concat(chunks).toString().split("\n");
  assert.notEqual(buildxConfig, path.join(workspace, "caller-selected-buildx"));
  assert.notEqual(buildxConfig, dockerConfig);
  assert.ok(path.relative(startup.runtimeRoot, buildxConfig).startsWith(`..${path.sep}`), "Buildx state must be outside controller state");
  assert.equal(fs.statSync(buildxConfig).mode & 0o777, 0o700);
  assert.equal(fs.readFileSync(path.join(buildxConfig, "state/nested/value"), "utf8"), "mutable");
  assert.equal(fs.readFileSync(path.join(dockerConfig, "config.json"), "utf8"), "{}\n");
  assert.deepEqual(fs.readdirSync(path.join(dockerConfig, "cli-plugins")).sort(), ["docker-buildx", "docker-compose"]);
  assert.equal(configResult, "config-protected");
  assert.equal(pluginResult, "plugin-protected");
  await attached.client.release();
});

test("concurrent startup callers reuse one published controller capability", (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "pi-srt-startup-lock-"));
  const startups = Array.from({ length: 6 }, () => beginControllerStartup({ launchDirectory: workspace }));
  t.after(() => { stopStartedController(startups[0]); fs.rmSync(workspace, { recursive: true, force: true }); });
  assert.equal(new Set(startups.map((item) => item.token)).size, 1);
  assert.equal(new Set(startups.map((item) => item.sourceDigest)).size, 1);
  const manifest = JSON.parse(fs.readFileSync(startups[0].manifestPath, "utf8"));
  assert.ok(manifest.pid > 0);
});

test("only a root can renew an expired lease without replacing the controller or lease token", async (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "pi-srt-lease-renewal-"));
  const previousTtl = process.env.PI_SRT_TEST_LEASE_TTL_MS;
  process.env.PI_SRT_TEST_LEASE_TTL_MS = "25";
  let startup;
  try {
    startup = beginControllerStartup({ launchDirectory: workspace });
  } finally {
    if (previousTtl === undefined) delete process.env.PI_SRT_TEST_LEASE_TTL_MS;
    else process.env.PI_SRT_TEST_LEASE_TTL_MS = previousTtl;
  }
  t.after(() => { stopStartedController(startup); fs.rmSync(workspace, { recursive: true, force: true }); });
  const root = await acquire(startup, "renewing-root");
  const leaseToken = root.leaseToken;
  const before = JSON.parse(fs.readFileSync(startup.manifestPath, "utf8"));
  const initial = await root.client.status();
  const child = await ControllerClient.connectInherited({
    socketPath: startup.socketPath,
    leaseToken,
    workspaceKey: startup.workspaceKey,
    workspaceRoot: startup.workspaceRoot,
    policyGeneration: initial.policyGeneration,
    runtimeGeneration: initial.runtimeGeneration,
  });
  t.after(() => child.client.destroy());

  await new Promise((resolve) => setTimeout(resolve, 80));
  await assert.rejects(child.client.status(), (error) => error?.code === "lease_expired");
  const renewed = await root.client.status();
  const after = JSON.parse(fs.readFileSync(startup.manifestPath, "utf8"));
  assert.equal(root.client.descriptor.token, leaseToken);
  assert.equal(after.pid, before.pid, "renewal must not restart the controller");
  assert.equal(renewed.policyGeneration, initial.policyGeneration);
  assert.equal(renewed.runtimeGeneration, initial.runtimeGeneration);
  assert.equal(renewed.sidecarId, initial.sidecarId);
  assert.equal(renewed.brokerHealthy, true);

  const badAuthority = await ControllerClient.connectInherited({
    socketPath: startup.socketPath,
    leaseToken,
    workspaceKey: startup.workspaceKey,
    workspaceRoot: startup.workspaceRoot,
    policyGeneration: renewed.policyGeneration,
    runtimeGeneration: renewed.runtimeGeneration,
    renewalStartup: { ...startup, token: "f".repeat(64) },
    adoptLease: true,
  });
  t.after(() => badAuthority.client.destroy());
  await new Promise((resolve) => setTimeout(resolve, 80));
  await assert.rejects(badAuthority.client.status(), (error) => error?.code === "unauthorized");

  const master = new ControllerClient(startup);
  t.after(() => master.destroy());
  await master.ready;
  await assert.rejects(
    master.request("lease.renew", { workspaceKey: "e".repeat(64), leaseToken }),
    (error) => error?.code === "unauthorized",
  );
  await root.client.status();
  await root.client.release();
});

test("controller injects its Git SSH identity for exec and stdio, without changing unconfigured clients", async (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "pi-srt-git-identity-"));
  const startup = beginControllerStartup({ launchDirectory: workspace });
  t.after(() => { stopStartedController(startup); fs.rmSync(workspace, { recursive: true, force: true }); });
  const { client } = await acquire(startup, "git-identity");
  t.after(() => client.release().catch(() => {}));
  const saved = (await client.status()).effectiveConfiguration;
  if (!saved.config.git?.sshIdentityFile) return t.skip("saved sandbox configuration has no Git SSH identity");
  async function exec(env) {
    const chunks = [];
    const result = await client.exec(["/bin/bash", "-c", "printf '%s|%s' \"${GIT_SSH_COMMAND-unset}\" \"$SSH_AUTH_SOCK\""], { cwd: workspace, env, onEvent: (stream, data) => { if (stream === "stdout") chunks.push(data); } });
    assert.equal(result.exitCode, 0);
    return Buffer.concat(chunks).toString();
  }
  const configured = await exec({ GIT_SSH_COMMAND: "caller", SSH_AUTH_SOCK: "caller" });
  assert.match(configured, /^ssh -F \/dev\/null .*IdentityAgent=none .*StrictHostKeyChecking=yes\|$/);
  const boundary = [];
  const check = await client.exec(["/bin/bash", "-c", "if [ -r \"$KEY\" ]; then printf key-readable; else printf key-denied; fi; if [ -r \"$PRIMARY\" ]; then printf primary-readable; else printf primary-denied; fi"], {
    cwd: workspace, env: { KEY: path.join(os.homedir(), ".ssh/agent/id_ed25519"), PRIMARY: path.join(os.homedir(), ".ssh/id_ed25519") },
    onEvent: (stream, data) => { if (stream === "stdout") boundary.push(data); },
  });
  assert.equal(check.exitCode, 0); assert.equal(Buffer.concat(boundary).toString(), "key-readableprimary-denied");
  let output = "";
  const channel = await client.openProcess(["/bin/bash", "-c", "printf '%s' \"$GIT_SSH_COMMAND\"; sleep 1"], { cwd: workspace, env: { GIT_SSH_COMMAND: "caller" }, onEvent: (stream, data) => { if (stream === "stdout") output += data; } });
  for (let i = 0; i < 100 && !output; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(output, configured.slice(0, -1));
  await channel.close();
  const without = { ...saved, config: { version: saved.config.version, filesystem: saved.config.filesystem } };
  const prepared = await client.preparePolicy(without); await client.activatePolicy(prepared, without);
  assert.equal(await exec({ GIT_SSH_COMMAND: "caller" }), "caller|");
});
