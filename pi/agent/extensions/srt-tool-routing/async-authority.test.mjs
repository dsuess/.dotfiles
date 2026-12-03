import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createAsyncWorkspaceApproval, createAsyncFilesystemConfiguration } from "./async-authority.mjs";

function fixture(t) {
 const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-async-authority-")));
 const cwd = path.join(home, "project"), agentDir = path.join(home, "agent");
 fs.mkdirSync(path.join(cwd, ".pi"), { recursive: true }); fs.mkdirSync(agentDir);
 t.after(() => fs.rmSync(home, { recursive: true, force: true }));
 const approval = createAsyncWorkspaceApproval({ home, agentDir });
 t.after(() => approval.close());
 const ctx = { cwd, hasUI: true, mode: "tui", isProjectTrusted: () => true, ui: { confirm: async () => true, notify() {} } };
 const user = path.join(agentDir, "mcp.json"), project = path.join(cwd, ".pi/mcp.json");
 fs.writeFileSync(user, JSON.stringify({ mcpServers: { personal: { command: "node" } } }));
 fs.writeFileSync(project, JSON.stringify({ mcpServers: { project: { command: "node" } } }));
 return { home, cwd, ctx, approval, user };
}

test("worker admission preserves eligibility, approval, live drift and revocation", async t => {
 const f = fixture(t);
 const first = await f.approval.refresh(f.ctx);
 assert.deepEqual(first.servers.map(s => s.entry.name), ["personal"]);
 await f.approval.initialize(f.ctx, false);
 const servers = f.approval.load().servers;
 assert.equal(servers.length, 2);
 await Promise.all(servers.map(server => f.approval.validate(server)));
 await f.approval.revoke();
 await assert.rejects(f.approval.validate(servers.find(s => s.entry.name === "project")), /approval/);
 await f.approval.validate(servers.find(s => s.entry.name === "personal"));
 fs.writeFileSync(f.user, JSON.stringify({ mcpServers: {} }));
 await assert.rejects(f.approval.validate(servers.find(s => s.entry.name === "personal")), /configuration/);
});

test("worker approval cancellation never saves and shutdown retires pending work", async t => {
 const f = fixture(t), controller = new AbortController();
 let shown;
 const dialog = new Promise(resolve => { shown = resolve; });
 f.ctx.ui.confirm = (_title, _text, { signal }) => new Promise(resolve => {
  shown(); signal.addEventListener("abort", () => resolve(false), { once: true });
 });
 await f.approval.refresh(f.ctx);
 const initialize = f.approval.initialize(f.ctx, false, controller.signal);
 await dialog; controller.abort(); await initialize;
 assert.equal(fs.existsSync(path.join(f.home, ".pi/routed-mcp/approvals.json")), false);
 await f.approval.close();
 await assert.rejects(f.approval.validate({}), /retired/);
});

test("configuration worker validates and commits without UI-thread filesystem work", async t => {
 const f = fixture(t);
 const configPath = path.join(f.home, "config.json"), shared = path.join(f.home, "shared");
 fs.mkdirSync(shared); fs.mkdirSync(path.join(f.home, "controller"));
 fs.writeFileSync(configPath, JSON.stringify({ version: 1, filesystem: { readOnly: [], readWrite: [] } }));
 const service = createAsyncFilesystemConfiguration({ configPath, home: f.home, workspaceRoot: f.cwd, controllerRoot: path.join(f.home, "controller") });
 t.after(() => service.close());
 const before = await service.read();
 const candidate = await service.prepare({ type: "add", access: "ro", path: shared }, before);
 const saved = await service.commit(candidate);
 assert.equal(saved.grants[0].canonicalPath, shared);
 assert.equal((await service.read()).revision, saved.revision);
 await assert.rejects(service.commit(candidate), /changed/);
});
