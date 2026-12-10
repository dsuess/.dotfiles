## Goal
Show private spec roles, public subagents, and running shells together below the editor. Let the user and the top-level assistant explicitly start background shell jobs without blocking the editor, and let the user inspect and stop jobs individually.

## Scenarios
1. Given an accepted spec, when a Planner, Worker, or Verifier runs, Tasks shows its role, model, phase, and elapsed time. A workflow Bash call gets a separate Shell entry as soon as it starts, even without output. Private prompts, arguments, and raw output stay out of Tasks. Waiting for refinement is distinct from quiet execution. Settlement clears active rows and preserves timestamped phase history.
   Proof: `node --test pi/spec-driven-development/shared-activity.test.mjs`
2. Given an interactive session, when the user runs `/shell-bg <command>` or the top-level assistant explicitly starts a background job, it gets an ID before exit and the editor remains usable for another prompt. Foreground `bash`, `!`, and `!!` stay foreground and are visible while running. `/tasks` shows recent bounded output and lets the user stop one background job without affecting others. The assistant can explicitly query status and the output tail; background output is not automatically sent to the model. Each job announces its outcome once and is retained in a bounded list of recent results. Noisy or concurrent jobs do not flood the display or block typing.
   Proof: `node --test pi/ui-performance/shell-jobs.test.mjs`
3. Given a routed session, background jobs use existing foreground Bash authority and fail closed without routing. Active jobs prevent mode or grant changes. Background jobs and spec runs cannot overlap in the same conversation, including during recovery. Stopping a job, reloading, replacing the conversation, or quitting terminates affected managed process groups. Late output cannot update a replacement conversation. Jobs never restart automatically.
   Proof: `node --test pi/sandbox/test-shell-job-authority.mjs`

```mermaid
flowchart TD
  A[Spec role or subagent] --> C[Tasks below editor]
  B[Running shell] --> C
  C --> D[Inspect or stop]
  D --> E[Final job status]
```

## Unchanged
- Private roles already share the subagent execution runtime. Share presentation without routing private roles through the public scout tool or changing role models, permissions, acceptance, recovery, or verification evidence.
- Preserve Bash output semantics, `!!`’s exclusion from model context, RPC workflow progress, and the explicit host authority of `/sandbox off` and `--yolo`.

## Out of scope
Interactive terminal attachment, cross-session jobs, automatic backgrounding, background launch from child roles or agents, new RPC or headless job controls, and exact Claude Code visual parity.

## Assumptions
- The live area shows active tasks; `/tasks` also shows recent results. The assistant can start and query jobs; stopping one is a user control.
- Proof commands are acceptance tests to add. Exercise real disposable shell processes and the composed TUI; also check editor responsiveness in an ordinary host terminal with Shell and Subagent entries visible together.
