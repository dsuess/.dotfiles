import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";
import { performance } from "node:perf_hooks";
import fs from "node:fs";
import childProcess from "node:child_process";
import { createPiJiti } from "../test-helpers.mjs";
const jiti = await createPiJiti(import.meta.url);
const { default: statusbar } = await jiti.import(process.env.PI_FOOTER_TEST_FIXTURE || "../agent/extensions/statusbar.ts");
const { SANDBOX_LIFECYCLE_EVENT } = await jiti.import("../agent/extensions/srt-tool-routing/events.ts");
const { visibleWidth } = await jiti.import("@earendil-works/pi-tui");
const spinner = /[⠖⠲⢲⢰⣰⣠⣄⣆⡆⡖]/;
const descriptions = /(?:git|mcp|prompt|sandbox): (?:discovering|approval|starting|connecting|unavailable|connected|failed|waiting|checkpoint|model handoff)|waiting for you/i;
function line(h) {
 const rows = h.footer.render(160);
 assert.equal(rows.length, 1);
 assert.doesNotMatch(rows[0], descriptions);
 return rows[0];
}

export function footerHarness() {
 const handlers = new Map(), bus = new Map();
 let footer, scans = 0, projections = 0, workingVisible, renders = 0, idle = false;
 let usage = { tokens: 1000, percent: 1 };
 let branch = Array.from({ length: 20000 }, () => ({ type: "message", message: { role: "assistant", usage: { cost: { total: 0.001 } } } }));
 const pi = { on: (name, fn) => handlers.set(name, fn), events: { on: (name, fn) => bus.set(name, fn) }, getThinkingLevel: () => "high" };
 const ctx = { cwd: "/fixture", model: { id: "local", contextWindow: 100000 }, getContextUsage: () => { projections++; return usage; },
  isIdle: () => idle,
  sessionManager: { getBranch: () => { scans++; return branch; } },
  ui: { setWorkingVisible: value => { workingVisible = value; }, setFooter: fn => { footer?.dispose(); footer = fn({ requestRender() { renders++; } }, {}, { onBranchChange: () => () => {} }); } } };
 statusbar(pi);
 return { ctx, fire: (name, event = {}) => handlers.get(name)?.(event, ctx), bus,
  get footer() { return footer; }, get workingVisible() { return workingVisible; }, get renders() { return renders; }, get counts() { return { scans, projections }; },
  setIdle: value => { idle = value; }, setUsage: value => { usage = value; }, setBranch: value => { branch = value; } };
}

test("pre-session preparation appears inline and suppresses native working status", async t => {
 fakeTimers(t); const h = footerHarness();
 h.bus.get("pi:preparation")({ owner: "git", state: "discovering" });
 await h.fire("session_start");
 const rows = h.footer.render(160);
 assert.equal(rows.length, 1);
 assert.equal(h.workingVisible, false);
 assert.doesNotMatch(rows[0], /git: discovering/);
 assert.match(rows[0], /[⠖⠲⢲⢰⣰⣠⣄⣆⡆⡖]/);
 h.footer.dispose();
});

test("pre-agent work animates until final settlement", async t => {
 const timers = fakeTimers(t);
 const h = footerHarness(); await h.fire("session_start");
 await h.fire("before_agent_start");
 assert.equal(timers.active.size, 1);
 const first = h.footer.render(160)[0]; timers.tick();
 assert.notEqual(h.footer.render(160)[0], first);
 await h.fire("agent_start"); await h.fire("agent_end");
 assert.equal(timers.active.size, 1, "agent_end may precede continuation or retry");
 await h.fire("agent_start"); await h.fire("agent_end"); await h.fire("agent_settled");
 assert.equal(timers.active.size, 0);
 assert.doesNotMatch(h.footer.render(160)[0], /[⠖⠲⢲⢰⣰⣠⣄⣆⡆⡖]/);
 h.footer.dispose();
});

