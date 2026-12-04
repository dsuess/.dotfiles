# Pi UI performance checks

## Manual commands

Run the lightweight suite:

```sh
npm --prefix pi run check:ui
```

Before completion, run the full gate from an ordinary host terminal:

```sh
npm --prefix pi run check
```

Both `check` and `check:deterministic` start with the lightweight suite.
The suite uses temporary repositories, actual extension handlers, and an installed Pi runtime with a fake local transport.
It requires Node, Git, and the installed Pi test runtime. Missing prerequisites cause failure.
Outside Homebrew installations, `PI_PACKAGE_ROOT` identifies the installed Pi package.

## Fixed regression inputs

- Footer: 20,000 branch entries, 200 redraws, zero history scans or context projections, less than 100ms.
- Capture: seven tracked text files, three serialized repeated prompts, one enumeration and alternate-index load per capture, less than 1s.
- Cold capture: separate timing report, not part of the repeated-prompt budget.
- Transitions: text edits, binary content, attributes, cancellation, and rapid consecutive submissions.
- Runtime: checkpoint persistence before agent start, then a 120ms fake provider delay.
- Sensitivity: a disposable expensive footer must fail the structural assertion.

The runner terminates the suite process group after 30 seconds. Existing correctness suites remain separate.
Timings measure local preparation, not live provider latency or end-to-end interactive responsiveness.

The checkpoint package's normal correctness checks include a deterministic 2,100-path capture asserting bounded batch operation counts, coverage, and later-batch failure handling. Capture batches attribute checks, selected staging, and excluded index removal at 2,048 paths or 48 KiB estimated UTF-8 argv storage; restore batching is unchanged.

For a separately invoked, disposable 27,219-file benchmark (not part of the 30-second UI suite):

```sh
npm --prefix pi/agent/extensions/git-tree-checkpoints run benchmark:large
```

On one macOS run, cold full capture fell from 10,851ms to 6,991ms, with attribute calls 107 → 29 and staging calls 107 → 29. Repeat, edit, and mixed cases also improved; see the checkpoint README for phase timings and methodology. These are fixture-specific, not interactive or provider latency measurements. Complete content reads and Git index/object work continue to scale with repository size; staging remained the dominant measured phase.

## Test-only execution

The suite runs only through explicit test commands.
`check:ui`, `check:deterministic`, and `check` include these tests.
Pi sessions do not watch source saves or run the suite in the background.
Configuration deployment does not install a Git hook for these tests.

## Asynchronous startup services and measured phases

Startup schedules sandbox preparation, MCP metadata/approval and Git repository
discovery after yielding. Demand joins existing single-flight work. MCP connections
are deliberately lazy: neither immediate nor prepared ordinary prompts connect
servers. Installed-runtime tests with 15/100ms local connections issue
`mcp_connect` from a model tool call and verify tools appear on the immediately
following request. Eligible user loads do not wait behind project approval.

Prewarm discovery only: fresh per-prompt capture remains mandatory. An installed
InteractiveMode fixture observes actual synchronized terminal output before
service initialization, accepts text through real editor input, and checks further
renders while discovery is held pending. Its terminal device and provider are fake.
Files edited after discovery are verified in the submitted checkpoint.

Measured locally (small repository; timings vary by run):
- Immediate Return during pending discovery: **412ms** Return-to-provider, including
  remaining discovery and **250ms** fresh capture-to-provider work.
- Return after discovery: **254ms** Return-to-provider, almost entirely capture.
- Separate interactive fake-provider response: **41ms**, configured 40ms.
- Installed-session fixture: **286ms** first preparation, **316ms** repeated,
  separate **120ms** injected provider response.
- Footer: about **5ms** per 200 redraws, zero scans/projections.

Budgets and fixture sizes are unchanged. Warm checkpoint variability remains.
Background preparation overlaps typing; it does not eliminate capture or provider
latency. Deferring every service until Return merely moved latency. Rendering/UI
readiness, service readiness, and execution readiness are separate. The extension
trace `extension_session_start` is not first-render evidence or whole-session
readiness. Green sandbox health cannot conceal the separate preparation row.

These are deterministic installed-runtime tests, **not physical-terminal or actual
launcher/native-routing acceptance**. Full `npm --prefix pi run check`, native
routing, real-launch/replacement checks, and physical-key responsiveness must run
from an ordinary host terminal. The original intermittent first-message stall is
not established as resolved until those checks identify/confirm its phase. Do not
run installation here; deploy new Stow resources with `./install.sh config` in that
host terminal if needed.

Herdr startup reporting is best-effort and non-blocking, retaining 500ms/1500ms retry
budgets and session/sequence metadata. `agent/extensions/herdr-agent-state.ts` is
integration-generated: Herdr updates may overwrite the local patch. Preserve or
reapply its non-blocking startup and retirement checks after regeneration.

## UI-thread correction

A scheduled callback is not a background thread. The first version still reread
MCP approval/configuration files synchronously for every tool registration and
full inventory pass, and sandbox status synchronously revalidated grant aliases.
These are blocking paths even when called from `async` or `setImmediate`.

Filesystem-backed MCP admission, live validation, reviewed Serena checks, and
saved-grant status/edits now run in dedicated session workers. Declaration hooks
use snapshots only; async execution gates still revalidate live authority. Tool
registration bursts coalesce inventory refreshes. Provenance resolution, handshake
writes and installed HTTP-transport location lookup use asynchronous filesystem IO.
Permissions remain unchanged. Dormant MCP servers no longer participate in the
first-request wait; explicit loading waits for discovery and refreshes admission
before returning, without waiting for a scheduled inventory callback.

The interactive fixture now drives real editor keys during worker-backed admission
and a 200-tool upstream registration burst. It checks every key, render progress,
and maximum input-probe gaps, in addition to held discovery. Cold runs observed
about **41ms** maximum probe gap; warm runs about **3ms**, under a 50ms responsiveness
assertion. Cold upstream module loading/registration still runs in the installed
UI runtime; these checks are not a promise of literally zero event-loop latency
or proof that every physical-terminal hang is fixed.
