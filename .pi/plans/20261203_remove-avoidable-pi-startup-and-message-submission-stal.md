# Lazily initialize Pi execution services

## Context
The user reports roughly ten seconds of startup delay and intermittent multi-second message-submission stalls. The investigation found critical-path work, but has not established a complete deployed end-to-end attribution. The launcher synchronously starts and waits for the sandbox controller before launching Pi. The routing extension then initiates connection and policy readiness at session startup. Git checkpointing discovers the repository at startup and captures it before each prompt. MCP connections start at session startup, and upstream waits up to ten seconds for direct servers on the first prompt. Herdr startup reporting awaits acknowledgement with 500ms and 1500ms retry budgets.

The earlier candidate proposed removing the MCP readiness wait. That changes first-request tool availability and is superseded by the user's request for lazy initialization. Here, **lazy** means starting a service at its first execution-dependent use, retaining required readiness waits before that use, and reusing initialized state afterward. It does not mean skipping checks, dropping features, or starting work only after model execution begins.

Opening Pi, browsing conversation history, and editing an unsent prompt should not start a controller or connect MCP servers. The first submitted message may still pay cold initialization costs. Subsequent submissions can still incur checkpoint capture and provider latency. This change must not be advertised as eliminating all stalls without measurements.

Existing `pi/AGENTS.md` and sandbox documentation describe eager normal-launch preflight. They must be updated to describe lazy, fail-closed execution admission while preserving the invariant that no normal model run or routed operation can bypass readiness. The generated Herdr reporter warns that integration updates overwrite it; any local modification needs an explicit preservation note rather than an unsupported permanence claim.

## Questions & Answers
| Question | Answer |
|---|---|
| What happens to the waits, and are we losing functionality? | The user challenged the earlier removal proposal and then requested lazy initialization: “can we acctaully make these things lazy, the latter two are only needed for when we actually send a message. MCP startup the same.” Sandbox and checkpoint prerequisites remain before execution; MCP keeps its current bounded first-request readiness policy rather than deliberately omitting pending tools. |

## Approach
Replace eager service startup with shared, demand-driven initialization at execution boundaries. Keep lightweight extension registration and UI initialization at startup. Preserve sandbox provenance, authority, MCP approval, checkpoint ordering, and existing bypass modes. Measure first render, first execution preparation, warm preparation, and provider response separately. Optimize duplicated or serialized preparation only when evidence shows it is safe and useful.

### Part A — Establish execution boundaries and regression baselines
- **Ledger:** {"status":"completed","note":null,"evidence":"Added red operation-count tests: routing idle and concurrent-first-demand tests fail with 1 connection instead of 0; installed-runtime UI regression fails with 1 checkpoint discovery instead of 0. Existing fixture baseline: 249ms cold capture, 748ms for three serialized captures (48 Git operations), 4.4ms/200 large-history redraws. Audited input, before_agent_start (including custom/programmatic), user_bash, sandbox commands, print-Bash, MCP CLI and replacement hooks. Host-launch/physical-terminal measurements remain host-only."}
Extend the explicit UI performance fixtures to distinguish resource loading, actual interactive readiness, controller initialization, checkpoint capture, MCP connection, and provider entry. Use the installed runtime with deterministic local transports rather than live provider timing. Record cold versus repeated submissions and representative history. Audit the real launcher and deployment aliases without loading a resource manager configuration that can install missing packages.

Add failing behavioral assertions: opening and closing an unused interactive session starts no controller or MCP connection and performs no checkpoint repository discovery; the first execution request initializes dependencies exactly once. Retain existing checkpoint-before-provider assertions. Include typed and programmatic messages, `!` Bash, session replacement, and headless modes in the boundary audit. Use phase and operation-count evidence rather than attributing every ten-second delay to MCP.

Acceptance is a reproducible baseline and explicit coverage of every execution entry point. Host-only launch measurements remain clearly separated from sandbox-accessible fixtures.

### Part B — Defer sandbox initialization without weakening admission
- **Ledger:** {"status":"completed","note":null,"evidence":"Launcher no longer runs preflight before Pi; cold root PID is distinct from inherited capabilities. Trusted bootstrap runs via asynchronous helper; readiness single-flight gates input, programmatic before_agent_start, user Bash and explicit policy mutations, with abort-on-failure and drained retirement. Launcher/routing suite: 63 passed, 4 environment-dependent skips; bash -n passes. Client socket recovery fixtures cannot bind their Unix socket under current sandbox (EPERM); host verification remains required. Cold read-only status fixture needs updated lazy expectations in final validation."}
Remove normal-launch controller creation from the foreground launcher path. Continue launching normal Pi with native built-ins disabled and routing explicitly enabled. Represent a cold root launch without pre-authorizing a controller capability; create validated capability and controller state only through the existing trusted bootstrap when first needed. Keep existing attachment capabilities for children and same-process replacements distinct from cold-root authority: children must never gain permission to start or release a root controller.

