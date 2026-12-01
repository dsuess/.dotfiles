# Resolve Graphite feedback ownership automatically

## Context

`bin/graphite-review` asks for an owning PR whenever a draft lacks `commit_id`, even when the snapshot or file location identifies only one PR. Tuicr 0.28.0 stamps ordinary single-selection TUI file/line comments, but review-level and CLI comments can lack attribution. Its range session does not preserve per-comment selection history, so arbitrary summary comments cannot safely recover that history after exit.

Preserve explicit SHA and synthetic commit-message attribution. Resolve missing attribution from checked snapshot evidence, not comment wording, timestamps, or the last selected commit. Retain existing saved assignments. Do not guess when evidence is ambiguous. Keep verdict and submission semantics unchanged. Preserve unrelated working changes and do not deploy from the sandbox.

The user's actual saved sessions are not readable in the sandbox. Upstream source establishes the attribution paths, but not which path authored these comments. Numeric coordinates that fit more than one PR remain ambiguous. The final stack preview remains the confirmation boundary.

## Approach

Add a small snapshot-based resolver to the existing action builder. Resolve clear cases automatically and retain the current safe fallback only for genuinely ambiguous feedback. No tuicr fork, terminal interception, or new dependency is required.

### Part A — Automatic ownership and regression tests
- **Ledger:** {"status":"completed","note":null,"evidence":"Baseline: 74 tests passed. New single-PR regression failed before implementation in all three cases (summary, file-level, inline) at the ownership prompt. Added snapshot resolver and coverage for unique files, shared anchors/context, sides/ranges, ambiguity, invalid locations, explicit/synthetic attribution, saved assignments, imports and receipts. Focused Ownership/Verdicts suite passed; full signing-disabled Python 3.14 suite passed: 90 tests."}

Add an ownership resolver before the existing prompt path: a single-PR snapshot is sufficient; otherwise a file changed by exactly one PR is sufficient. For files shared across PRs, use checked inline locations only when exactly one PR supports the anchor and range; compare saved line context when available. Do not auto-resolve shared-file file-level comments or locationless review summaries. Truly ambiguous comments retain the explicit assignment fallback rather than silently targeting another PR. Automatically resolved inline comments do not need the redundant unscoped placement confirmation. Test explicit attribution, unique files and anchors, shared-file overlap, old/new sides, ranges, invalid anchors, saved assignments, imports and receipts.

Check: reproduce unnecessary prompting in a regression test, then pass the focused suite with Python 3.11+ and fixture signing disabled.

### Part B — Documentation and final verification
- **Ledger:** {"status":"completed","note":null,"evidence":"Documented snapshot attribution, ambiguous-feedback fallback, saved assignments and TUI verification limit in docs/graphite-review/README.md. Added only the requested correction lesson to AGENTS.md, preserving existing edits. Reviewed all new script/test changes and documentation. Final signing-disabled Python 3.14 suite: 90 tests passed (20.092s). Python compile() syntax checks and git diff --check passed. Read-only PTY probe reproduced OSError: out of pty devices; no live TUI verification claimed. Unrelated Obsidian/Pi changes preserved; no installation or GitHub POSTs."}

Document automatic attribution and the limit for genuinely ambiguous feedback. Record a repository correction lesson: missing external attribution is not itself evidence that user input is required; first inspect checked snapshot and location evidence. Review the diff and run syntax and whitespace checks. A live PTY canary is blocked by the sandbox (`pty.openpty`: out of pty devices); report this limit without claiming end-to-end verification.

Check: all Graphite review tests pass, script compiles, and diff contains only scoped changes.

## Critical Files

- `bin/graphite-review`: automatic attribution before existing fallback.
- `tests/graphite-review.test.py`: regression and ambiguity coverage.
- `docs/graphite-review/README.md`: attribution behavior.
- `AGENTS.md`: isolated correction lesson, preserving existing edits.

## Verification

- `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=commit.gpgsign GIT_CONFIG_VALUE_0=false python3.14 tests/graphite-review.test.py` (baseline: 74 tests pass).
- Regression tests must fail before the implementation and pass afterward.
- Python syntax compilation and `git diff --check`.
- No GitHub review POSTs or installation.
- Live TUI verification remains blocked by PTY access. Arbitrary locationless summaries across multiple PRs require upstream metadata or explicit assignment.

<!-- pi-plan-mode:progress:start -->
## Part Progress

- ☑ Automatic ownership and regression tests
- ☑ Documentation and final verification
<!-- pi-plan-mode:progress:end -->
