# Speed up Git checkpoint capture in large worktrees

## Context

The local extension in `pi/agent/extensions/git-tree-checkpoints/` captures selected text worktree content and its separate index state through `before_agent_start`. Capture is awaited before model execution so agent edits cannot race ahead of the checkpoint. `/tree` departures also capture a safety checkpoint before navigation or restoration. This preparation is distinct from provider response time and from Pi's conversation-tree rendering.

`textAttributes()`, `addWorktreePaths()`, and `removeIndexPaths()` currently split paths into groups of 256. At 27,219 candidates, attribute lookup alone starts 107 Git processes. Worktree staging repeats that process-start and index-processing overhead across selected paths. Complete UTF-8 validation remains another unavoidable cost under the current safety contract.

Read-only tests using 27,219 arguments formed by repeating this repository's tracked paths measured 2.212 seconds for 256-path attribute batches, 0.354 seconds for unrestricted 2,048-path batches, and 0.663 seconds for batches capped at 48 KiB of estimated argument storage and 2,048 paths. A single `git check-attr -z --stdin text` invocation measured 0.048 seconds. These are synthetic attribute-only measurements, not timings from the affected monorepo or full checkpoint captures. This checkout has 533 tracked paths; the reported 27,219-file workspace is external to this checkout.

Installed Pi 1.5.0 supports cancellation, timeout, and output limits in `pi.exec`, but not stdin. Use byte-bounded argument batches as the surgical first optimization rather than adding a process runner, shell wrapper, or temporary path-list transport. This leaves some process-start overhead, but preserves the existing execution boundary and targets both attribute lookup and worktree staging. The deployed extension path is denied to sandbox inspection, so its active source/version and actual interactive latency remain host smoke-check requirements.

Preserve the version-2 checkpoint format, full content classification on every capture, excluded-file clean-filter protection, real-index isolation, synchronous preparation, serialization, ref anchoring, and restoration behavior. No timestamp cache, background snapshots, watcher, new setting, or checkpoint disabling is in scope. Existing unrelated dirty files must remain untouched.

## Approach

Introduce larger capture-only batches bounded by both UTF-8 argument storage and path count. Apply them to attribute inspection, selected worktree staging, and excluded-path removal in the disposable capture index. Keep restore batching unchanged. Add deterministic scale assertions and a separately invoked large-worktree benchmark so the existing small-fixture performance checks cannot conceal monorepo regressions.

### Part A — Reduce capture subprocesses without changing snapshot semantics
- **Ledger:** {"status":"completed","note":null,"evidence":"Before: 38 checkpoint tests passed; default launcher smoke failed under sandbox, retry PI_BIN=/opt/homebrew/bin/pi passed. After: PI_BIN=/opt/homebrew/bin/pi npm --prefix pi/agent/extensions/git-tree-checkpoints run check passed 40 tests and smoke; includes 2,100-path real capture, attribute changes, later-batch failure/cancellation and cleanup, and UTF-8/count/oversize batch boundaries."}

Replace fixed 256-path capture batching with a shared capture batching helper capped at 48 KiB estimated argument storage and 2,048 paths. Account for UTF-8 byte lengths, NUL terminators, and conservative per-argument overhead; leave headroom for fixed command arguments and the inherited environment. Preserve path order and produce no invocation for empty input. A path that alone exceeds the batching budget must be emitted individually rather than dropped or causing an infinite loop; underlying platform execution failures retain the existing warning/failure handling.

Use the helper in `textAttributes()` and `addWorktreePaths()`, and in capture's index-only excluded-path removal. Do not change the generic batching behavior used by restoration. Keep the current shell-free runner and its environment adaptation intact. Do not feed the entire repository into an unbounded argv vector.

Add regression coverage for batch boundaries, multibyte and long paths, empty inputs, exact candidate coverage and ordering, attributes that change between captures, and cancellation or Git failure in a later batch. Retain existing text/binary transition, invalid UTF-8 beyond the first chunk, symlink/mode, staging, clean-filter, cleanup, and ref-publication tests. Ensure failed classification or staging cannot publish a completed checkpoint.

