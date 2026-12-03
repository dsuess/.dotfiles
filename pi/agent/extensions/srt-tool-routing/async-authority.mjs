import { Worker } from "node:worker_threads";

function authorityWorker(kind, options) {
  let worker, sequence = 0, retired = false;
  const pending = new Map();
  const activeDialogs = new Map();
  const fail = error => { for (const item of pending.values()) item.reject(error); pending.clear(); };
  function start() {
    if (retired) throw new Error("Authority worker retired");
    if (worker) return worker;
    worker = new Worker(new URL("./authority-worker.mjs", import.meta.url), { workerData: { kind, options } });
    worker.on("message", message => {
      if (message.notify !== undefined) {
        for (const item of pending.values()) if (item.ctx && !item.signal?.aborted) { item.ctx.ui?.notify?.(message.notify, message.level); break; }
        return;
      }
      if (message.dialog !== undefined) {
        const item = pending.get(message.request);
        if (retired || !item || item.signal?.aborted) { worker.postMessage({ dialog: message.dialog, value: false }); return; }
        activeDialogs.set(message.dialog, worker);
        item.onApproval?.(true);
        Promise.resolve().then(() => item.ctx.ui.confirm(message.title, message.text, { signal: item.signal })).then(
          value => worker?.postMessage({ dialog: message.dialog, value: value === true && !item.signal?.aborted }),
          () => worker?.postMessage({ dialog: message.dialog, value: false }),
        ).finally(() => { activeDialogs.delete(message.dialog); item.onApproval?.(false); }).catch(() => {});
        return;
      }
      const item = pending.get(message.id);
      if (!item) return;
      pending.delete(message.id);
      if (message.error) item.reject(Object.assign(new Error(message.error.message), { code: message.error.code }));
      else item.resolve(message.value);
    });
    worker.on("error", fail);
    worker.on("exit", () => { worker = null; fail(new Error("Authority worker stopped")); });
    return worker;
  }
  return {
    call(method, args = [], extra = {}) {
      try {
        const target = start(), id = ++sequence;
        return new Promise((resolve, reject) => { pending.set(id, { resolve, reject, ...extra }); target.postMessage({ id, method, args }); });
      } catch (error) { return Promise.reject(error); }
    },
    async close() {
      retired = true;
      for (const [dialog, target] of activeDialogs) target.postMessage({ dialog, value: false });
      activeDialogs.clear();
      // Do not terminate inside an atomic save/lock cleanup. All operations are
      // local and bounded; waiting here is asynchronous, never on the UI thread.
      await Promise.allSettled([...pending.values()].map(item => new Promise(resolve => {
        const success = item.resolve, failure = item.reject;
        item.resolve = value => { success(value); resolve(); };
        item.reject = error => { failure(error); resolve(); };
      })));
      await worker?.terminate();
    },
  };
}

export function createAsyncWorkspaceApproval(options) {
  const rpc = authorityWorker("approval", options);
  let context, cached = { servers: [], errors: [] };
  const data = ctx => ({ cwd: ctx.cwd, hasUI: ctx.hasUI, mode: ctx.mode, projectTrusted: ctx.isProjectTrusted?.() === true });
  return {
    // Synchronous upstream declaration/configuration hooks read snapshots only.
    load(ctx) { if (ctx) context = ctx; return cached; },
    async refresh(ctx = context) { context = ctx; cached = await rpc.call("load", [data(ctx)]); return cached; },
    async initialize(ctx, retry, signal, onApproval) {
      context = ctx;
      const next = await rpc.call("initialize", [data(ctx), retry], { ctx, signal, onApproval });
      if (!signal?.aborted) cached = next;
    },
    validate: server => rpc.call("validate", [server]),
    inspection: (server, cwd, projectTrusted) => rpc.call("inspection", [server, cwd, projectTrusted]),
    status: () => rpc.call("status"),
    revoke: () => rpc.call("revoke"),
    close: () => rpc.close(),
  };
}

export function createAsyncFilesystemConfiguration(options) {
  const rpc = authorityWorker("configuration", options);
  return {
    read: () => rpc.call("read"),
    prepare: (change, saved) => rpc.call("prepare", [change, saved]),
    commit: candidate => rpc.call("commit", [candidate]),
    close: () => rpc.close(),
  };
}
