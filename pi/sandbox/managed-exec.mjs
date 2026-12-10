import { spawn } from 'node:child_process';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const failure = (code, message) => Object.assign(new Error(message), { code });

/** Connection-owned Bash executions. Admission precedes sandbox wrapping. */
export class ManagedExecutions {
  constructor({ wrap, environment, emit, kill = (pid, signal) => process.kill(-pid, signal), limit = 8 }) {
    this.wrap = wrap;
    this.environment = environment;
    this.emit = emit;
    this.kill = kill;
    this.limit = limit;
    this.operations = new Map();
    this.retired = new WeakSet();
    this.closed = false;
    this.cleanupError = null;
  }
  async execute(owner, requestId, params, policy) {
    if (this.closed || this.cleanupError || owner.destroyed || this.retired.has(owner)) throw failure('managed_unavailable', 'managed authority is retired');
    if (this.operations.size >= this.limit) throw failure('busy', 'managed process limit reached');
    const operation = { owner, requestId, cancelled: false, child: null, cleanup: null, settled: null };
    this.operations.set(operation, operation);
    const run = async () => {
      const wrapped = await this.wrap(params, policy);
      if (operation.cancelled || this.closed || owner.destroyed || this.retired.has(owner)) {
        return { exitCode: 1, signal: null, cancelled: true };
      }
      const child = spawn(wrapped.argv[0], wrapped.argv.slice(1), {
        cwd: params.cwd, env: this.environment(wrapped, params, policy), detached: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
      operation.child = child;
      let result;
      const closed = new Promise(resolve => child.once('close', resolve));
      const exited = new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', (exitCode, signal) => resolve({ exitCode: exitCode ?? 1, signal }));
      });
      for (const name of ['stdout', 'stderr']) child[name].on('data', chunk => {
        if (!operation.cancelled && !owner.destroyed) this.emit(owner, requestId, name, chunk);
      });
      const timeout = setTimeout(() => { void this.cancel(owner, requestId).catch(() => {}); }, params.timeoutMs);
      timeout.unref?.();
      try {
        result = await exited;
        // Also retire descendants when their shell exits naturally.
        await this.cleanup(operation);
        await closed;
        return { ...result, cancelled: operation.cancelled };
      } catch (error) {
        await this.cleanup(operation);
        throw error;
      } finally { clearTimeout(timeout); }
    };
    operation.settled = run().finally(() => { if (!operation.cleanupFailed) this.operations.delete(operation); });
    operation.settled.catch(() => {});
    return operation.settled;
  }
  cleanup(operation) {
    if (operation.cleanup) return operation.cleanup;
    operation.cleanup = (async () => {
      const pid = operation.child?.pid;
      if (!pid) return;
      const signal = name => {
        try { this.kill(pid, name); return true; }
        catch (error) { if (error.code === 'ESRCH') return false; throw error; }
      };
      if (!signal('SIGTERM')) return;
      await wait(100);
      signal('SIGKILL');
      const deadline = Date.now() + 2000;
      while (signal(0)) {
        if (Date.now() >= deadline) throw failure('managed_cleanup', 'managed process group did not retire');
        await wait(20);
      }
    })().catch(error => { operation.cleanupFailed = true; this.cleanupError = error; throw error; });
    return operation.cleanup;
  }
  async cancel(owner, requestId) {
    const operation = [...this.operations.values()].find(op => op.owner === owner && op.requestId === requestId);
    if (!operation) return false;
    operation.cancelled = true;
    if (operation.child) await this.cleanup(operation);
    // Await wrapping/cleanup too: cancellation cannot release authority early.
    await operation.settled;
    return true;
  }
  async retire(owner) {
    this.retired.add(owner);
    await Promise.all([...this.operations.values()].filter(op => op.owner === owner).map(op => this.cancel(owner, op.requestId)));
    if (this.cleanupError) throw this.cleanupError;
  }
  allow(owner) {
    if ([...this.operations.values()].some(op => op.owner === owner)) throw failure('managed_cleanup', 'old managed authority remains');
    this.retired.delete(owner);
  }
  async shutdown() {
    this.closed = true;
    await Promise.all([...new Set([...this.operations.values()].map(op => op.owner))].map(owner => this.retire(owner)));
  }
}
