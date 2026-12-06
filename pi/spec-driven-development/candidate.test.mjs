import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {inspectCandidate} from '../agent/extensions/pi-spec-driven-development/candidate.mjs';
test('fingerprint notices binary content and staging changes without modifying the checkout',async t=>{
  const cwd=mkdtempSync(path.join(os.tmpdir(),'pi-sdd-git-')); t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgSign=false',...args],{cwd});
  git('init','-q');git('commit','--allow-empty','-qm','baseline');writeFileSync(path.join(cwd,'user.bin'),Buffer.from([0,1]));
  const before=await inspectCandidate(cwd);assert.deepEqual(await inspectCandidate(cwd),before);
  writeFileSync(path.join(cwd,'user.bin'),Buffer.from([0,2]));const edited=await inspectCandidate(cwd);assert.notEqual(edited.fingerprint,before.fingerprint);
  git('add','user.bin');const staged=await inspectCandidate(cwd);assert.notEqual(staged.fingerprint,edited.fingerprint);assert.deepEqual(staged.paths,edited.paths);
});
