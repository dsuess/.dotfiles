# Pi subagents

Pi loads `@tintinweb/pi-subagents` as the pinned `extensions/pi-subagents` extension (auto-discovered, not listed in `settings.json`). The wrapper refuses to load if the reviewed routing patch is absent. `./install.sh config` from an ordinary host terminal installs and checks the patch; do not run the installer to qualify an unmerged branch.

- Use `Agent` for an independent scout or reviewer and `/agents` to inspect runs.
- For an implementation workflow, call `SubagentWorkflow` with `scriptPath` pointing to the user workflow at `~/.pi/agent/workflows/approved-outcome.js` (expand `~` to an absolute path), and `args.outcome` set to the exact proposed change and its checks. Use the explicit path: upstream name lookup skips Stow symlinks. The host presents that text for confirmation before it spawns `outcome-implementer`. Declining, cancelling, or running without an approval UI starts no implementer. The workflow stops if review rejects the candidate; a failed or skipped verifier is not a pass.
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

The gate installs and patches the pinned package, runs the saved script through the upstream workflow runtime and approval host with fixture agents, and exercises real child SDK session construction with a fixture SRT controller, including the routing extension's explicit off-mode transition. These checks do not by themselves prove the native controller, live-model workflow, or Herdr UI path.
