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
const modelRegistry = { getAvailable: () => [
  { provider: 'litellm', id: 'claude-sonnet-5-5', contextWindow: 200000 },
  { provider: 'litellm', id: 'gpt-6.1-terra', contextWindow: 400000 },
] };
const plan = (over = {}) => ({
  implementer: { model: 'litellm/claude-sonnet-5-5', family: 'anthropic' },
  reviewer: { model: 'litellm/gpt-6.1-terra', family: 'openai' },
  rounds: { ceiling: 6 }, rationale: 'ordinary change', ...over,
});
const handoff = text => JSON.parse(/and args (\{.*\})\. Pass these args exactly/.exec(text)?.[1] ?? 'null');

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
  const ctx = { cwd, mode: 'rpc', hasUI: true, isIdle: () => true, modelRegistry, ui: { confirm: async () => true, notify(m) { notes.push(m); } } };
  const call = (spec, signal, p = plan()) => tools.review_spec.execute('id', { spec, plan: p }, signal, undefined, ctx);
  return { commands, tools, handlers, events, sent, notes, ctx, call, active: () => active };
}

test('/spec enables the tool and starts the skill with the request and the model catalog', async () => {
  const f = setup();
  assert.equal(f.tools.review_spec.defaultActive, false);
  assert.deepEqual(f.active(), ['read', 'bash']);
  await f.commands.spec('add a feature', f.ctx);
  assert.deepEqual(f.active(), ['read', 'bash', 'review_spec']);
  assert.match(f.sent[0], /spec-driven-development\/SKILL\.md/);
  assert.match(f.sent[0], /add a feature/);
  assert.match(f.sent[0], /- litellm\/gpt-6\.1-terra \(400k context\)/);
});

test('/spec outside a git working tree refuses before starting the skill', async () => {
  const f = setup(mkdtempSync(path.join(os.tmpdir(), 'spec-nogit-')));
  await f.commands.spec('add a feature', f.ctx);
  assert.deepEqual(f.sent, []);
  assert.ok(!f.active().includes('review_spec'));
  assert.match(f.notes[0], /requires a git working tree/);
});

test('an invalid run plan is returned to the model without opening the review', async () => {
  const f = setup(); await f.commands.spec('', f.ctx);
  f.ctx.ui.confirm = async () => assert.fail('review opened');
  const text = (await f.call('## Outcome\nX', undefined, plan({ reviewer: { model: 'litellm/gpt-6.1-terra', family: 'anthropic' } }))).content[0].text;
  assert.match(text, /fix the run plan/);
  assert.match(text, /different model family/);
  assert.match(text, /Available models:\n- litellm\/claude-sonnet-5-5/);
  assert.ok(f.active().includes('review_spec'));
});

test('acceptance hands off spec, plan and a baseline tree of the whole working tree without touching the index or refs', async () => {
  const f = setup(); const dir = f.ctx.cwd;
  writeFileSync(path.join(dir, 'tracked'), 'dirty\n'); writeFileSync(path.join(dir, 'untracked'), 'new\n');
  const before = [git(dir, 'status', '--porcelain'), git(dir, 'for-each-ref'), readFileSync(path.join(dir, '.git/index'))];
  await f.commands.spec('', f.ctx);
  let shown;
  f.ctx.ui.confirm = async (_title, body) => { shown = body; return true; };
  const text = (await f.call('## Outcome\nX')).content[0].text;
  assert.match(shown, /\*\*Reviewer:\*\* litellm\/gpt-6\.1-terra \(openai\)/);
  const args = handoff(text);
  assert.equal(args.outcome, '## Outcome\nX');
  assert.deepEqual(args.plan, plan());
  assert.equal(git(dir, 'show', `${args.baseline}:tracked`), 'dirty');
  assert.equal(git(dir, 'show', `${args.baseline}:untracked`), 'new');
  assert.match(text, /approved-outcome\.js/);
  assert.deepEqual([git(dir, 'status', '--porcelain'), git(dir, 'for-each-ref'), readFileSync(path.join(dir, '.git/index'))], before);
  // A needs-decision re-review keeps the original baseline, so earlier candidate changes stay in the diff.
  f.events['subagents:workflow_started']({ id: 'r', name: 'approved-outcome', args: { outcome: '## Outcome\nX' } });
  f.events['subagents:workflow_settled']({ id: 'r', status: 'completed', result: { disposition: 'needs-decision' } });
  writeFileSync(path.join(dir, 'candidate'), 'change\n');
  assert.equal(handoff((await f.call('## Outcome\nY')).content[0].text).baseline, args.baseline);
  await f.commands.spec('', f.ctx);
  assert.notEqual(handoff((await f.call('## Outcome\nZ')).content[0].text).baseline, args.baseline);
});

