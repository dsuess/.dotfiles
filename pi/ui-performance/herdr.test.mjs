import assert from "node:assert/strict";
import test from "node:test";
import { createPiJiti } from "../test-helpers.mjs";
const jiti = await createPiJiti(import.meta.url);
const { createHerdrAgentStateExtension } = await jiti.import("../agent/extensions/herdr-agent-state.ts");
test("Herdr acknowledgement cannot hold readiness or replay stale lifecycle state", async () => {
 const hooks = new Map(), bus = new Map(), states = [];
 let acknowledge;
 const stalled = new Promise(resolve => { acknowledge = resolve; });
 createHerdrAgentStateExtension(() => stalled, (state, message) => states.push({ state, message }), () => true)({
  on: (name, handler) => hooks.set(name, handler), events: { on: (name, handler) => bus.set(name, handler) },
 });
 const ctx = { mode: "tui", sessionManager: { getSessionId: () => "fixture", getSessionFile: () => "/fixture/session" }, isIdle: () => true };
 await hooks.get("session_start")({ reason: "startup" }, ctx);
 assert.deepEqual(states.map(s => s.state), ["idle"]);
 hooks.get("agent_start")({}, ctx);
 bus.get("herdr:blocked")({ active: true, label: "feedback" });
 bus.get("herdr:blocked")({ active: false });
 hooks.get("agent_settled")({}, ctx);
 assert.deepEqual(states.map(s => s.state), ["idle", "working", "blocked", "working", "idle"]);
 hooks.get("session_shutdown")({ reason: "reload" }, ctx);
 acknowledge(); await stalled;
 hooks.get("agent_start")({}, ctx);
 assert.equal(states.length, 5, "retired callbacks cannot report working");
});