test("spinner slot keeps every footer column fixed across activity transitions and widths", async t => {
 const timers = fakeTimers(t); const h = footerHarness(); await h.fire("session_start");
 const snapshot = () => Array.from({ length: 181 }, (_, width) =>
  stripVTControlCharacters(h.footer.render(width)[0]).replace(spinner, " "));
 try {
  const idle = snapshot();
  assert.ok(idle[180].startsWith(" \uf07b"), "status segments start at the left edge");
  assert.equal(idle[180].length, 180, "idle footer reserves space through the right edge");
  const update = h.bus.get("pi:preparation");
  update({ owner: "git", state: "discovering" });
  assert.deepEqual(snapshot(), idle);
  for (const width of [3, 20, 80, 180]) {
   const active = stripVTControlCharacters(h.footer.render(width)[0]);
   assert.equal(visibleWidth(active), width);
   assert.match(active.slice(-3), /^ [⠖⠲⢲⢰⣰⣠⣄⣆⡆⡖] $/, `right-aligned at width ${width}`);
  }
  for (let frame = 0; frame < 10; frame++) { timers.tick(); assert.deepEqual(snapshot(), idle); }
  update({ owner: "git", state: null });
  assert.deepEqual(snapshot(), idle);
  await h.fire("agent_start"); assert.deepEqual(snapshot(), idle);
  await h.fire("ui_prompt_start"); assert.deepEqual(snapshot(), idle);
  await h.fire("agent_settled"); await h.fire("ui_prompt_end");
  assert.deepEqual(snapshot(), idle);
  assert.equal(timers.active.size, 0);
 } finally { h.footer.dispose(); }
});

test("spinner frames occupy only the lower three Braille dot rows", async t => {
 const timers = fakeTimers(t); const h = footerHarness(); await h.fire("session_start");
 await h.fire("agent_start");
 try {
  const frames = new Set();
  for (let i = 0; i < 10; i++) {
   const glyph = stripVTControlCharacters(line(h)).at(-2);
   assert.match(glyph, spinner);
   assert.equal((glyph.codePointAt(0) - 0x2800) & 0x09, 0, "top dot row stays empty");
   assert.equal(visibleWidth(glyph), 1);
   frames.add(glyph); timers.tick();
  }
  assert.equal(frames.size, 10);
 } finally { h.footer.dispose(); }
});

function fakeTimers(t) {
 const active = new Map(); let id = 0;
 t.mock.method(globalThis, "setInterval", (fn, ms) => { assert.equal(ms, 100); const token = ++id; active.set(token, fn); return token; });
 t.mock.method(globalThis, "clearInterval", token => { active.delete(token); });
 return { active, tick: () => { for (const fn of [...active.values()]) fn(); } };
}

test("terminal and combined service states animate only while work is active", async t => {
 const timers = fakeTimers(t); const h = footerHarness();
 const update = h.bus.get("pi:preparation");
 update({ owner: "mcp", state: "approval + connecting + unavailable" });
 await h.fire("session_start");
 assert.equal(timers.active.size, 1);
 assert.match(line(h), spinner);
 const first = line(h); timers.tick(); assert.notEqual(line(h), first);
 for (const state of ["approval", "unavailable", "connected", "failed", "connected + unavailable"]) {
  update({ owner: "mcp", state });
  assert.equal(timers.active.size, 0, state);
  assert.doesNotMatch(line(h), spinner, state);
 }
 update({ owner: "prompt", state: "failed" });
 assert.equal(timers.active.size, 0, "a failed prompt is not active preparation");
 update({ owner: "prompt", state: null });
 update({ owner: "sandbox", state: "starting" }); update({ owner: "git", state: "discovering" });
 assert.equal(timers.active.size, 1);
 update({ owner: "sandbox", state: "failed" });
 assert.equal(timers.active.size, 1);
 update({ owner: "git", state: null });
 assert.equal(timers.active.size, 0);
 assert.doesNotMatch(line(h), spinner);
 h.footer.dispose();
});