Make routing initialization single-flight and asynchronous at demand so controller polling and startup-lock waits cannot block Pi's UI event loop. Initialize on the first model submission, user Bash command, or explicit sandbox operation requiring a policy/controller. Ensure typed input and programmatic submissions cannot start the provider before successful initialization; awaiting an absent readiness promise must never count as success. Preserve fail-closed error handling, inventory checks, policy/grant validation, ownership, abort behavior, and `--no-builtin-tools`. Keep `--yolo`, informational commands, and MCP CLI dispatch semantics unchanged. Print-mode direct Bash remains model-free but initializes sandboxing before running.

Before demand, show an accurate not-yet-initialized sandbox state rather than healthy readiness. Read-only status inspection must not silently create services. A mode/grant operation needing readiness must initialize explicitly. Preserve authorized reload/off behavior and reset semantics for replacement conversations. Quitting before demand creates no lease; quitting or replacing during initialization aborts or retires owned work without orphaning a controller or attaching stale authority.

Acceptance is a usable idle UI with zero controller bootstrap, followed by exactly one successful bootstrap before execution, or a clear failure with no provider or tool execution and no host fallback.

### Part C — Defer checkpoint discovery and MCP connections while retaining behavior
- **Ledger:** {"status":"completed","note":null,"evidence":"Checkpoint discovery now single-flight on prompt/tree demand, invalidated on shutdown; 41 checkpoint tests passed and installed-binary smoke passed with explicit PI_BIN. MCP startup/approval deferred to prompt or explicit connection action; upstream wait unchanged. Installed-runtime local transport tests verify fast server declarations on first request and slow server omission only after bounded upstream wait, inclusion on second request, one connection/approval preparation. UI suite 7/7 passed: cold preparation 370.7ms, warm 325.3ms, fake provider 122.4/120.3ms; 48 Git ops/three captures. Two earlier runs exceeded unchanged 1s repeated-capture budget (1072–1137ms), documenting remaining checkpoint variability."}
Move Git repository discovery out of `session_start` into a shared first-demand preparation path. Initialize before first prompt capture or tree navigation that requires repository/checkpoint functionality. Outside Git, retain existing disabled behavior. Preserve checkpoint capture before provider entry, per-prompt leaf association, cancellation, serialized captures, selective restore, departure safety checkpoints, and recovery. Do not defer the actual checkpoint until after model edits or silently skip it to satisfy latency targets.

Defer MCP manager startup and connection work until the first submitted message or an explicit MCP action requiring connection. Approval checks and dialogs must precede any server connection; deferring initialization must never imply approval or move a required dialog after model execution. Keep local status/approval inspection usable without connecting all servers. Preserve the existing upstream bounded direct-server wait, failure reporting, reconnection, dynamic declarations, and planning restrictions. A slow MCP server can still exhaust that bound, as it does today; test and document this remaining behavior rather than claiming guaranteed first-request availability. The first request must match current readiness semantics, not the earlier proposed zero-wait policy.

Use the same demand boundary to start independent preparation concurrently where safe. Complete sandbox readiness before routed MCP transport use, and complete all required checkpoint/readiness work before the provider starts. Do not add background prewarming on idle or overlap any capture with model edits. Test the installed runtime's declaration projection and handler ordering rather than assuming tools connected during preparation appear in the first request.

Acceptance is no checkpoint discovery or MCP connection from simply opening Pi, preserved first-demand behavior, and reuse without duplicate startup on later messages. Include immediate `/tree`, `/mcp`, `!` Bash, rapid submissions, reload, and shutdown scenarios.

