import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, mkdir, readFile, readlink, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';

const exec = promisify(execFile);
// Read-only Git inventory, including staging and non-ignored untracked content.
// Fail closed on unsupported paths rather than marking a partial view verified.
export async function inspectCandidate(cwd) {
  const git = async (...args) => (await exec('git', ['--no-optional-locks', '-C', cwd, ...args], { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 })).stdout;
  const list = new TextDecoder('utf-8', {fatal:true}).decode(await git('ls-files','--cached','--others','--exclude-standard','-z')).split('\0').filter(Boolean);
  const hash = createHash('sha256');
  const index = await git('ls-files','--stage','-z'); hash.update(index);
  const head = await git('rev-parse','--verify','HEAD'); hash.update(head);
  // Gitlinks (submodules) are nested repositories: fingerprint them recursively.
  const gitlinks = new Set(new TextDecoder().decode(index).split('\0').filter(e => e.startsWith('160000 ')).map(e => e.slice(e.indexOf('\t') + 1)));
  const paths = Object.create(null);
  for (const name of [...new Set(list)].sort()) {
    const file = path.join(cwd, name);
    let st; try { st = await lstat(file); } catch(e) { if (e.code !== 'ENOENT') throw e; }
    let fingerprint = 'absent';
    if (st) {
      const h = createHash('sha256');
      if (gitlinks.has(name) && st.isDirectory()) {
        const nested = await lstat(path.join(file, '.git')).then(() => inspectCandidate(file), e => { if (e.code === 'ENOENT') return undefined; throw e; });
        if (nested) for (const [sub, print] of Object.entries(nested.paths)) paths[`${name}/${sub}`] = print;
        h.update(nested ? nested.fingerprint : 'uninitialized');
      } else if (st.isFile()) for await (const bytes of createReadStream(file)) h.update(bytes);
      else if (st.isSymbolicLink()) h.update(await readlink(file, {encoding:'buffer'}));
      else throw new Error(`Cannot verify unsupported candidate path: ${name}`);
      fingerprint = `${st.mode}:${h.digest('hex')}`;
    }
    paths[name] = fingerprint; hash.update(JSON.stringify([name,fingerprint]));
  }
  return { fingerprint: hash.digest('hex'), paths, index: createHash('sha256').update(index).digest('hex'), head:head.toString().trim() };
}

// A large checkout's per-path inventory exceeds the graph's state limit. Keep it
// beside the checkpoints, addressed by fingerprint; graph state holds only the summary.
export async function saveBaseline(dir, cwd) {
  const { paths, ...summary } = await inspectCandidate(cwd);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(path.join(dir, `${summary.fingerprint}.json`), JSON.stringify(paths), { mode: 0o600 });
  return { summary, paths };
}
export async function loadBaseline(dir, summary) {
  return { summary, paths: Object.assign(Object.create(null), JSON.parse(await readFile(path.join(dir, `${summary.fingerprint}.json`), 'utf8'))) };
}
