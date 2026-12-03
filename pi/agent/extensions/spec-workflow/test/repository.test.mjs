import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
const helper = new URL('../repository-cli.mjs', import.meta.url).pathname;
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const operation = (cwd, action, request) => JSON.parse(execFileSync(process.execPath, [helper, action, ...(request ? [Buffer.from(JSON.stringify(request)).toString('base64')] : [])], { cwd, encoding: 'utf8' }).split('PI_WORKFLOW_RESULT:')[1]);
async function fixture(t) {
 const cwd = await mkdtemp(path.join(os.tmpdir(), 'workflow-git-'));
 t.after(() => rm(cwd, { recursive: true, force: true }));
 git(cwd, 'init', '-q'); git(cwd, 'config', 'user.email', 'test@example.com'); git(cwd, 'config', 'user.name', 'Test'); git(cwd, 'config', 'commit.gpgsign', 'false');
 await writeFile(path.join(cwd, 'a'), 'base\n'); await writeFile(path.join(cwd, 'user'), 'original\n');
 git(cwd, 'add', '.'); git(cwd, 'commit', '-qm', 'base');
 return cwd;
}
test('commit includes new files but excludes unrelated staged and unstaged user changes', async t => {
 const cwd = await fixture(t);
 await writeFile(path.join(cwd, 'user'), 'staged\n'); git(cwd, 'add', 'user');
 await writeFile(path.join(cwd, 'user'), 'unstaged\n');
 const baseline = operation(cwd, 'snapshot');
 await writeFile(path.join(cwd, 'a'), 'changed\n'); await writeFile(path.join(cwd, 'new'), 'new\n');
 const candidate = operation(cwd, 'snapshot');
 const result = operation(cwd, 'commit', { id: 'test-run', title: 'Implement', baseline, candidate });
 assert.ok(result.commit);
 assert.equal(git(cwd, 'show', 'HEAD:user'), 'original');
 assert.equal(git(cwd, 'show', ':user'), 'staged');
 assert.equal(await readFile(path.join(cwd, 'user'), 'utf8'), 'unstaged\n');
 assert.equal(git(cwd, 'show', 'HEAD:new'), 'new');
 assert.deepEqual(git(cwd, 'diff', '--cached', '--name-only').split('\n'), ['user']);
 assert.equal(operation(cwd, 'reconcile-commit', { id: 'test-run', baseline, candidate }).matched, true);
});
test('refuses candidate drift and pre-existing dirty-file attribution', async t => {
 const cwd = await fixture(t);
 await writeFile(path.join(cwd, 'a'), 'user edit\n'); const baseline = operation(cwd, 'snapshot');
 await writeFile(path.join(cwd, 'a'), 'agent edit\n'); const candidate = operation(cwd, 'snapshot');
 assert.throws(() => operation(cwd, 'commit', { id: 'x', title: 'x', baseline, candidate }), /pre-existing/);
 await writeFile(path.join(cwd, 'a'), 'drift\n');
 assert.throws(() => operation(cwd, 'commit', { id: 'x', title: 'x', baseline, candidate }), /changed after/);
});