### Part D — Keep Herdr reporting non-blocking and validate the complete result
- **Ledger:** {"status":"blocked","note":"Implementation and sandbox-accessible verification are finished; host-only full gate/physical-terminal launch verification cannot run in this harness. Disposable investigation clone was not found with ownership evidence, so no deletion was attempted.","evidence":"Herdr startup report is non-blocking, retains retries/session sequence metadata, and suppresses retired retries/callbacks; UI and sandbox docs updated without touching runtime system prompt. check:ui passed 8/8 without budget increases (cold/warm prep 323.2/302.6ms; fake provider 122.1/121.4ms; 794.9ms/three captures). Focused routing/policy/MCP/status/launcher group passed 84 with 4 absent-Visonic skips; additional transport/tool/approval group passed 84 with 1 absent-Visonic skip. Final routing/Herdr passed 50 with 4 skips. Checkpoint check passed 41 plus installed-binary smoke. Herdr feedback composition passed 8. bash -n, node --check client, git diff --check passed. Client recovery Unix socket tests fail at listen EPERM under inherited sandbox. Full npm --prefix pi run check and native/real-launch/physical-terminal smoke remain explicitly host-only. No installation or commit performed; unrelated user edits preserved."}
Make best-effort Herdr startup reporting asynchronous while retaining its retries, session references, and state reporting. Verify that an unresponsive socket cannot hold interactive readiness, and that session reporting and working/blocked/idle transitions remain correct when delivery is delayed. Avoid stale lifecycle reports across reload or session replacement. Note that the integration-generated source may be overwritten by Herdr updates.

Update `pi/ui-performance/README.md`, the relevant sandbox README sections, and the repository-specific eager-startup guidance in `pi/AGENTS.md` to explain lazy readiness, first-use cost, and retained MCP/checkpoint waits. Do not alter Pi's runtime system prompt. Record the concrete lesson that removing a readiness wait changes tool availability and must not be described as functionality-preserving.

Review targeted changes against existing user edits. Remove only the disposable source-profile Git clone created during investigation after confirming its ownership; leave all unrelated files untouched. Keep the canonical saved plan with the implementation if committing. Do not invoke installation from this session; any required Stow deployment is via `./install.sh config` in an ordinary host terminal.

Acceptance is passing focused and UI regressions plus measured startup and submission results reported separately. If warm submission remains slow, attribute the measured checkpoint, hook, or provider phase rather than broadening this change speculatively or declaring the original report fully resolved.

## Critical Files
- `bin/pi` and `pi/sandbox/client.mjs` — foreground handoff, trusted controller bootstrap, and root lifecycle ownership.
- `pi/agent/extensions/srt-tool-routing/index.ts` — shared readiness and fail-closed input, model, user-Bash, and sandbox-control boundaries.
- `pi/agent/extensions/srt-tool-routing/routed-mcp.mjs` — lazy manager lifecycle, approval ordering, declaration admission, and upstream readiness integration.
- `pi/agent/extensions/git-tree-checkpoints/index.ts` — deferred repository discovery and unchanged checkpoint/restore safety ordering.
- `pi/agent/extensions/herdr-agent-state.ts` — generated best-effort host reporting integration.
- `pi/ui-performance/` — deterministic interactive startup and execution-preparation regressions; documentation of measured scope.

## Verification
Regression checks retain sandbox isolation/provenance, root-versus-child ownership, grants and off-mode behavior, planning guards, MCP approval/revocation/retirement, and checkpoint restoration tests.

New scenarios must demonstrate:
- Idle interactive startup and shutdown cause zero controller acquisitions, MCP connections, or checkpoint repository discovery.
- First typed or programmatic submission initializes exactly once and reaches the provider only after required readiness and checkpoint persistence. Later submissions reuse services but still capture current code.
- Cold preparation is asynchronous: deterministic terminal input/render probes remain responsive while service fixtures are delayed.
- Pending MCP connections preserve the existing bounded wait and first-request declaration behavior. Completed connections contribute eligible tools; failures remain visible and do not weaken core admission.
- First-use `!` Bash and print-mode Bash execute only through verified routing; `/tree` and explicit MCP/sandbox operations initialize only their necessary prerequisites.
- Concurrent demand, cancellation, reload, `/new`, `/resume`, `/fork`, shutdown during initialization, inherited child attachment, and authorized off-mode retention produce no duplicate root startup, stale declarations, or leaked ownership.
- Herdr acknowledgement delay does not hold UI readiness, while state/session messages remain correct.

Run `npm --prefix pi run check:ui` without increasing existing budgets, plus narrow routing, launcher, checkpoint, MCP, and Herdr composition checks. Add structural no-eager-work assertions; do not rely solely on wall-clock thresholds. Report cold and warm phase measurements, separating first render from first provider entry and provider response. The full `npm --prefix pi run check` gate and real launcher/physical-terminal smoke checks must run from an ordinary host terminal per repository policy; explicitly report any outstanding host verification. A successful idle-startup test alone is not evidence that the reported intermittent submission stall is fixed.

<!-- pi-plan-mode:progress:start -->
## Part Progress

- ☑ Establish execution boundaries and regression baselines
- ☑ Defer sandbox initialization without weakening admission
- ☑ Defer checkpoint discovery and MCP connections while retaining behavior
- ⛔ Keep Herdr reporting non-blocking and validate the complete result
<!-- pi-plan-mode:progress:end -->
