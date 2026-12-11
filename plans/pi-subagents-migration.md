# Pi subagent migration

Work on `feature/pi-subagents` in the dedicated worktree. Do not deploy, push, or change the existing runtime settings on `master`. Do not run the old spec runner for this migration.

1. Pin and inspect the upstream release. Trace all child creation paths before enabling its host adapters. For routed launches, the SDK child must never start with native core tools, even when an agent disables extensions or the parent has explicitly selected `/sandbox off`. Bind routed execution to the current workspace and controller authority; reject unsupported launch modes rather than silently substituting host execution. Disable implicit MCP and other extension inheritance in routed children.
2. Add the three role definitions and saved workflow. Require a real user approval before the workflow can launch the implementer; model-supplied parameters or prose are not approval. Keep pi-goal and document how to obtain independent completion evidence from the verifier.
3. Bridge upstream agent and workflow lifecycle events to the Herdr activity hold, accounting for concurrent work, duplicate events, and shutdown. Remove the legacy runner, subagent, and background jobs, including consumers and obsolete tests.
4. Test with real child AgentSessions, test explicit approval and refusal, and exercise Herdr, pi-goal, and missing routing. Run the deterministic gate and non-Docker native checks in an ordinary host terminal before merging locally. Verify the merged commit and preservation of unrelated working changes.

## Upstream audit

The inspected npm release is `@tintinweb/pi-subagents@0.26.3`. The four tool names are `Agent`, `SubagentWorkflow`, `get_subagent_result`, and `steer_subagent`. The standard runner creates an in-process AgentSession with configurable extension loading; CLI `--no-builtin-tools` does not govern that new session. The mention clone creates a separate AgentSession with a single custom launcher tool and no native core tools. Neither adapter registration nor configuring the three managed role files is sufficient to secure the standard runner, because other agent definitions and invocation options also reach it.

## Verification so far

- The upstream workflow runtime and host ran the saved script with deterministic agent results: refusal and headless execution spawned no implementer; confirmation received the exact outcome and led to implementer, reviewer, then verifier. An unavailable role, rejected review, or failed verifier did not produce a verified result.
- Real child SDK sessions executed fixture read and Bash operations through native SRT, and Bash failed after releasing the controller. With a fixture controller, the actual routing extension kept child Bash routed while the parent was off, and refused execution after controller loss or session retirement.
- Actual Pi RPC exposed both `/agents` and the pinned pi-goal commands. In a real Herdr pane, a Pi TUI running an offline workflow reported `working` while the workflow ran and `idle` after settlement. A separate Pi RPC probe observed the bridge emitting `herdr:working` as `true → false`. The saved implementation workflow used fixture model results, not paid provider calls.
- An ordinary host terminal passed `npm --prefix pi run check:deterministic` and all 14 non-Docker native tests (session archive, SRT core, and subagent routing). The unchanged checkpoint timing check passed at 507.5 ms against its 1,000 ms limit. Docker Sandboxes qualification was excluded at the user's direction; the default gate still includes it.
