import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createPiJiti } from '../../../test-helpers.mjs';

const jiti = await createPiJiti(import.meta.url);
const { default: register } = await jiti.import(new URL('./index.ts', import.meta.url).pathname);
const { loadSkillsFromDir, formatSkillsForPrompt } = await jiti.import('@earendil-works/pi-coding-agent');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
function repo() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'spec-viewer-'));
  git(dir, 'init', '-q'); writeFileSync(path.join(dir, 'tracked'), 'a\n'); git(dir, 'add', 'tracked');
  git(dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
  return dir;
}
const exec = async (command, args, { cwd }) => {
  const r = spawnSync(command, args, { cwd, encoding: 'utf8' });
  return { stdout: r.stdout ?? '', stderr: r.stderr ?? '', code: r.status ?? 1, killed: false };
};

function setup(cwd = repo()) {
  const commands = {}, tools = {}, handlers = {}, events = {}, sent = [];
  let active = ['read', 'bash'];
  register({
    registerTool(t) { tools[t.name] = t; },
    registerCommand(n, c) { commands[n] = c.handler; },
    on(n, h) { handlers[n] = h; },
    events: { on(n, h) { events[n] = h; } },
    getActiveTools() { return active; }, setActiveTools(v) { active = v; },
    sendUserMessage(m) { sent.push(m); },
    exec,
  });
  const notes = [];
  const ctx = { cwd, mode: 'rpc', hasUI: true, isIdle: () => true, ui: { confirm: async () => true, notify(m) { notes.push(m); } } };
  const call = (spec, signal) => tools.review_spec.execute('id', { spec }, signal, undefined, ctx);
  return { commands, tools, handlers, events, sent, notes, ctx, call, active: () => active };
}

test('/spec enables the tool and starts the skill with optional request', async () => {
  const f = setup();
  assert.equal(f.tools.review_spec.defaultActive, false);
  assert.deepEqual(f.active(), ['read', 'bash']);
  await f.commands.spec('add a feature', f.ctx);
  assert.deepEqual(f.active(), ['read', 'bash', 'review_spec']);
  assert.match(f.sent[0], /spec-driven-development\/SKILL\.md/);
  assert.match(f.sent[0], /add a feature/);
  assert.equal(f.commands['drive-with-spec'], undefined);
});

test('/spec outside a git working tree refuses before starting the skill', async () => {
  const f = setup(mkdtempSync(path.join(os.tmpdir(), 'spec-nogit-')));
  await f.commands.spec('add a feature', f.ctx);
  assert.deepEqual(f.sent, []);
  assert.ok(!f.active().includes('review_spec'));
  assert.match(f.notes[0], /requires a git working tree/);
});

test('acceptance hands off a baseline tree of the whole working tree without touching the index or refs', async () => {
  const f = setup(); const dir = f.ctx.cwd;
  writeFileSync(path.join(dir, 'tracked'), 'dirty\n'); writeFileSync(path.join(dir, 'untracked'), 'new\n');
  const before = [git(dir, 'status', '--porcelain'), git(dir, 'for-each-ref'), readFileSync(path.join(dir, '.git/index'))];
  await f.commands.spec('', f.ctx);
  const text = (await f.call('## Goal\nX')).content[0].text;
  const baseline = /args\.baseline "([0-9a-f]{40,64})"/.exec(text)?.[1];
  assert.ok(baseline, text);
  assert.equal(git(dir, 'show', `${baseline}:tracked`), 'dirty');
  assert.equal(git(dir, 'show', `${baseline}:untracked`), 'new');
  assert.deepEqual([git(dir, 'status', '--porcelain'), git(dir, 'for-each-ref'), readFileSync(path.join(dir, '.git/index'))], before);
  assert.match(text, /diffstat and scope trace/);
  // A needs-decision re-review keeps the original baseline, so earlier candidate changes stay in the diff.
  f.events['subagents:workflow_started']({ id: 'r', name: 'approved-outcome', args: { outcome: '## Goal\nX' } });
  f.events['subagents:workflow_settled']({ id: 'r', status: 'completed', result: { disposition: 'needs-decision' } });
  writeFileSync(path.join(dir, 'candidate'), 'change\n');
  assert.ok((await f.call('## Goal\nY')).content[0].text.includes(`args.baseline "${baseline}"`));
  await f.commands.spec('', f.ctx);
  assert.ok(!(await f.call('## Goal\nZ')).content[0].text.includes(baseline));
});

