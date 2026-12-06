import { FileCheckpointStore, type OpenCheckpointRequest } from '@shying/pi-graph/runtime';

// Validate the authoritative snapshot *after* acquiring the native exclusive lease.
// A writer (or shell-capable verifier) with an incomplete result is never replayed.
export class RecoveryStore extends FileCheckpointStore {
  constructor(dir: string, private binding: string, private fingerprint: () => Promise<string>, options = {}) { super(dir, options); }
  override async open(request: OpenCheckpointRequest) {
    const run = await super.open(request);
    if (request.mode !== 'resume') return run;
    try {
      const s = run.snapshot, input = s.state.input as any;
      if (input.binding !== this.binding) throw new Error('Checkpoint belongs to another session, checkout or model assignment');
      if (s.status !== 'running' && s.status !== 'completed') throw new Error(`Cannot resume a ${s.status} run`);
      if (Object.keys(s.inFlight?.progress ?? {}).length) throw new Error('Interrupted operation has uncertain effects; refusing to replay it');
      const completed = Object.values(s.inFlight?.completed ?? {}).flatMap(n => n.writes);
      const expected = completed.find(w => w.path === 'fingerprint')?.value ?? s.state.fingerprint ?? input.fingerprint;
      if (expected !== await this.fingerprint()) throw new Error('Candidate changed since checkpoint; refusing to resume');
      return run;
    } catch (error) { await run.close(); throw error; }
  }
}
