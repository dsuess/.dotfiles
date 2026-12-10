// The routing extension owns this in-memory capability. Missing routing never
// grants native execution; only the explicit --yolo path may run without it.
type Backend = { run(command: string, cwd: string, signal: AbortSignal, onData: (data: Buffer) => void): Promise<any> };
const KEY = Symbol.for('dotfiles.pi.tasks.routing.v1');
const memory = globalThis as typeof globalThis & { [KEY]?: WeakMap<object, Backend> };
const routes = memory[KEY] ??= new WeakMap<object, Backend>();
export function installRoute(owner: object, backend: Backend) { routes.set(owner, backend); }
export function removeRoute(owner: object, backend: Backend) { if (routes.get(owner) === backend) routes.delete(owner); }
export function routeFor(owner: object) { return routes.get(owner); }

type ManagedRuntime = { close(): Promise<void> };
const RUNTIMES = Symbol.for('dotfiles.pi.tasks.runtime.v1');
const runtimeMemory = globalThis as typeof globalThis & { [RUNTIMES]?: WeakMap<object, ManagedRuntime> };
const runtimes = runtimeMemory[RUNTIMES] ??= new WeakMap<object, ManagedRuntime>();
export function installRuntime(owner: object, runtime: ManagedRuntime) { runtimes.set(owner, runtime); }
export async function closeRuntime(owner: object) {
  const runtime = runtimes.get(owner);
  if (runtime) await runtime.close();
}
export function removeRuntime(owner: object, runtime: ManagedRuntime) { if (runtimes.get(owner) === runtime) runtimes.delete(owner); }
