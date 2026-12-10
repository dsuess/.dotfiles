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
  try { await assert.rejects(lockWorktree(locks, `${root}/./repo`), /Another spec workflow/); }
  finally { await fd.close(); }
  await (await lockWorktree(locks, path.join(root,'repo'))).close();
});

test('a busy linked worktree skips approval; another linked worktree can reach approval', async t => {
  const { execFileSync } = await import('node:child_process');
  const { writeFile } = await import('node:fs/promises');
  const { createPiJiti, piPackageRoot } = await import('../test-helpers.mjs');
  const jiti = await createPiJiti(import.meta.url, {'typebox/value': path.join(piPackageRoot,'node_modules/typebox/build/value/index.mjs')});
  const { default: register } = await jiti.import(new URL('../agent/extensions/pi-spec-driven-development/index.ts', import.meta.url).pathname);
  const root = await mkdtemp(path.join(os.tmpdir(), 'pi-spec-trees-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = path.join(root, 'main'), first = path.join(root, 'first'), second = path.join(root, 'second');
  await mkdir(repo);
  const git = (...args) => execFileSync('git', ['-C', repo, '-c','user.name=Test','-c','user.email=test@invalid','-c','commit.gpgSign=false', ...args]);
  git('init','-q'); git('commit','--allow-empty','-qm','baseline');
  for (const dir of [first, second]) git('worktree','add','--detach','--quiet',dir,'HEAD');
  const session = path.join(root,'session.jsonl'); await writeFile(session,'');
  await writeFile(path.join(root,'settings.json'),JSON.stringify({workflowModels:{planner:'test/p',worker:'test/w',verifier:'test/v'}}));
  const previous = {...process.env};
  Object.assign(process.env, { HOME:root, PI_CODING_AGENT_DIR:root, PI_SRT_ROUTING:'1', PI_SRT_ROUTING_LEASE:'fixture'});
  delete process.env.PI_SUBAGENT_CHILD;
  t.after(() => { for (const key of ['HOME','PI_CODING_AGENT_DIR','PI_SRT_ROUTING','PI_SRT_ROUTING_LEASE','PI_SUBAGENT_CHILD','PI_SRT_ROUTING_WORKSPACE_ROOT']) {
    if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
  } });
  assert.equal(os.homedir(),root);
  const drive = async (cwd, confirm) => {
    process.env.PI_SRT_ROUTING_WORKSPACE_ROOT = cwd;
    let handler; register({on(){},events:{emit(){}},registerEntryRenderer(){},registerCommand(_name, definition){handler = definition.handler;}});
    await handler('spec',{cwd,hasUI:true,isIdle:()=>true,modelRegistry:{find:()=>true},sessionManager:{getSessionFile:()=>session,getBranch:()=>[],getSessionId:()=> 'fixture'},ui:{confirm,setStatus(){}}});
  };
  const fd = await lockWorktree(path.join(root,'.pi/private-spec-runs/locks'),first);
  try {
    await assert.rejects(drive(first,()=>assert.fail('busy checkout requested approval')), /separate (?:Git )?worktree/i);
    let prompts=0; await drive(second,()=>{prompts++; return false;}); assert.equal(prompts,1);
  } finally { await fd.close(); }
  let prompts=0; await drive(first,()=>{prompts++; return false;}); assert.equal(prompts,1);
});

test('an unrouted parent registers the command and reaches approval; a child does not register it', async t => {
  const { execFileSync } = await import('node:child_process');
  const { writeFile } = await import('node:fs/promises');
  const { createPiJiti, piPackageRoot } = await import('../test-helpers.mjs');
  const jiti = await createPiJiti(import.meta.url, {'typebox/value': path.join(piPackageRoot,'node_modules/typebox/build/value/index.mjs')});
  const { default: register } = await jiti.import(new URL('../agent/extensions/pi-spec-driven-development/index.ts', import.meta.url).pathname);
  const root = await mkdtemp(path.join(os.tmpdir(), 'pi-spec-unrouted-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo'); await mkdir(repo);
  const git = (...args) => execFileSync('git', ['-C', repo, '-c','user.name=Test','-c','user.email=test@invalid','-c','commit.gpgSign=false', ...args]);
  git('init','-q'); git('commit','--allow-empty','-qm','baseline');
  const session = path.join(root,'session.jsonl'); await writeFile(session,'');
  await writeFile(path.join(root,'settings.json'),JSON.stringify({workflowModels:{planner:'test/p',worker:'test/w',verifier:'test/v'}}));
  const keys = ['HOME','PI_CODING_AGENT_DIR','PI_SRT_ROUTING','PI_SRT_ROUTING_LEASE','PI_SRT_ROUTING_WORKSPACE_ROOT','PI_SUBAGENT_CHILD'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  t.after(() => { for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; } });
  for (const key of keys) delete process.env[key];
  Object.assign(process.env, { HOME:root, PI_CODING_AGENT_DIR:root });
  const history = [], widgets = [];
  const hooks = {};
  const registered = () => {
    const commands = [];
    register({on(name, hook){hooks[name] = hook;},events:{emit(){}},registerEntryRenderer(){},appendEntry(type, data){history.push({type, data});},registerCommand(name, definition){commands.push([name, definition.handler]);}});
    return commands;
  };
  const [[name, handler]] = registered();
  assert.equal(name, 'drive-with-spec');
  let prompts=0;
  const ctx = {cwd:repo,hasUI:true,isIdle:()=>true,hasPendingMessages:()=>false,modelRegistry:{find:()=>true},sessionManager:{getSessionFile:()=>session,getBranch:()=>[],getSessionId:()=> 'fixture'},
    getSystemPrompt:()=>{throw new Error('fixture role failure');},
    ui:{confirm:(_title, spec)=>{assert.equal(spec, '## Goal\nShow active tasks.'); prompts++; return false;},setStatus(){},setWidget(_key, lines){widgets.push(lines);}}};
  hooks.agent_start();
  hooks.message_end({message:{role:'assistant',stopReason:'stop',content:[{type:'text',text:'Here is the updated draft.'},{type:'text',text:'```pi-outcome-spec\n## Goal\nShow active tasks.\n```'}]}});
  await hooks.agent_settled({aborted:false}, ctx);
  assert.equal(prompts,1);
  assert.deepEqual(history, []);
  assert.deepEqual(widgets, []);
  ctx.ui.confirm = () => true;
  await assert.rejects(handler('spec', ctx), /fixture role failure/);
  assert.deepEqual(history.filter(e => e.type === 'spec-driven-development:progress').map(e => e.data.label),
    ['Preparing checkout baseline', 'Planner — planning', 'Failed — see error']);
  assert.match(widgets[0][0], /Preparing checkout baseline/);
  assert.equal(widgets.at(-1), undefined);
  process.env.PI_SUBAGENT_CHILD = '1';
  assert.deepEqual(registered(), []);
});
