# Spec-driven development: operation and qualification

In a parent Pi session, routed or unrouted, brainstorm the outcome in a saved conversation. For substantial changes, Pi can load `spec-driven-development` and present the exact draft. `/drive-with-spec` is the explicit alternative. No workflow child starts without agreement. Only one spec run may own a checkout at a time. Contention is reported before the approval dialog. For independent concurrent changes, start Pi at the roots of separate Git worktrees; Pi does not create them or transfer uncommitted changes for you. This lock coordinates workflow instances, not your editor or ordinary Pi sessions. Private workflow sessions, native checkpoints and per-path baselines (in `baselines/`, keyed by candidate fingerprint, so a large checkout does not exceed the graph state limit) are stored under `~/.pi/private-spec-runs`, outside the Stow tree and denied to sandboxed tools. Production installation/deployment remains a separate host operation.

From the feature worktree (not the deployed checkout), with the native Pi 1.7 executable:

```sh
npm ci --prefix pi/agent/extensions/pi-spec-driven-development --ignore-scripts
npm ci --prefix pi/sandbox --ignore-scripts
node pi/sandbox/apply-srt-workspace-write-patch.mjs
python3 pi/spec-driven-development/test-profile.py /opt/homebrew/bin/pi
node --test pi/spec-driven-development/*.test.mjs pi/agent/extensions/subagent/test/runtime.test.mjs
node pi/spec-driven-development/test-roles.mjs /opt/homebrew/bin/pi
```

The RPC discovery test explicitly loads the worktree extension in a temporary profile. The role test uses the real graph engine, a loopback scripted provider, five real Pi child invocations, a separate checkout, private role sessions, and the candidate SRT controller with empty saved grants. Neither test uses your normal agent directory or model credentials. No test flag or installer is needed. The extension registers the command in every parent Pi, never in a subagent child. A routed parent also requires a ready workspace lease for its checkout.

In the TUI, the draft, refinement questions, amended spec and final report open in a fullscreen viewer. Mermaid `flowchart` and `stateDiagram-v2` blocks are rendered as text diagrams. Enter accepts, Ctrl+G edits in the configured external editor (`externalEditor`, `$VISUAL` or `$EDITOR`), `e` uses Pi's built-in editor, and Esc rejects. Acceptance is blocked while a diagram cannot be rendered or does not fit the terminal. A model draft with such a diagram goes back to the model for up to two rewrites before it is reported instead. RPC clients keep the confirm dialog. `viewer.test.mjs` covers these paths.

For automatic review, end the final assistant reply with one top-level `pi-outcome-spec` fence. A short note before the fence is fine. Use four backticks around a draft containing triple-backtick blocks, such as Mermaid. Malformed drafts and drafts deferred by queued input report why review did not open. Use `/drive-with-spec` to paste and review a draft manually. Neither route runs work before acceptance.

After acceptance, a row below the editor shows the current phase and elapsed time, even with a custom footer. It refreshes every five seconds during work and reports when no activity has been observed for 30 seconds; that is not a timeout or a claim that the worker is stuck. A timestamped phase history stays in the conversation, outside model context. It includes planning, implementation, verification, replans or repairs, waits for your decisions, and the outcome—not private prompts, tool arguments, or streamed output. RPC clients receive the live row through `setWidget` and can retrieve phase entries with `get_entries`.

### Opt-in live qualification (uses gateway credits)

```sh
python3 pi/spec-driven-development/test-live.py /opt/homebrew/bin/pi
python3 pi/spec-driven-development/test-live.py /opt/homebrew/bin/pi --inject-defect
```

The test drives `/drive-with-spec` through the real RPC parent with the Sol/Terra/Opus routes in the `workflowModels` setting of `pi/agent/settings.json`. It accepts only the fixture spec, checks the phase sequence and final report, then independently runs both CLI examples and inspects the Git diff. `--inject-defect` reintroduces the original bug after the first worker exits; it requires rejection, one repair, and a new verifier pass. Only the `harness token` hook gets the original HOME; the parent, children, controller, sessions, settings and repository use temporary directories. No credential values are written into the test profile. The test reads the existing `litellm` provider endpoint and model metadata.

Add `--restart --inject-defect` to kill the actual RPC parent at a confirmed step boundary, reopen the same saved Pi session, and exercise the remaining verification and repair. The test waits for the native checkpoint lease to expire; it never steals a live lease. `recovery.test.mjs` also kills separate coordinator processes during an uncertain write and changes the checkout while paused. Neither case may launch another child.

To resume after a crash in the qualification profile: reopen the same Pi conversation and run `/drive-with-spec` with no arguments. Pi must already have saved a real conversation before the first launch. A pending operation, different model binding, or changed checkout is a stop, not a retry. No separate audit database is used. Use `--automatic` for the natural-language path (no command): the parent must read the skill, present a draft for exact acceptance, and finish the workflow. The dirty checkout fixture preserves staged, unstaged and untracked user work. A claimed observation must cite an actual verifier command; semantic coverage of the accepted spec still requires reviewer judgment. A passing fixture does not establish live behavior for arbitrary repositories.

`--routine` verifies that an explanation does not load the skill or start a workflow. `--refine` leaves two behaviors provisional, answers both at one refinement checkpoint, and checks all four resulting CLI examples.

`--linked` runs the live example in a linked Git worktree rather than the main checkout.

`--unrouted` runs the parent without SRT routing (`PI_SRT_ROUTING` unset, built-in tools). `--large` adds 30,500 untracked files so the per-path baseline exceeds the 2 MB graph state limit; combine as `--unrouted --large --automatic` for the large-checkout regression.
