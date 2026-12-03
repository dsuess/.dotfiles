# Spec-driven autonomous development

There are no planning/implementation modes. The parent investigates and batches user-owned decisions, presents a complete specification with `show_spec`, then calls `run_workflow` after explicit agreement. Direct questions and read-only research need no run.

## Agreement and models

A specification contains outcome, acceptance criteria with stable IDs and verification strategies, examples/counterexamples, edge cases, non-goals, constraints, decisions and assumptions. The full Markdown and criteria are displayed together before agreement. TUI users can review the full document or a revision diff with the extracted tuicr review UI. Comments return to the coordinator; closing review never implies approval. RPC uses native select dialogs; print/JSON can save but cannot approve.

Configure `~/.pi/agent/workflow-models.json` (the Stow source is `pi/agent/workflow-models.json`):

```json
{
  "planner": "provider/model",
  "worker": "provider/lighter-model",
  "verifier": "another-provider/reviewer-model",
  "escalation": "provider/stronger-model"
}
```

The committed null values are intentional placeholders. Specify concrete IDs before the first run, or name role models in the task prompt. The coordinator passes prompt overrides to `show_spec`; it does not parse ambiguous model names mechanically. All assignments must resolve to authenticated available models before agreement/execution. There is no silent fallback. The verifier must differ from both worker and escalation models, including the actual resolved writer models observed during execution. `/model` changes the conversation model, not these defaults.

## Role guidance

The parent uses `grill-with-docs` for spec discussion and `spec-review` for review
feedback. Scheduled children do not depend on skill discovery: the scheduler loads
canonical shared guidance explicitly into each task packet: `spec-plan` for planners,
`tdd` for workers (including escalation), and `spec-verify` for independent verifiers.
Paths resolve through this extension's real Stow source to `agents/skills`, never a
project skill override. Supporting links use the skill's absolute directory. Missing
or misidentified guidance blocks the attempt rather than silently omitting it.

Each attempt records the guidance name, source and SHA-256 revision and saves the
exact injected Markdown as `attempt-N-guidance.md`. This identifies the injected
skill revision, not every supporting document a child may subsequently read. Fresh
attempts load current guidance; existing attempts retain their recorded revision.
Execution mechanics and report schemas remain in code. Coordinator-only approval
and interviewing rules do not apply to delegated roles.

## Execution

The scheduler owns a durable dependency graph, starts all dependency-ready tasks with non-overlapping exact file ownership and resource locks, and launches dependents as soon as their predecessors finish. No fixed concurrency, time, token or cost budget is imposed. The planner chooses coherent bounded tasks, not arbitrary agent counts.

Workers share the checkout. Direct edit/write calls are checked against their assigned files and symlink boundaries. Child shell commands use a known-mutator detector and Git-mutation rejection. This is accidental-mutation protection, **not a security boundary**: arbitrary programs cannot be proven safe by a shell heuristic. SRT still owns the actual sandbox boundary. Snapshot checks detect changes outside aggregate ownership and unexpected HEAD/index changes; they cannot attribute arbitrary shell edits between concurrent owners. Ignored/generated files are outside repository-content snapshots; declare shared build/test resources explicitly.

Only the coordinator commits, through the routed Bash tool. An exclusive checkout lease prevents concurrent scheduler runs. Existing user-Bash commands remain user-controlled and can cause detected checkout drift. Workers must report blockers instead of broadening their ownership.

After writers finish, a fresh verifier receives the approved spec, baseline metadata, changed paths and repository access—not worker claims or the implementation plan. It evaluates behavior, regressions, tests and minimality. Captured tool results receive IDs; every passing criterion must cite captured evidence. Deterministic validation checks coverage, references and error results; the model still judges whether that evidence actually proves the criterion. Tests are not assumed to establish a perfect oracle.

There are two ordinary repair rounds followed by one escalation-model round. Findings drive revised plans without changing the spec. No-progress and non-convergence stop the loop. Scope changes require a new agreement. Final output reports outcomes, evidence, commit and unresolved risks rather than requesting code review.

## Persistence and recovery

Artifacts are private regular files under `.pi/workflows/<run-id>/`: immutable spec revisions, `run.json`, internal graph snapshots, child reports, captured tool evidence, verification results and repository-operation records. Parent session entries reference the exact run/spec hash. Writes are atomic and serialized; reads reject symlinked storage. Runtime files are not automatically committed or ignored. They can contain tool output and repository data; apply repository retention/ignore policy accordingly.

`/spec` reopens a pending agreement. `/workflow` shows status and offers resume/reconciliation or abandonment; `/workflow stop` and Escape cancel active execution. Exit, reload, session switch, fork and tree navigation stop children and preserve artifacts. Resume follows the current branch reference, never an abandoned branch. Forked sessions cannot execute another session's run. No background daemon runs after Pi exits.

Interrupted attempts remain uncertain until reconciliation. Resume checks HEAD/index, ownership and candidate snapshots and asks a planner to inspect partial owned changes before retrying. Unowned drift is retained and blocks execution. A durable commit intent and unique commit trailer allow recognizing an already completed commit; uncertain Git outcomes never trigger blind replay. A stale checkout lease is recovered only for the same run after its owning process is gone.

Verified commits use exact changed paths and preserve unrelated staging. Changes to files already dirty at baseline block automatic commit rather than guessing hunk attribution. Git hooks remain enabled; changed committed or working content invalidates success. Publishing, deployment and destructive actions are not authorized by spec agreement.

## Removal

The old `/plan*` commands, `--plan`, Shift+Tab toggle, planning footer marker, mode-specific defaults, plan approval/staging UI, guard events and execution tools are removed. Existing historical plans remain ordinary files; no migration or executable compatibility path exists. The sandbox and MCP approval controls remain independent.

## Verification

```sh
npm --prefix pi/agent/extensions/spec-workflow run check
```

Tests cover graph validation/concurrency/dependencies, agreement/cancellation/drift, captured evidence, distinct role models, repair/escalation, actual Git commits with dirty index/worktree preservation, and full/revision tuicr review. Controlled child responses exercise orchestration, not real-model judgment quality. Real-model evaluation still requires configured role models and credentials.

Deployment is only via `./install.sh config` from an ordinary host terminal, never from the sandboxed agent session.