test("all active preparation kinds show only animated activity; terminal states alone are idle", async t => {
 const timers = fakeTimers(t); const h = footerHarness(); await h.fire("session_start");
 const update = h.bus.get("pi:preparation");
 for (const [owner, states] of [
  ["prompt", ["waiting", "waiting for Git", "waiting for MCP", "checkpoint", "model handoff"]],
  ["git", ["discovering"]], ["sandbox", ["starting"]], ["mcp", ["starting", "connecting", "connected + starting"]],
 ]) {
  for (const state of states) {
   update({ owner, state });
   const first = line(h); assert.match(first, spinner, `${owner}: ${state}`);
   assert.equal(timers.active.size, 1); timers.tick(); assert.notEqual(line(h), first);
   update({ owner, state: null });
   assert.equal(timers.active.size, 0); assert.doesNotMatch(line(h), spinner);
  }
 }
 for (const [owner, state] of [["prompt", "failed"], ["git", "ready"], ["sandbox", "failed"], ["mcp", "connected"]]) {
  update({ owner, state }); assert.doesNotMatch(line(h), spinner); assert.equal(timers.active.size, 0);
 }
 await h.fire("ui_prompt_start");
 const frozen = line(h); assert.match(frozen, spinner); assert.equal(timers.active.size, 0);
 timers.tick(); assert.equal(line(h), frozen);
 await h.fire("ui_prompt_end"); assert.doesNotMatch(line(h), spinner);
 h.footer.dispose();
});

test("blocking prompts suspend and resume overlapping activity, including after abort", async t => {
 const timers = fakeTimers(t); const h = footerHarness(); await h.fire("session_start");
 const update = h.bus.get("pi:preparation");
 update({ owner: "git", state: "discovering" }); await h.fire("agent_start");
 timers.tick(); const frozen = line(h);
 await h.fire("ui_prompt_start"); await h.fire("ui_prompt_start");
 assert.equal(timers.active.size, 0); assert.equal(line(h), frozen);
 timers.tick(); assert.equal(line(h), frozen);
 await h.fire("ui_prompt_end"); assert.equal(timers.active.size, 0); assert.equal(line(h), frozen);
 await h.fire("ui_prompt_end"); assert.equal(timers.active.size, 1);
 timers.tick(); assert.notEqual(line(h), frozen, "animation resumes");
 await h.fire("ui_prompt_start"); update({ owner: "prompt", state: "checkpoint" });
 await h.fire("agent_settled", { aborted: true });
 assert.equal(timers.active.size, 0, "an independent prompt still waits for the user");
 const paused = line(h); assert.match(paused, spinner); timers.tick(); assert.equal(line(h), paused);
 await h.fire("ui_prompt_end");
 assert.equal(timers.active.size, 1, "independent git preparation continues after the prompt");
 update({ owner: "git", state: null }); assert.equal(timers.active.size, 0); assert.doesNotMatch(line(h), spinner);
 h.footer.dispose();
});

test("settlement does not erase an independent blocking prompt", async t => {
 const timers = fakeTimers(t); const h = footerHarness(); await h.fire("session_start");
 await h.fire("agent_start"); await h.fire("ui_prompt_start"); await h.fire("agent_settled", { aborted: false });
 const frozen = line(h); assert.match(frozen, spinner);
 assert.equal(timers.active.size, 0); timers.tick(); assert.equal(line(h), frozen);
 await h.fire("ui_prompt_end");
 assert.doesNotMatch(line(h), spinner);
 h.footer.dispose();
});

test("ordinary settlement leaves independent service preparation active", async t => {
 const timers = fakeTimers(t); const h = footerHarness(); await h.fire("session_start");
 const update = h.bus.get("pi:preparation");
 update({ owner: "mcp", state: "connecting" }); update({ owner: "prompt", state: "model handoff" });
 await h.fire("before_agent_start"); await h.fire("agent_start"); await h.fire("agent_end"); await h.fire("agent_settled", { aborted: false });
 assert.match(line(h), spinner);
 assert.equal(timers.active.size, 1);
 update({ owner: "mcp", state: "connected" });
 assert.equal(timers.active.size, 0);
 assert.doesNotMatch(line(h), spinner);
 h.footer.dispose();
});

