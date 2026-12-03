import { mkdir, lstat, realpath, readFile, writeFile, rename, rm, open } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { hash, validateSpec } from './scheduler.js';

export async function workflowDirectory(cwd, id) {
 if (!/^[a-zA-Z0-9-]+$/.test(id)) throw new Error('Invalid workflow ID');
 const root = await realpath(cwd);
 let directory = root;
 for (const segment of ['.pi', 'workflows', id]) {
  directory = path.join(directory, segment);
  await mkdir(directory, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Workflow storage must contain only real directories');
 }
 return directory;
}
export async function saveArtifact(directory, name, value) {
 if (!/^[a-zA-Z0-9_.-]+$/.test(name)) throw new Error('Invalid artifact name');
 const target = path.join(directory, name);
 const stat = await lstat(target).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
 if (stat && (!stat.isFile() || stat.isSymbolicLink())) throw new Error('Unsafe workflow artifact');
 const temporary = `${target}.${randomUUID()}.tmp`;
 try {
  await writeFile(temporary, typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  await rename(temporary, target);
 } finally { await rm(temporary, { force: true }); }
 return target;
}
export async function loadRun(cwd, id) {
 const directory = await workflowDirectory(cwd, id);
 const file = path.join(directory, 'run.json');
 const stat = await lstat(file);
 if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Unsafe run record');
 const run = JSON.parse(await readFile(file, 'utf8'));
 if (run.version !== 1 || run.id !== id || hash(validateSpec(run.spec)) !== run.specHash) throw new Error('Workflow identity or spec integrity mismatch');
 return { directory, run };
}

// Exclusive cross-session checkout lease. Stale leases are not silently stolen:
// an uncertain live owner is more dangerous than a recoverable blocked run.
export async function acquireLease(cwd, runId) {
 const directory = await workflowDirectory(cwd, 'locks');
 const file = path.join(directory, 'checkout.lock');
 const token = randomUUID();
 let handle;
 try { handle = await open(file, 'wx', 0o600); }
 catch (error) {
  if (error.code !== 'EEXIST') throw error;
  const stat = await lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Unsafe checkout lease');
  const owner = JSON.parse(await readFile(file, 'utf8'));
  if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0) throw new Error('Invalid checkout lease');
  try { process.kill(owner.pid, 0); }
  catch (probe) {
   if (probe.code !== 'ESRCH') throw probe;
   // Only recover the same run. Other runs require explicit reconciliation.
   if (owner.runId !== runId) throw new Error('An interrupted different workflow owns this checkout');
   await rm(file);
   return acquireLease(cwd, runId);
  }
  throw new Error(`Checkout already owned by workflow ${owner.runId}`);
 }
 await handle.writeFile(JSON.stringify({ pid: process.pid, runId, token }));
 await handle.close();
 return async () => {
  const owner = JSON.parse(await readFile(file, 'utf8'));
  if (owner.token !== token) throw new Error('Checkout lease changed unexpectedly');
  await rm(file);
 };
}
