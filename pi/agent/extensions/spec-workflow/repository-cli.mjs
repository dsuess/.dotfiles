// Invoked through Pi's routed Bash tool, never as an unrestricted host mutator.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, readFile, readlink, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { hash, safeFile } from './scheduler.js';
const exec = promisify(execFile);
const git = async (...args) => (await exec('git', args, { maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } })).stdout;
const internal = file => file.startsWith('.pi/workflows/');
export async function snapshot() {
 const root = (await git('rev-parse', '--show-toplevel')).trim();
 if (await realpath(process.cwd()) !== await realpath(root)) throw new Error('Start workflows at the repository root');
 const head = (await git('rev-parse', 'HEAD')).trim();
 const index = await git('ls-files', '--stage', '-z');
 if (index.split('\0').some(row => row && !/^\d+ [a-f0-9]+ 0\t/.test(row))) throw new Error('Resolve unmerged index entries before starting');
 const names = [...new Set((await git('ls-files', '--cached', '--others', '--exclude-standard', '-z')).split('\0').filter(Boolean))].filter(f => !internal(f)).sort();
 const files = {};
 for (const file of names) {
  const absolute = path.resolve(root, file);
  const stat = await lstat(absolute).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (!stat) { files[file] = null; continue; }
  if (!stat.isFile() && !stat.isSymbolicLink()) throw new Error(`Unsupported repository entry: ${file}`);
  files[file] = { hash: hash(stat.isSymbolicLink() ? await readlink(absolute) : (await readFile(absolute)).toString('base64')), mode: stat.mode & 0o777, symlink: stat.isSymbolicLink() };
 }
 const dirty = [...new Set([
  ...(await git('diff', '--name-only', '-z', 'HEAD')).split('\0'),
  ...(await git('ls-files', '--others', '--exclude-standard', '-z')).split('\0'),
 ].filter(f => f && !internal(f)))];
 return { root, head, index: hash(index), files, dirty, hash: hash({ head, index, files }) };
}
export const changedFiles = (before, after) => [...new Set([...Object.keys(before.files), ...Object.keys(after.files)])].filter(file => JSON.stringify(before.files[file] ?? null) !== JSON.stringify(after.files[file] ?? null));

export async function validateOwnership(files) {
 const root = await realpath(process.cwd());
 const canonical = [];
 for (const file of files) {
  if (!safeFile(file)) throw new Error(`Unsafe ownership path: ${file}`);
  let cursor = root;
  for (const segment of file.split('/')) {
   cursor = path.join(cursor, segment);
   const stat = await lstat(cursor).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
   if (stat?.isSymbolicLink()) throw new Error(`Ownership cannot cross symlinks: ${file}`);
  }
  canonical.push(file);
 }
 return canonical;
}

export async function commitCandidate(request) {
 const current = await snapshot();
 if (current.hash !== request.candidate.hash) throw new Error('Candidate changed after verification');
 if (current.head !== request.baseline.head || current.index !== request.baseline.index) throw new Error('HEAD or index drifted during workflow');
 const files = changedFiles(request.baseline, current);
 if (files.some(file => request.baseline.dirty.includes(file))) throw new Error('Cannot automatically commit files containing pre-existing changes; reconcile attribution first');
 if (!files.length) return { commit: null, snapshot: current };
 await validateOwnership(files);
 // --only commits precisely these paths, leaving unrelated staged changes alone.
 // A persisted intent and the unique trailer allow crash recovery without replay.
 const tracked = new Set((await git('ls-files', '-z')).split('\0'));
 const additions = files.filter(file => !tracked.has(file) && current.files[file]);
 if (additions.length) await git('add', '--intent-to-add', '--', ...additions);
 await git('commit', '--only', '-m', `${request.title}\n\nPi-Workflow: ${request.id}`, '--', ...files);
 const result = await snapshot();
 const committed = (await git('diff-tree', '--no-commit-id', '--name-only', '-r', '-z', result.head)).split('\0').filter(Boolean).sort();
 if (JSON.stringify(committed) !== JSON.stringify([...files].sort())) throw new Error('Commit paths differ from verified candidate; inspect hooks and reconcile');
 for (const file of files) {
  if (current.files[file]) {
   const { stdout: bytes } = await exec('git', ['show', `${result.head}:${file}`], { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 });
   if (hash(current.files[file].symlink ? bytes.toString() : bytes.toString('base64')) !== current.files[file].hash) throw new Error('Committed content differs from verified candidate; reverify');
  }
  if (JSON.stringify(current.files[file] ?? null) !== JSON.stringify(result.files[file] ?? null)) throw new Error('Commit hooks modified verified content; reverify');
 }
 return { commit: result.head, snapshot: result };
}

async function main() {
 const [action, encoded, outputFile] = process.argv.slice(2);
 const request = encoded ? JSON.parse(encoded.startsWith('@') ? await readFile(encoded.slice(1), 'utf8') : Buffer.from(encoded, 'base64').toString()) : undefined;
 let result;
 if (action === 'snapshot') result = await snapshot();
 else if (action === 'ownership') result = await validateOwnership(request);
 else if (action === 'commit') result = await commitCandidate(request);
 else if (action === 'reconcile-commit') {
  const current = await snapshot();
  const message = await git('log', '-1', '--format=%B');
  const trailer = message.split('\n').includes(`Pi-Workflow: ${request.id}`);
  const parent = trailer ? (await git('rev-parse', 'HEAD^')).trim() : null;
  const matches = trailer && parent === request.baseline.head;
  const expected = changedFiles(request.baseline, request.candidate).sort();
  const actual = (await git('diff-tree', '--no-commit-id', '--name-only', '-r', '-z', current.head)).split('\0').filter(Boolean).sort();
  result = { matched: matches && JSON.stringify(expected) === JSON.stringify(actual) && changedFiles(request.candidate, current).length === 0, commit: current.head, snapshot: current };
 } else throw new Error(`Unknown repository operation ${action}`);
 if (outputFile) {
  await writeFile(outputFile, JSON.stringify(result), { mode: 0o600, flag: 'wx' });
  console.log(`PI_WORKFLOW_ARTIFACT:${outputFile}`);
 } else console.log(`PI_WORKFLOW_RESULT:${JSON.stringify(result)}`);
}
if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) main().catch(error => { console.error(error.message); process.exitCode = 1; });
