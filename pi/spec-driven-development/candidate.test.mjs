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
test('submodules are fingerprinted recursively instead of rejected',async t=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'pi-sdd-sub-')); t.after(()=>rmSync(root,{recursive:true,force:true}));
  const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','-c','protocol.file.allow=always',...args],{cwd});
  const lib=path.join(root,'lib'),cwd=path.join(root,'repo');
  for(const dir of [lib,cwd]){git(root,'init','-q',dir);}
  writeFileSync(path.join(lib,'a.txt'),'one');git(lib,'add','a.txt');git(lib,'commit','-qm','lib');
  git(cwd,'commit','--allow-empty','-qm','baseline');git(cwd,'submodule','add','-q',lib,'sub');
  const before=await inspectCandidate(cwd);assert.deepEqual(await inspectCandidate(cwd),before);
  writeFileSync(path.join(cwd,'sub','a.txt'),'two');const edited=await inspectCandidate(cwd);assert.notEqual(edited.fingerprint,before.fingerprint);
  assert.notEqual(edited.paths['sub/a.txt'],before.paths['sub/a.txt']);
  git(path.join(cwd,'sub'),'add','a.txt');assert.notEqual((await inspectCandidate(cwd)).fingerprint,edited.fingerprint);
});
test('a large checkout keeps its per-path baseline out of the checkpointed graph state',async t=>{
  const {createPiJiti,piPackageRoot}=await import('../test-helpers.mjs');
  const jiti=await createPiJiti(import.meta.url,{'typebox/value':`${piPackageRoot}/node_modules/typebox/build/value/index.mjs`});
  const load=file=>jiti.import(new URL(`../agent/extensions/pi-spec-driven-development/${file}.ts`,import.meta.url).pathname);
  const [{RecoveryStore},{runGraph},{saveBaseline,loadBaseline}]=await Promise.all([load('recovery'),load('graph'),import('../agent/extensions/pi-spec-driven-development/candidate.mjs')]);
  const root=mkdtempSync(path.join(os.tmpdir(),'pi-sdd-large-')); t.after(()=>rmSync(root,{recursive:true,force:true}));
  const cwd=path.join(root,'repo'),store=path.join(root,'runs'),baselines=path.join(root,'baselines');
  execFileSync('git',['init','-q',cwd]);execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','--allow-empty','-qm','baseline'],{cwd});
  for(let i=0;i<30500;i++) writeFileSync(path.join(cwd,`untracked-user-file-with-a-long-name-${i}.txt`),'');
  const {summary,paths}=await saveBaseline(baselines,cwd);
  assert.ok(Object.keys(paths).length>30000);assert.ok(JSON.stringify(paths).length>2*1024*1024);
  const fingerprint=async()=>summary.fingerprint;
  const report=JSON.stringify({summary:'checked',questions:[],findings:[],correctness:'pass',minimality:'pass',observations:[{criterion:'c',command:'test',observed:'ok'}]});
  const state=await runGraph('fixture',async role=>({output:role==='planner'?'plan':report,evidence:[{command:'test',output:'ok',failed:false}]}),undefined,
    {store:new RecoveryStore(store,'session',fingerprint),binding:'session',baseline:summary,fingerprint,onStart(){}});
  assert.equal(state.disposition,'verified');assert.deepEqual(state.input.baseline,summary);
  assert.deepEqual(await loadBaseline(baselines,summary),{summary,paths});
});
