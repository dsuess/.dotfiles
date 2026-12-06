import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, appendFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPiJiti, piPackageRoot } from '../test-helpers.mjs';
const jiti = await createPiJiti(import.meta.url, { 'typebox/value': `${piPackageRoot}/node_modules/typebox/build/value/index.mjs` });
const load = file => jiti.import(fileURLToPath(new URL(`../agent/extensions/pi-spec-driven-development/${file}.ts`, import.meta.url)));
const {RecoveryStore} = await load('recovery'); const {runGraph} = await load('graph');
async function exercise(dir, mode) {
  const file = n => path.join(dir,n);
  const fingerprint = async () => readFileSync(file('candidate'),'utf8');
  const runId = existsSync(file('id')) ? readFileSync(file('id'),'utf8') : undefined;
  const store = new RecoveryStore(file('store'),'session',fingerprint,{leaseDurationMs:300});
  // Crash immediately AFTER the graph's own durable step-boundary commit.
  if (mode === 'safe') {
    const open = store.open.bind(store); store.open = async request => {
      const run = await open(request); const commit = run.commit.bind(run);
      run.commit = async s => { await commit(s); if (s.state.passes === 1 && s.pending.includes('worker')) process.kill(process.pid,'SIGKILL'); };
      return run;
    };
  }
  return runGraph('fixture', async (role, prompt, session) => {
    appendFileSync(file('calls'),`${role} ${session ?? '-'}\n`);
    if(role === 'planner') return { output:'plan',evidence:[] };
    if(role === 'worker') {
      writeFileSync(file('candidate'),`${await fingerprint()}+`);
      if(mode === 'uncertain') process.kill(process.pid,'SIGKILL');
    }
    return {output:JSON.stringify({summary:'result',questions:[],findings:[await fingerprint()],correctness:'fail',minimality:'pass'}),evidence:['check']};
  }, undefined, {store,runId,binding:'session',baseline:{},fingerprint,onStart:id=>writeFileSync(file('id'),id)});
}
if (process.argv[2] === '--crash') await exercise(process.argv[3],process.argv[4]);
else for (const mode of ['safe','uncertain','drift']) test(`SIGKILL recovery: ${mode}`, async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'sdd-crash-')); t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(path.join(dir,'candidate'),'base');
  const r=spawnSync(process.execPath,[fileURLToPath(import.meta.url),'--crash',dir,mode==='drift'?'safe':mode],{timeout:15000});
  assert.equal(r.signal,'SIGKILL',r.stderr.toString());
  await new Promise(resolve=>setTimeout(resolve,400)); // expired graph-engine lease, no force-unlock
  const calls=()=>readFileSync(path.join(dir,'calls'),'utf8').trim().split('\n');
  const prior=calls();
  if(mode==='safe') {
    const result=await exercise(dir,'resume'); assert.equal(result.passes,3); assert.equal(result.disposition,'unverified');
    assert.deepEqual(calls().map(x=>x.split(' ')[0]),['planner','worker','verifier','worker','verifier','worker','verifier']);
    assert.equal(new Set(calls().filter(x=>x.startsWith('worker'))).size,1);
  } else {
    if(mode==='drift') writeFileSync(path.join(dir,'candidate'),'user edit');
    await assert.rejects(exercise(dir,'resume'),mode==='drift'?/Candidate changed/:/uncertain effects/);assert.deepEqual(calls(),prior);
  }
});
