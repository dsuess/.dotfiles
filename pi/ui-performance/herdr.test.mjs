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

test("Herdr stays working through goal continuation until final settlement", async () => {
 const hooks = new Map(), bus = new Map(), states = [];
 createHerdrAgentStateExtension(() => Promise.resolve(), state => states.push(state), () => true)({
  on: (name, handler) => hooks.set(name, handler), events: { on: (name, handler) => bus.set(name, handler) },
 });
 let idle = true;
 const ctx = { mode: "tui", sessionManager: { getSessionId: () => "goal" }, isIdle: () => idle };
 await hooks.get("session_start")({}, ctx);
 idle = false;
 hooks.get("agent_start")({}, ctx); // Goal kickoff and shell.
 // agent_end and agent_before_settle do not settle: pi-goal requests continuation.
 hooks.get("agent_end")?.({}, ctx);
 hooks.get("agent_before_settle")?.({}, ctx);
 hooks.get("agent_start")({}, ctx); // Automatic continuation.
 hooks.get("agent_settled")({}, ctx); // A non-idle boundary must not clear working.
 bus.get("herdr:blocked")({ active: true, label: "feedback" });
 bus.get("herdr:blocked")({ active: false });
 idle = true;
 hooks.get("agent_settled")({}, ctx);
 assert.deepEqual(states, ["idle", "working", "blocked", "working", "idle"]);
 hooks.get("session_shutdown")({}, ctx);
 bus.get("herdr:blocked")({ active: true, label: "late" });
 hooks.get("agent_settled")({}, ctx);
 assert.deepEqual(states, ["idle", "working", "blocked", "working", "idle"]);
});

test("Herdr stays working while extension background work outlives the agent loop", async () => {
 const hooks = new Map(), bus = new Map(), states = [];
 createHerdrAgentStateExtension(() => Promise.resolve(), state => states.push(state), () => true)({
  on: (name, handler) => hooks.set(name, handler), events: { on: (name, handler) => bus.set(name, handler) },
 });
 const ctx = { mode: "tui", sessionManager: { getSessionId: () => "spec" }, isIdle: () => true };
 await hooks.get("session_start")({}, ctx);
 bus.get("herdr:working")({ active: true }); // A spec run starts from the idle prompt.
 hooks.get("agent_start")({}, ctx);
 hooks.get("agent_settled")({}, ctx); // The main loop settles; the run continues.
 bus.get("herdr:blocked")({ active: true, label: "feedback" });
 bus.get("herdr:blocked")({ active: false });
 bus.get("herdr:working")({ active: false });
 assert.deepEqual(states, ["idle", "working", "blocked", "working", "idle"]);
 bus.get("herdr:working")({ active: true });
 hooks.get("session_shutdown")({}, ctx);
 bus.get("herdr:working")({ active: true });
 assert.deepEqual(states, ["idle", "working", "blocked", "working", "idle", "working"]);
 await hooks.get("session_start")({}, ctx);
 assert.equal(states.at(-1), "idle", "a retired session's hold cannot survive restart");
});