Acceptance: realistic multi-thousand-path capture inputs require materially fewer `check-attr` and `git add` operations than the old 256-path policy; each ordinary batch meets both bounds; captured path lists and trees remain correct; excluded files and the user's index/worktree/HEAD remain unaffected by capture. Run the narrow checkpoint correctness and loading checks before and after the change during implementation.

### Part B — Establish monorepo-scale evidence and document remaining costs
- **Ledger:** {"status":"completed","note":null,"evidence":"Disposable 27,221-tracked-path benchmark, actual old 256-path engine versus new, passed tree/path equality and index/HEAD/status checks: cold 11087→7128ms, repeat 11444→7424ms, edit 11515→7331ms, mixed 11715→7466ms; check-attr 107→29 and staging 107→29 (mixed 106→28); staging dominates. npm --prefix pi run check:ui passed all 5 including installed-runtime ordering; 3 serialized small prompts 671ms under 1s. Package structural checks and documentation added."}

Add an explicit disposable large-worktree benchmark with approximately 27,219 distinct tracked paths, rather than repeated arguments. Exercise cold capture, repeat capture, a small worktree edit, and a mixed text/binary case. Include nested attributes and representative path lengths. Record attribute lookup time, worktree-staging time, full capture time, Git operation counts, and fixture size. Compare the old and new batch policies against equivalent fixtures without writing checkpoint refs or objects into the user's affected repository.

Keep the expensive benchmark separately invoked rather than silently adding it to the existing 30-second UI-suite deadline. Add a bounded deterministic structural regression case to the normal checks so returning to 256-path capture batches fails reliably without depending on noisy wall-clock thresholds. Preserve existing small-fixture budgets and the installed-runtime assertion that checkpoint persistence precedes agent/model execution.

Update the extension's README and the UI-performance documentation with the capture batching policy, explicit benchmark command, before/after evidence, and its limitations. Explain that complete disk reads and Git object/index work still scale with repository size, and that improving attribute lookup alone does not establish the full interactive speedup. No glossary or ADR change is warranted: this is a reversible local performance improvement, not a new domain concept or authority decision.

Acceptance: the distinct-path benchmark demonstrates fewer subprocesses and a measured reduction in full capture preparation, with unchanged checkpoint contents and no small-workspace regression. If full capture does not improve, identify the newly dominant measured phase before claiming success; do not relax validation or hide the result by increasing existing budgets.

## Critical Files

- `pi/agent/extensions/git-tree-checkpoints/git-checkpoints.js` — capture batch boundaries, text selection, alternate-index isolation, and Git command execution.
- `pi/agent/extensions/git-tree-checkpoints/test/` — correctness regressions and disposable large-worktree benchmark.
- `pi/ui-performance/` — bounded prompt-preparation regressions and installed-runtime ordering checks.
- `pi/agent/extensions/git-tree-checkpoints/index.ts` — read-only reference for capture serialization and lifecycle ordering; no hook change is planned.

## Verification

Regression checks: run the checkpoint package checks and `npm --prefix pi run check:ui`. Validate unchanged selection and restoration semantics, clean-filter exclusion, cancellation cleanup, and no completed checkpoint publication on failure. Review the final diff for capture-only scope and preservation of unrelated changes.

Scale checks: run the explicit approximately 27,219-file benchmark before and after optimization. Require reduced attribute and staging operation counts, correct trees/path lists, and report phase and full-capture timings separately. Use operation counts as deterministic regression gates; treat elapsed times as environment-specific evidence rather than a universal latency promise.

Host checks: before completion, run `npm --prefix pi run check` from an ordinary host terminal as required by repository policy. Verify that the deployed auto-discovered checkpoint extension resolves to the changed source. Run `./install.sh config` only from an ordinary host terminal if deployment is needed; never manually create links or run the installer in the sandbox. Reload Pi and smoke-test prompt submission plus `/tree` keep/restore navigation in the affected large workspace. Report any host-only checks that remain unperformed rather than claiming end-to-end verification.

Retain the canonical `.pi/plans/` document with the implementing changes; include it in the same commit if a commit is requested.

<!-- pi-plan-mode:progress:start -->
## Part Progress

- ☑ Reduce capture subprocesses without changing snapshot semantics
- ☑ Establish monorepo-scale evidence and document remaining costs
<!-- pi-plan-mode:progress:end -->