test('acceptance deactivates; needs-decision reactivates only the matching run', async () => {
  const f = setup(); await f.commands.spec('', f.ctx);
  const original = '## Outcome\nHello';
  assert.match((await f.call(original)).content[0].text, /user accepted/);
  assert.deepEqual(f.active(), ['read', 'bash']);
  f.events['subagents:workflow_started']({ id: 'other', name: 'approved-outcome', args: { outcome: 'other' } });
  f.events['subagents:workflow_settled']({ id: 'other', status: 'completed', result: { disposition: 'needs-decision' } });
  assert.deepEqual(f.active(), ['read', 'bash']);
  f.events['subagents:workflow_started']({ id: 'ours', name: 'approved-outcome', args: { outcome: original } });
  f.events['subagents:workflow_settled']({ id: 'ours', status: 'completed', result: { disposition: 'needs-decision' } });
  assert.ok(f.active().includes('review_spec'));
  assert.match((await f.call('revised')).content[0].text, /user accepted/);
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

const { compose } = await jiti.import(new URL('./plan.ts', import.meta.url).pathname);

test('viewer edits to spec and plan are returned exactly; an invalid edited plan is not accepted', async () => {
  const f = setup(); f.ctx.mode = 'tui';
  // The fullscreen view asks for an inline edit, then accepts whatever the editor returned.
  const run = async edit => {
    await f.commands.spec('', f.ctx);
    let edited;
    f.ctx.ui.custom = async () => edited === undefined ? { action: 'edit', text: compose('## Outcome\nOriginal', plan()) } : { action: 'accept', text: edited };
    f.ctx.ui.editor = async (_title, text) => (edited = edit(text));
    return (await f.call('## Outcome\nOriginal')).content[0].text;
  };
  const args = handoff(await run(t => t.replace('Original', 'Edited by user').replace('"ceiling": 6', '"ceiling": 3')));
  assert.equal(args.outcome, '## Outcome\nEdited by user');
  assert.deepEqual(args.plan, plan({ rounds: { ceiling: 3 } }));
  const text = await run(t => t.replace('"family": "openai"', '"family": "anthropic"'));
  assert.match(text, /invalid; nothing was accepted/);
  assert.match(text, /different model family/);
  assert.ok(!f.active().includes('review_spec'));
});

test('skill is excluded from automatic invocation and runtime requires /spec', async () => {
  const dir = fileURLToPath(new URL('../../../../agents/skills/spec-driven-development/', import.meta.url));
  const { skills, diagnostics } = loadSkillsFromDir({ dir, source: 'test' });
  assert.deepEqual(diagnostics, []); assert.equal(skills.length, 1);
  assert.equal(skills[0].disableModelInvocation, true);
  assert.doesNotMatch(formatSkillsForPrompt(skills), /spec-driven-development/);
  assert.match(skills[0].content ?? await readFile(path.join(dir, 'SKILL.md'), 'utf8'), /## Model preferences/);
  const instructions = await readFile(new URL('../../AGENTS.md', import.meta.url), 'utf8');
  assert.match(instructions, /\/spec/);
  assert.doesNotMatch(instructions, /Load the skill proactively|wait for `\/drive-with-spec`/);
});
