import { ManagedExecutions } from '../../../sandbox/managed-exec.mjs';

/** Host access is selected only by SRT off or the explicit --yolo launch. */
export async function runNative(command, cwd, signal, onData) {
  const owner = {};
  const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => typeof value === 'string' && !key.startsWith('PI_SRT_') && key !== 'PI_LAUNCHER_CHAIN' && key !== 'PI_EXPLICIT_HOST_MODE'));
  const pool = new ManagedExecutions({
    wrap: async () => ({ argv: ['/bin/bash', '-c', command] }),
    environment: () => env,
    emit: (_owner, _id, _name, data) => onData(data),
  });
  const abort = () => { void pool.cancel(owner, 1).catch(() => {}); };
  if (signal.aborted) throw Object.assign(new Error('operation cancelled'), { code: 'cancelled' });
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await pool.execute(owner, 1, { cwd, timeoutMs: 3600000 }, {});
  } finally { signal.removeEventListener('abort', abort); }
}
