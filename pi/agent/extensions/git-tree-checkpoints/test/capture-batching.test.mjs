import assert from "node:assert/strict";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { captureBatches, captureCheckpoint, findGitRepository } from "../git-checkpoints.js";
import { createRepository, git, runCommand, status, write } from "./fixtures.mjs";

const cost = p => Buffer.byteLength(p, "utf8") + 9;

test("capture batches bound UTF-8 argv storage and count while preserving every path", () => {
 assert.deepEqual([...captureBatches([])], []);
 assert.deepEqual([...captureBatches(Array(2049).fill("a"))].map(b => b.length), [2048, 1]);
 const exact = "x".repeat(48 * 1024 - 9);
 const oversized = "界".repeat(20_000);
 const paths = ["short", "é界".repeat(200), exact, oversized, "last", ...Array.from({ length: 5000 }, (_, i) => `nested/${i}`)];
 const groups = [...captureBatches(paths)];
 assert.deepEqual(groups.flat(), paths);
 for (const group of groups) {
  assert.ok(group.length <= 2048);
  assert.ok(group.reduce((n, p) => n + cost(p), 0) <= 48 * 1024 || (group.length === 1 && cost(group[0]) > 48 * 1024));
 }
 assert.deepEqual([...captureBatches([exact, "x"])].map(b => b.length), [1, 1]);
});

test("large captures batch all operations, recheck attributes, and do not publish failures", async t => {
 const root = await createRepository(t);
 const dir = path.join(root, "many");
 await mkdir(dir);
 const files = Array.from({ length: 2100 }, (_, i) => `many/f${String(i).padStart(4, "0")}.txt`);
 await Promise.all(files.map(p => writeFile(path.join(root, p), "text\n")));
 await write(root, ".gitattributes", "many/*.txt text\n");
 await git(root, ["add", "-A"]);
 await git(root, ["commit", "-qm", "many files"]);
 const repository = await findGitRepository(root);
 const before = { status: await status(root), head: (await git(root, ["rev-parse", "HEAD"])).stdout, index: (await git(root, ["write-tree"])).stdout };
 const options = { sessionId: "batch", reason: "test" };
 let commands = [];
 const runner = async (command, args, opts) => { commands.push(args); return runCommand(command, args, opts); };
 const first = await captureCheckpoint(repository, options, { runner });
 const attrs = commands.filter(a => a[0] === "check-attr");
 const adds = commands.filter(a => a[0] === "add");
 assert.equal(attrs.length, 2);
 assert.equal(adds.length, 2);
 assert.deepEqual(attrs.flatMap(a => a.slice(4)), first.textPaths);
 assert.deepEqual(adds.flatMap(a => a.slice(4)), first.textPaths);
 assert.ok(files.every(p => first.textPaths.includes(p)));
 await write(root, ".gitattributes", "many/*.txt -text\n");
 commands = [];
 const second = await captureCheckpoint(repository, options, { runner });
 assert.ok(files.every(p => !second.textPaths.includes(p)));
 const removes = commands.filter(a => a[0] === "update-index" && a[1] === "--force-remove");
 assert.equal(removes.length, 2);
 assert.deepEqual(removes.flatMap(a => a.slice(3)), files);
 assert.equal((await git(root, ["ls-tree", "-r", "--name-only", second.worktreeTree])).stdout.includes("many/"), false);
 assert.equal((await git(root, ["write-tree"])).stdout, before.index);
 assert.equal((await git(root, ["rev-parse", "HEAD"])).stdout, before.head);
 assert.notEqual(await status(root), before.status); // Only the deliberate attribute edit.
 await write(root, ".gitattributes", "many/*.txt text\n");
 assert.equal(await status(root), before.status);

 for (const phase of ["check-attr", "add"]) {
  for (const mode of ["failure", "cancel"]) {
   const controller = new AbortController();
   let seen = 0;
   const failing = async (command, args, opts) => {
    if (args[0] === phase && ++seen === 2) {
     if (mode === "cancel") controller.abort();
     return { code: 1, stdout: "", stderr: "injected failure", killed: mode === "cancel" };
    }
    return runCommand(command, args, opts);
   };
   const sessionId = `${phase}-${mode}`;
   await assert.rejects(captureCheckpoint(repository, { ...options, sessionId }, { runner: failing, signal: controller.signal, tempDir: root }), e => e.code === (mode === "cancel" ? "ABORTED" : "GIT_COMMAND_FAILED"));
   assert.equal(seen, 2);
   assert.notEqual((await git(root, ["rev-parse", "--verify", `refs/pi/checkpoints/${sessionId}`], { allowFailure: true })).code, 0);
   assert.ok(!(await readdir(root)).some(p => p.startsWith("pi-git-checkpoint-index-")));
  }
 }
 assert.equal((await git(root, ["rev-parse", "refs/pi/checkpoints/batch"])).stdout.trim(), second.anchorCommit);
 assert.equal((await git(root, ["write-tree"])).stdout, before.index);
 assert.equal(await status(root), before.status);
});