test("a failed starting run clears stale prompt without cancelling independent preparation", async t => {
 const timers = fakeTimers(t); const h = footerHarness(); await h.fire("session_start");
 const update = h.bus.get("pi:preparation");
 update({ owner: "git", state: "discovering" }); update({ owner: "prompt", state: "checkpoint" });
 await h.fire("before_agent_start"); h.setIdle(true); timers.tick();
 assert.equal(timers.active.size, 1);
 assert.match(line(h), spinner);
 update({ owner: "git", state: null }); assert.equal(timers.active.size, 0);
 assert.doesNotMatch(line(h), spinner, "failed run's prompt no longer keeps activity alive");
 h.footer.dispose();
});

test("failed starting run is reconciled while an independent prompt remains open", async t => {
 const timers = fakeTimers(t); const h = footerHarness(); await h.fire("session_start");
 const update = h.bus.get("pi:preparation");
 update({ owner: "git", state: "discovering" }); update({ owner: "prompt", state: "checkpoint" });
 await h.fire("before_agent_start"); await h.fire("ui_prompt_start");
 assert.equal(timers.active.size, 1, "pre-agent failure monitoring continues while the prompt is open");
 const waiting = h.footer.render(160)[0]; timers.tick();
 assert.equal(h.footer.render(160)[0], waiting, "a blocking prompt must not animate");
 h.setIdle(true); timers.tick();
 assert.equal(timers.active.size, 0);
 assert.equal(line(h), waiting);
 await h.fire("ui_prompt_end");
 assert.match(line(h), spinner);
 assert.equal(timers.active.size, 1, "independent preparation survives the failed run");
 update({ owner: "git", state: null });
 assert.equal(timers.active.size, 0);
 assert.doesNotMatch(line(h), spinner, "failed run's prompt no longer keeps activity alive");
 h.footer.dispose();
});

test("replacement, disposal and shutdown retire timers and queued callbacks", async t => {
 const timers = fakeTimers(t); const h = footerHarness(); await h.fire("session_start");
 await h.fire("agent_start");
 const oldFooter = h.footer, oldTick = [...timers.active.values()][0];
 await h.fire("session_start", { reason: "reload" });
 assert.equal(timers.active.size, 1);
 const renders = h.renders; oldTick(); oldFooter.dispose();
 assert.equal(h.renders, renders); assert.equal(timers.active.size, 1);
 const retiredTick = [...timers.active.values()][0];
 h.footer.dispose(); assert.equal(timers.active.size, 0);
 retiredTick(); assert.equal(h.renders, renders);
 await h.fire("session_start", { reason: "new" }); assert.equal(timers.active.size, 1);
 const shutdownTick = [...timers.active.values()][0];
 await h.fire("session_shutdown", { reason: "reload" });
 assert.equal(timers.active.size, 0);
 const after = h.renders; shutdownTick();
 h.bus.get("pi:preparation")({ owner: "git", state: "discovering" });
 await h.fire("agent_start"); assert.equal(h.renders, after); assert.equal(timers.active.size, 0);
 h.footer.dispose();
});

test("large-history redraws use cached state; lifecycle boundaries refresh finalized state", async t => {
 const timers = fakeTimers(t); const h = footerHarness();
 await h.fire("session_start", { reason: "startup" });
 await h.fire("agent_start");
 const before = h.counts;
 const forbidden = () => { throw new Error("footer redraw/tick must not access filesystem or spawn processes"); };
 const guards = [
  ...["readFileSync", "statSync", "readdirSync", "openSync"].map(name => t.mock.method(fs, name, forbidden)),
  ...["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync"].map(name => t.mock.method(childProcess, name, forbidden)),
 ];
 const start = performance.now();
 try { for (let i = 0; i < 200; i++) { timers.tick(); h.footer.render(i % 2 ? 160 : 80); } }
 finally { for (const guard of guards) guard.mock.restore(); }
 const elapsed = performance.now() - start;
 assert.deepEqual(h.counts, before, "footer redraw must not scan history or project context");
 assert.ok(elapsed < 100, `cached footer batch stalled: ${elapsed.toFixed(1)}ms > 100ms`);
 console.log(`200 animated redraws, 20,000 entries: ${elapsed.toFixed(1)}ms; zero scans/projections`);
 assert.match(h.footer.render(200).join(), /1\.0k/);
 assert.match(h.footer.render(200).join(), /\$20\.00/);
 for (const event of ["turn_start", "turn_end", "agent_end", "agent_settled", "session_tree", "session_compact", "model_select"]) {
  const counts = h.counts;
  h.setUsage({ tokens: null, percent: null });
  h.setBranch([{ type: "message", message: { role: "assistant", usage: { cost: { total: 0.123 } } } }]);
  await h.fire(event, { model: { id: "replacement" } });
  assert.equal(h.counts.scans, counts.scans + 1, event);
  assert.equal(h.counts.projections, counts.projections + 1, event);
  assert.match(h.footer.render(200).join(), /\$0\.12/);
  assert.doesNotMatch(h.footer.render(200).join(), /1\.0k/);
 }
 h.setUsage({ tokens: 5000, percent: 5 });
 for (const reason of ["reload", "new", "resume", "fork"]) {
  await h.fire("session_start", { reason });
  assert.match(h.footer.render(200).join(), /5\.0k/);
 }
 h.bus.get(SANDBOX_LIFECYCLE_EVENT)({ mode: "off", state: "ready" });
 assert.match(h.footer.render(20).join(), /sandbox: off/);
 h.footer.dispose();
});

