import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, open, realpath } from 'node:fs/promises';
import path from 'node:path';

// flock is attached to the shared open file description. The helper exits;
// Pi keeps the descriptor, so the kernel releases the lock even on SIGKILL.
export async function lockWorktree(privateDir, cwd) {
  const key = createHash('sha256').update(await realpath(cwd)).digest('hex');
  await mkdir(privateDir, { recursive: true, mode: 0o700 });
  const fd = await open(path.join(privateDir, `${key}.lock`), 'a+', 0o600);
  try {
    await new Promise((resolve, reject) => {
      const child = spawn('/usr/bin/perl', ['-MFcntl=:flock', '-e', 'flock(STDIN, LOCK_EX | LOCK_NB) or exit($!{EWOULDBLOCK} ? 75 : 1)'], { stdio: [fd.fd, 'ignore', 'ignore'] });
      child.once('error', reject);
      child.once('close', (code, signal) => {
        if (code === 0) resolve();
        else if (code === 75) reject(new Error('Another spec workflow is using this checkout. Wait for it to finish, or use a separate Git worktree to run in parallel.'));
        else reject(new Error(`Cannot acquire checkout lock (${signal ?? code})`));
      });
    });
    return fd;
  } catch (error) { await fd.close(); throw error; }
}