test('acceptance returns the exact spec and deactivates; needs-decision reactivates only the matching run', async () => {
  const f = setup(); await f.commands.spec('', f.ctx);
  const original = '## Goal\nHello\n\n## Verification\nCheck.';
  const result = await f.call(original);
  assert.match(result.content[0].text, /user accepted/);
  assert.ok(result.content[0].text.includes(JSON.stringify(original)));
  assert.match(result.content[0].text, /approved-outcome\.js/);
  assert.deepEqual(f.active(), ['read', 'bash']);
  f.events['subagents:workflow_started']({ id: 'other', name: 'approved-outcome', args: { outcome: 'other' } });
  f.events['subagents:workflow_settled']({ id: 'other', status: 'completed', result: { disposition: 'needs-decision' } });
  assert.deepEqual(f.active(), ['read', 'bash']);
  f.events['subagents:workflow_started']({ id: 'our-run', name: 'approved-outcome', args: { outcome: original } });
  f.events['subagents:workflow_settled']({ id: 'our-run', status: 'completed', result: { disposition: 'needs-decision' } });
  assert.ok(f.active().includes('review_spec'));
  const next = await f.call('revised'); assert.match(next.content[0].text, /user accepted/);
  f.events['subagents:workflow_started']({ id: 'done', name: 'approved-outcome', args: { outcome: 'revised' } });
  f.events['subagents:workflow_settled']({ id: 'done', status: 'completed', result: { disposition: 'verified' } });
  assert.ok(!f.active().includes('review_spec'));
});

test('reject, aborted, unavailable UI and inactive calls never authorize a workflow', async () => {
  const f = setup(); assert.match((await f.call('spec')).content[0].text, /not active/);
  await f.commands.spec('', f.ctx); f.ctx.ui.confirm = async () => false;
  assert.match((await f.call('spec')).content[0].text, /rejected or cancelled/);
  assert.ok(!f.active().includes('review_spec'));
  await f.commands.spec('', f.ctx); f.ctx.hasUI = false;
  assert.match((await f.call('spec')).content[0].text, /requires an interactive session/);
  assert.ok(!f.active().includes('review_spec'));
  f.ctx.hasUI = true; await f.commands.spec('', f.ctx); const controller = new AbortController(); controller.abort();
  assert.match((await f.call('spec', controller.signal)).content[0].text, /cancelled/);
  assert.ok(!f.active().includes('review_spec'));
});

test('aborting the conversation deactivates the tool and concurrent review is refused', async () => {
  const f = setup(); await f.commands.spec('', f.ctx);
  let finish; f.ctx.ui.confirm = () => new Promise(resolve => { finish = resolve; });
  const pending = f.call('first');
  assert.match((await f.call('second')).content[0].text, /already in progress/);
  finish(false); await pending;
  await f.commands.spec('', f.ctx); f.handlers.agent_settled({ aborted: true });
  assert.ok(!f.active().includes('review_spec'));
  await f.commands.spec('', f.ctx);
  const delayed = f.call('third'); f.handlers.agent_settled({ aborted: true }); finish(true);
  assert.match((await delayed).content[0].text, /cancelled/);
});

test('viewer edits are returned exactly as the approved outcome', async () => {
  const f = setup(); await f.commands.spec('', f.ctx); f.ctx.mode = 'tui';
  let visits = 0;
  f.ctx.ui.custom = async () => ++visits === 1 ? { action: 'edit', text: 'original' } : { action: 'accept', text: ' edited by user\n' };
  f.ctx.ui.editor = async () => ' edited by user\n';
  const result = await f.call('original');
  assert.ok(result.content[0].text.includes(JSON.stringify(' edited by user\n')));
  f.events['subagents:workflow_started']({ id: 'edit', name: 'approved-outcome', args: { outcome: ' edited by user\n' } });
  f.events['subagents:workflow_settled']({ id: 'edit', status: 'completed', result: { disposition: 'needs-decision' } });
  assert.ok(f.active().includes('review_spec'));
});

test('invalid diagram returns errors to the model without opening a viewer', async () => {
  const f = setup(); await f.commands.spec('', f.ctx); f.ctx.mode = 'tui';
  f.ctx.ui.custom = () => assert.fail('viewer opened');
  const result = await f.call('```mermaid\npie\n  "a": 1\n```');
  assert.match(result.content[0].text, /fix the diagrams/i);
  assert.ok(f.active().includes('review_spec'));
});

test('skill is excluded from automatic invocation and runtime requires /spec', async () => {
  const dir = fileURLToPath(new URL('../../../../agents/skills/spec-driven-development/', import.meta.url));
  const { skills, diagnostics } = loadSkillsFromDir({ dir, source: 'test' });
  assert.deepEqual(diagnostics, []); assert.equal(skills.length, 1);
  assert.equal(skills[0].disableModelInvocation, true);
  assert.doesNotMatch(formatSkillsForPrompt(skills), /spec-driven-development/);
  const instructions = await readFile(new URL('../../AGENTS.md', import.meta.url), 'utf8');
  assert.match(instructions, /\/spec/);
  assert.doesNotMatch(instructions, /Load the skill proactively|wait for `\/drive-with-spec`/);
});
