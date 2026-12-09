import assert from "node:assert/strict";
import test from "node:test";
import { observeConnection } from "./preparation.mjs";
test("observation forwards request cancellation options", async () => {
 const controller = new AbortController(); let received;
 const transport = { send: async (_message, options) => { received = options; }, onMessage() {}, onError() {}, onClose() {} };
 observeConnection(transport, () => {});
 await transport.send({ id: 1, method: "initialize" }, { signal: controller.signal });
 assert.equal(received.signal, controller.signal);
});
for (const tools of [false, true]) test(`transport readiness requires protocol completion (tools=${tools})`, async () => {
 const listeners = {}, states = [];
 const transport = { send: async () => {}, onMessage(fn) { listeners.message = fn; }, onError(fn) { listeners.error = fn; }, onClose(fn) { listeners.close = fn; } };
 observeConnection(transport, state => states.push(state));
 assert.deepEqual(states, []);
 await transport.send({ id: 1, method: "initialize" });
 listeners.message({ id: 1, result: { capabilities: tools ? { tools: {} } : {} } });
 if (tools) {
  assert.deepEqual(states, []);
  await transport.send({ id: 2, method: "tools/list" });
  listeners.message({ id: 2, result: { tools: [], nextCursor: "next" } });
  assert.deepEqual(states, []);
  await transport.send({ id: 3, method: "tools/list" });
  listeners.message({ id: 3, result: { tools: [] } });
 }
 assert.deepEqual(states, ["connected"]);
 listeners.error(new Error("lost"));
 assert.equal(states.at(-1), "unavailable");
});
