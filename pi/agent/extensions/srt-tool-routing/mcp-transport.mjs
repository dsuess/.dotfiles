const MAX_MESSAGE_BYTES = 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
const closedError = () => new Error("Sandboxed MCP transport is closed; requests are never replayed");

/** MCP's exported transport contract, backed exclusively by ControllerClient. */
export class RoutedMcpTransport {
  constructor({ connect, validate, onRetire = () => {}, onAuthorityLost = () => {} }) {
    this.connect = connect;
    this.validate = validate;
    this.onRetire = onRetire;
    this.onAuthorityLost = onAuthorityLost;
    this.listeners = { message: new Set(), error: new Set(), close: new Set() };
    this.buffer = Buffer.alloc(0);
    this.stderrBuffer = Buffer.alloc(0);
    this.started = false;
    this.closed = false;
    this.channel = null;
    this.removeTerminal = null;
    this.queue = Promise.resolve();
    this.queuedBytes = 0;
    this.readinessAbort = new AbortController();
  }
  get stderr() { return this.stderrBuffer.toString("utf8"); }
  subscribe(name, listener) { this.listeners[name].add(listener); return () => this.listeners[name].delete(listener); }
  onMessage(listener) { return this.subscribe("message", listener); }
  onError(listener) { return this.subscribe("error", listener); }
  onClose(listener) { return this.subscribe("close", listener); }
  emit(name, value) { for (const listener of this.listeners[name]) listener(value); }
  async start() {
    if (this.started || this.closed) throw closedError();
    this.started = true;
    try {
      const client = await new Promise((resolve, reject) => {
        const stop = () => reject(closedError());
        this.readinessAbort.signal.addEventListener("abort", stop, { once: true });
        Promise.resolve(this.connect()).then(resolve, reject).finally(() => this.readinessAbort.signal.removeEventListener("abort", stop));
        if (this.readinessAbort.signal.aborted) stop();
      });
      if (this.closed) throw closedError();
      const launch = await this.validate(); // Revalidate at every fresh connection.
      if (this.closed) throw closedError();
      this.client = client;
      this.removeTerminal = client.onTerminal((error) => { this.onAuthorityLost(); this.fail(error); });
      this.channel = await client.openProcess(launch.argv, { cwd: launch.cwd, env: launch.env, onEvent: (name, data) => this.receive(name, data) });
      if (this.closed) { await this.channel.close(); throw closedError(); }
    } catch (error) { this.fail(error); throw error; }
  }
  receive(name, data) {
    if (this.closed) return;
    if (name === "exit") {
      if (this.buffer.length) this.emit("error", new Error("Sandboxed MCP closed with an incomplete message"));
      this.finish();
      return;
    }
    if (name === "stderr") {
      this.stderrBuffer = Buffer.concat([this.stderrBuffer, data]).subarray(-MAX_STDERR_BYTES);
      return;
    }
    try {
      this.buffer = Buffer.concat([this.buffer, data]);
      let newline;
      while ((newline = this.buffer.indexOf(10)) >= 0) {
        if (newline > MAX_MESSAGE_BYTES) throw new Error("Sandboxed MCP message exceeds its byte limit");
        const line = this.buffer.subarray(0, newline).toString("utf8").trim();
        this.buffer = this.buffer.subarray(newline + 1);
        if (!line) continue;
        const message = JSON.parse(line);
        if (!message || typeof message !== "object" || Array.isArray(message) || message.jsonrpc !== "2.0" || (typeof message.method !== "string" && !("result" in message) && !("error" in message))) throw new Error("Invalid sandboxed MCP JSON-RPC message");
        this.emit("message", message);
      }
      if (this.buffer.length > MAX_MESSAGE_BYTES) throw new Error("Sandboxed MCP message exceeds its byte limit");
    } catch (error) { this.fail(error); }
  }
  async send(message) {
    if (!this.channel || this.closed) throw closedError();
    const payload = Buffer.from(`${JSON.stringify(message)}\n`);
    if (payload.length > MAX_MESSAGE_BYTES || this.queuedBytes + payload.length > MAX_MESSAGE_BYTES) {
      const error = new Error("Sandboxed MCP input exceeds its buffer limit");
      this.fail(error);
      throw error;
    }
    this.queuedBytes += payload.length;
    const sending = this.queue.then(async () => {
      if (this.closed) throw closedError();
      await this.validate(); // Approval may be revoked while a request waits in the queue.
      if (this.closed) throw closedError();
      if (this.channel.policyGeneration !== this.client.policyGeneration) throw new Error("Sandboxed MCP policy generation is retired");
      await this.channel.send(payload);
    });
    this.queue = sending.catch(() => {});
    try { await sending; }
    catch (error) { this.fail(error); throw error; }
    finally { this.queuedBytes -= payload.length; }
  }
  fail(error) {
    if (this.closed) return;
    this.emit("error", error instanceof Error ? error : new Error(String(error)));
    void this.close().catch(() => {});
  }
  finish() {
    if (this.closed) return;
    this.closed = true;
    this.readinessAbort.abort();
    this.buffer = Buffer.alloc(0);
    this.removeTerminal?.();
    this.removeTerminal = null;
    this.onRetire();
    this.emit("close");
  }
  close() {
    if (this.closing) return this.closing;
    this.finish(); // Revoke tool authority before waiting for process cleanup.
    this.closing = Promise.resolve().then(() => this.channel?.close());
    return this.closing;
  }
}

export const routedTransportLimits = Object.freeze({ maxMessageBytes: MAX_MESSAGE_BYTES, maxStderrBytes: MAX_STDERR_BYTES });
