import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadRoleGuidance } from '../guidance.js';
import { hash } from '../scheduler.js';

test('each role receives canonical substantive guidance, not coordinator approval instructions', async () => {
 for (const [role, name] of [['planner', 'spec-plan'], ['worker', 'tdd'], ['verifier', 'spec-verify']]) {
  const guidance = await loadRoleGuidance(role);
  assert.equal(guidance.name, name);
  assert.equal(guidance.revision, hash(guidance.content));
  assert.match(guidance.content, /coordinator/);
  assert.doesNotMatch(guidance.content, /Get user approval on the plan|Confirm with user|look harder first|You should know better/);
  assert.ok(path.isAbsolute(guidance.directory));
 }
});
test('missing/misidentified guidance fails closed and revisions reflect exact bytes', async t => {
 const root = await mkdtemp(path.join(os.tmpdir(), 'workflow-guidance-'));
 t.after(() => rm(root, { recursive: true, force: true }));
 await assert.rejects(() => loadRoleGuidance('worker', root), /ENOENT/);
 await mkdir(path.join(root, 'tdd'));
 const file = path.join(root, 'tdd/SKILL.md');
 await writeFile(file, '---\nname: wrong\ndescription: fixture\n---\nText');
 await assert.rejects(() => loadRoleGuidance('worker', root), /identity/);
 await writeFile(file, '---\nname: tdd\ndescription: fixture\n---\nFirst');
 const first = await loadRoleGuidance('worker', root);
 await writeFile(file, (await readFile(file, 'utf8')) + '\nSecond');
 const second = await loadRoleGuidance('worker', root);
 assert.notEqual(first.revision, second.revision);
 await assert.rejects(() => loadRoleGuidance('unknown', root), /Unknown/);
});
