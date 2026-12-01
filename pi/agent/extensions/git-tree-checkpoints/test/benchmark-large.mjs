// Explicit, disposable benchmark; never points at the caller's worktree.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { captureCheckpoint, findGitRepository } from "../git-checkpoints.js";
import { git, runCommand } from "./fixtures.mjs";

const count = 27_219;
const root = await mkdtemp(path.join(os.tmpdir(), "pi-checkpoint-benchmark-"));
const paths = Array.from({ length: count }, (_, i) => `packages/group-${String(Math.floor(i / 300)).padStart(3, "0")}/src/component-${String(i).padStart(5, "0")}.txt`);
// Load the same engine with only the three capture loops switched back to the
// original fixed 256-path batching. No production setting or repository edits.
const source = await readFile(new URL("../git-checkpoints.js", import.meta.url), "utf8");
assert.equal((source.match(/of captureBatches\(paths\)/g) ?? []).length, 3);
const oldSource = source.replaceAll("of captureBatches(paths)", "of batches(paths)");
const oldCapture = (await import(`data:text/javascript;base64,${Buffer.from(oldSource).toString("base64")}`)).captureCheckpoint;

function measuringRunner(stats) {
 return async (command, args, options) => {
  const start = performance.now();
  const result = await runCommand(command, args, options);
  const elapsed = performance.now() - start;
  const kind = args[0] === "check-attr" ? "attributes" : args[0] === "add" ? "staging" : args[0] === "update-index" && args[1] === "--force-remove" ? "removal" : "other";
  stats[kind].count++; stats[kind].ms += elapsed;
  return result;
 };
}

try {
 await git(root, ["init", "--initial-branch=main"]);
 await git(root, ["config", "user.name", "Fixture"]);
 await git(root, ["config", "user.email", "fixture@example.invalid"]);
 await git(root, ["config", "commit.gpgsign", "false"]);
 for (let group = 0; group < Math.ceil(count / 300); group++) {
  const dir = path.join(root, `packages/group-${String(group).padStart(3, "0")}/src`);
  await mkdir(dir, { recursive: true });
  await Promise.all(paths.slice(group * 300, (group + 1) * 300).map(p => writeFile(path.join(root, p), "representative small text file\n")));
 }
 await writeFile(path.join(root, ".gitattributes"), "*.txt text=auto\n");
 await writeFile(path.join(root, "packages/group-000/.gitattributes"), "*.txt text=auto\n");
 await git(root, ["add", "-A"]);
 await git(root, ["commit", "-qm", "fixture"]);
 const repository = await findGitRepository(root);
 const beforeHead = (await git(root, ["rev-parse", "HEAD"])).stdout;
 const beforeIndex = (await git(root, ["write-tree"])).stdout;
 const fixturePaths = [...paths, ".gitattributes", "packages/group-000/.gitattributes"].sort();
 for (const scenario of ["cold", "repeat", "edit", "mixed"]) {
  if (scenario === "edit") await writeFile(path.join(root, paths[123]), "small worktree edit\n");
  if (scenario === "mixed") {
   await Promise.all(paths.slice(0, 300).map(p => writeFile(path.join(root, p), Buffer.from([0, 255, 1]))));
   await writeFile(path.join(root, "packages/group-000/.gitattributes"), "*.txt -text\n");
  }
  const beforeStatus = (await git(root, ["status", "--porcelain=v1", "--untracked-files=all"])).stdout;
  let first;
  for (const policy of ["old", "new"]) {
   const stats = Object.fromEntries(["attributes", "staging", "removal", "other"].map(k => [k, { count: 0, ms: 0 }]));
   const start = performance.now();
   const capture = policy === "old" ? oldCapture : captureCheckpoint;
   const cp = await capture(repository, { sessionId: `benchmark-${policy}`, reason: scenario }, { runner: measuringRunner(stats) });
   const totalMs = performance.now() - start;
   const excluded = new Set(scenario === "mixed" ? paths.slice(0, 300) : []);
   const expected = fixturePaths.filter(p => !excluded.has(p));
   assert.deepEqual([...cp.textPaths].sort(), expected);
   assert.deepEqual([...cp.trackedTextPaths].sort(), expected);
   const actualTree = (await git(root, ["ls-tree", "-r", "-z", "--name-only", cp.worktreeTree])).stdout.split("\0").filter(Boolean).sort();
   assert.deepEqual(actualTree, expected);
   assert.equal((await git(root, ["status", "--porcelain=v1", "--untracked-files=all"])).stdout, beforeStatus);
   if (first) {
    assert.equal(cp.indexTree, first.indexTree);
    assert.equal(cp.worktreeTree, first.worktreeTree);
    assert.deepEqual(cp.textPaths, first.textPaths);
   } else first = cp;
   const row = { scenario, policy, totalMs: +totalMs.toFixed(1), ...Object.fromEntries(Object.entries(stats).map(([k, v]) => [k, { count: v.count, ms: +v.ms.toFixed(1) }])) };
   console.log(JSON.stringify(row));
  }
 }
 assert.equal((await git(root, ["rev-parse", "HEAD"])).stdout, beforeHead);
 assert.equal((await git(root, ["write-tree"])).stdout, beforeIndex);
 console.log(JSON.stringify({ trackedPaths: fixturePaths.length, generatedFiles: count, pathBytes: paths.reduce((sum, p) => sum + Buffer.byteLength(p), 0), rootIsDisposable: true }));
} finally {
 await rm(root, { recursive: true, force: true });
}
