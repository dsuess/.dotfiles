# Pi subagents

Pi loads `@tintinweb/pi-subagents` as the pinned `extensions/pi-subagents` extension (auto-discovered, not listed in `settings.json`). The wrapper refuses to load if the reviewed routing patch is absent. `./install.sh config` from an ordinary host terminal installs and checks the patch; do not run the installer to qualify an unmerged branch.

- Use `Agent` for an independent scout or reviewer and `/agents` to inspect runs.
- Spec-driven loop: invoke `/spec` (optionally with a request) to start the `spec-driven-development` skill and activate `review_spec`. The assistant submits the draft as a tool argument; the `spec-viewer` extension (`agent/extensions/spec-viewer`) opens it fullscreen (Enter accepts, Ctrl+G or `e` edits, Esc rejects). Acceptance returns the exact reviewed text and instructs the parent to call `SubagentWorkflow` with `scriptPath` `~/.pi/agent/workflows/approved-outcome.js` (absolute path; upstream name lookup skips Stow symlinks) and `args.outcome` set to that text. The tool is otherwise inactive and is not available to workflow children.
- The workflow runs `outcome-implementer`, then `outcome-reviewer`, then `outcome-verifier`. Review or verification findings go to a fresh `outcome-repairer` (same model and tools as the implementer, briefed with the previous report and findings) until the verifier passes. No child is resumed, so a stopped run can be replayed with `resumeFromRunId` in the same session: unchanged leading calls return cached results and the first changed or failed call runs live. It stops as `stalled` when a finding repeats or after 10 rounds. Any role can raise questions (`NEEDS-DECISION:` line or `questions` array) and the run returns `needs-decision` for the parent to batch to the user, amend the spec and re-run with fresh verification. The verifier runs each `Proof:` verbatim as its own bash call, may correct a malformed proof (reported as `corrections`), and the run is `verified` only with a met entry for every Proof. The spec viewer is the approval step; the workflow does not prompt again before starting the implementer. Direct workflow invocation does not independently enforce viewer approval.
- For a pi-goal completion audit, ask `Agent` to run `outcome-verifier` with the Goal's exact acceptance criteria and the candidate location. The verifier should report actual evidence for every criterion. The parent checks the report against current state and owns the Goal update. The verifier has no Goal tools.
- Routed child sessions use only their admitted SRT core tools and an optional structured-output tool. They do not load other extensions or inherit parent `/sandbox off` authority. Child-managed worktrees and workflow shell gates are unavailable under SRT; launch Pi in the intended worktree and run checks through a verifier's routed Bash tool instead.
- Each role's model defaults to the `model:` in `agent/agents/<role>.md`. The launching environment can override it per agent with `PI_SUBAGENT_MODEL_<NAME>`, where `<NAME>` is the agent name uppercased with non-alphanumerics as `_` (for example `PI_SUBAGENT_MODEL_OUTCOME_REVIEWER=anthropic/claude-sonnet-5-5 pi`). Unset or empty keeps the default. The override comes from the user's environment, not the model, so it carries the same trust as the agent file. It is a reviewed addition to the routing patch.
- The old spec runner, old run records, and background shell jobs are not part of this workflow.

## Checks

From this checkout, in an ordinary host terminal:

```sh
npm --prefix pi/sandbox ci --ignore-scripts
npm --prefix pi run check
```

The gate installs and patches the pinned package, runs the saved script through the upstream workflow runtime and host with fixture agents, and exercises real child SDK session construction with a fixture SRT controller, including the routing extension's explicit off-mode transition. These checks do not by themselves prove the native controller, live-model workflow, or Herdr UI path.
