import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { lockWorktree } from '../agent/extensions/pi-spec-driven-development/worktree-lock.mjs';

test('only one spec workflow can own a checkout, including through a path alias', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pi-spec-lock-'));
  t.after(() => rm(root, { recursive:true, force:true }));
  await mkdir(path.join(root, 'repo')); const locks = path.join(root,'locks');
  const fd = await lockWorktree(locks, path.join(root,'repo'));
  try { await assert.rejects(lockWorktree(locks, `${root}/./repo`), /Cannot lock/); }
  finally { await fd.close(); }
  await (await lockWorktree(locks, path.join(root,'repo'))).close();
});