test("sandbox health and preparation remain independent, including narrow off mode", async t => {
 fakeTimers(t); const h = footerHarness();
 await h.fire("session_start");
 const update = h.bus.get("pi:preparation");
 h.bus.get(SANDBOX_LIFECYCLE_EVENT)({ health: "healthy", mode: "on" });
 for (const state of ["connecting", "approval", "unavailable", "connected"]) {
  update({ owner: "mcp", state });
  if (state === "connecting") assert.match(line(h), spinner);
  else assert.doesNotMatch(line(h), spinner);
 }
 for (const state of ["waiting", "checkpoint", "model handoff"]) {
  update({ owner: "prompt", state });
  assert.match(line(h), spinner);
 }
 update({ owner: "prompt", state: null });
 h.bus.get(SANDBOX_LIFECYCLE_EVENT)({ health: "healthy", mode: "off" });
 update({ owner: "mcp", state: "connecting" });
 assert.match(h.footer.render(20)[0], /sandbox: off/);
 assert.equal(h.footer.render(20).length, 1);
 assert.match(line(h), spinner);
 const counts = h.counts;
 for (let i = 0; i < 200; i++) h.footer.render(80);
 assert.deepEqual(h.counts, counts);
 update({ owner: "mcp", state: null }); update({ owner: "prompt", state: null });
 assert.equal(h.footer.render(80).length, 1);
 await h.fire("session_shutdown");
 update({ owner: "mcp", state: "connecting" });
 assert.equal(h.footer.render(80).length, 1);
 h.footer.dispose();
});

test("one ANSI-width-safe row preserves wide metrics and prioritizes the red host warning", async t => {
 fakeTimers(t); const h = footerHarness(); await h.fire("session_start");
 h.bus.get("pi:preparation")({ owner: "mcp", state: "approval + connecting + unavailable" });
 h.bus.get(SANDBOX_LIFECYCLE_EVENT)({ health: "healthy", mode: "off" });
 const full = h.footer.render(240)[0];
 assert.match(full, spinner); assert.doesNotMatch(full, descriptions);
 for (const expected of [/fixture/, /local/, /\[high\]/, /1\.0k/, /\$20\.00/, /sandbox: off/, /host access/]) assert.match(full, expected);
 for (let width = 0; width <= 180; width++) {
  const rows = h.footer.render(width);
  assert.equal(rows.length, 1); assert.ok(visibleWidth(rows[0]) <= width, `${width}: ${visibleWidth(rows[0])}`);
  if (width >= 12) assert.match(rows[0], /sandbox: off/);
  if (width >= visibleWidth("● sandbox: off — host access") + 3) {
   assert.match(stripVTControlCharacters(rows[0]).slice(-3), /^ [⠖⠲⢲⢰⣰⣠⣄⣆⡆⡖] $/);
  }
  if (width >= 3) assert.match(rows[0], /\x1b\[38;2;243;139;168m/);
 }
 h.footer.dispose();
});
