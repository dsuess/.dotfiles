import { activityFor } from './activity.ts';
import { reserveJob } from './admission.ts';
import { routeFor } from './routing.ts';
import { runNative } from './native.mjs';

const ACTIVE = 4, RECENT = 20, TAIL = 8192;
type Job = { id: string; state: string; tail: Buffer; controller: AbortController; done: Promise<void>; exitCode?: number; error?: string };
const clean = (value: string) => value.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\)|.)/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');

export class Jobs {
  private jobs = new Map<string, Job>();
  private ordinal = 0;
  private retired = false;
  private closing?: Promise<void>;
  private cleanupError?: Error;
  private rows: ReturnType<typeof activityFor>;
  constructor(private ctx: any, private host = process.env.PI_EXPLICIT_HOST_MODE === '1') {
    this.rows = activityFor(ctx.sessionManager, ctx.ui);
  }
  start(command: string): string {
    if (this.retired || this.cleanupError) throw new Error('Jobs runtime is retired or cleanup failed');
    if (!command.trim()) throw new Error('A shell command is required');
    if ([...this.jobs.values()].filter(job => ['starting', 'running', 'stopping'].includes(job.state)).length >= ACTIVE) throw new Error('Background job limit reached');
    const route = routeFor(this.ctx.sessionManager);
    if (!route && (!this.host || process.env.PI_SRT_ROUTING === '1' || process.env.PI_SRT_ROUTING_SANDBOX === '1')) throw new Error('Background execution requires routed Bash authority');
    const release = reserveJob(this.ctx.sessionManager);
    const id = String(++this.ordinal), controller = new AbortController();
    const job: Job = { id, state: 'starting', tail: Buffer.alloc(0), controller, done: Promise.resolve() };
    this.jobs.set(id, job);
    this.rows.start(`job:${id}`, `💻 Shell #${id}`, 'starting');
    const data = (chunk: Buffer) => {
      if (this.retired || controller.signal.aborted) return;
      const next = chunk.length >= TAIL ? chunk.subarray(-TAIL) : Buffer.concat([job.tail, chunk]).subarray(-TAIL);
      job.tail = Buffer.from(next);
    };
    let running: Promise<any>, cleanupFailed = false;
    try {
      // Both reservations are taken before any await in the routed backend.
      running = route ? route.run(command, this.ctx.cwd, controller.signal, data) : runNative(command, this.ctx.cwd, controller.signal, data);
    } catch (error) {
      this.jobs.delete(id); this.rows.remove(`job:${id}`); release(); throw error;
    }
    job.state = 'running';
    this.rows.start(`job:${id}`, `💻 Shell #${id}`, 'running');
    job.done = Promise.resolve(running).then(result => {
      job.exitCode = result.exitCode;
      job.state = result.cancelled || controller.signal.aborted ? 'stopped' : result.exitCode === 0 ? 'succeeded' : 'failed';
    }, error => {
      cleanupFailed = Boolean((error as any)?.code === 'managed_cleanup' || (error as any)?.code === 'controller_transport' || (controller.signal.aborted && (error as any)?.code !== 'cancelled'));
      job.state = controller.signal.aborted && !cleanupFailed ? 'stopped' : 'failed';
      job.error = error instanceof Error ? error.message : String(error);
      if (cleanupFailed) this.cleanupError = new Error(`Shell cleanup could not be verified: ${job.error}`);
    }).finally(() => {
      this.rows.remove(`job:${id}`);
      if (!cleanupFailed) release();
      if (!this.retired) this.ctx.ui.notify(`Shell #${id}: ${job.state}${job.exitCode !== undefined && job.state === 'failed' ? ` (${job.exitCode})` : ''}`, job.state === 'failed' ? 'error' : 'info');
      this.trim();
    });
    return id;
  }
  private trim() {
    const completed = [...this.jobs.values()].filter(job => !['starting', 'running', 'stopping'].includes(job.state));
    for (const job of completed.slice(0, Math.max(0, completed.length - RECENT))) this.jobs.delete(job.id);
  }
  list() { return [...this.jobs.values()].map(({ id, state, exitCode }) => ({ id, state, exitCode })); }
  query(id: string, tail = false) {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`Unknown shell job: ${id}`);
    return { id, state: job.state, ...(job.exitCode === undefined ? {} : { exitCode: job.exitCode }), ...(job.error ? { error: clean(job.error) } : {}), ...(tail ? { tail: clean(job.tail.toString('utf8')) } : {}) };
  }
  async stop(id: string) {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`Unknown shell job: ${id}`);
    if (['starting', 'running', 'stopping'].includes(job.state)) {
      job.state = 'stopping'; job.controller.abort(); await job.done;
    }
    if (this.cleanupError) throw this.cleanupError;
    return this.query(id);
  }
  close() {
    if (this.closing) return this.closing;
    this.retired = true;
    const active = [...this.jobs.values()].filter(job => ['starting', 'running', 'stopping'].includes(job.state));
    for (const job of active) { job.state = 'stopping'; job.controller.abort(); }
    return this.closing = Promise.all(active.map(job => job.done)).then(() => { if (this.cleanupError) throw this.cleanupError; });
  }
}
