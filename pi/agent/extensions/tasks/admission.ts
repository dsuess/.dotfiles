// Pi loads extension modules independently. The SessionManager is stable within
// a conversation and across /reload; reservations are never persisted to history.
type Gate = { spec: boolean; jobs: number };
const KEY = Symbol.for('dotfiles.pi.tasks.admission.v1');
const memory = globalThis as typeof globalThis & { [KEY]?: WeakMap<object, Gate> };
const gates = memory[KEY] ??= new WeakMap<object, Gate>();

function gateFor(owner: object): Gate {
  let gate = gates.get(owner);
  if (!gate) { gate = { spec: false, jobs: 0 }; gates.set(owner, gate); }
  return gate;
}

/** Reserve synchronously before any preflight or execution awaits. */
export function reserveSpec(owner: object): () => void {
  const gate = gateFor(owner);
  if (gate.spec) throw new Error('A workflow is already running');
  if (gate.jobs) throw new Error('Stop background shell jobs before starting a workflow');
  gate.spec = true;
  let released = false;
  return () => { if (!released) { released = true; gate.spec = false; } };
}

export function reserveJob(owner: object): () => void {
  const gate = gateFor(owner);
  if (gate.spec) throw new Error('Background shell jobs are unavailable during a workflow');
  gate.jobs++;
  let released = false;
  return () => { if (!released) { released = true; gate.jobs--; } };
}
