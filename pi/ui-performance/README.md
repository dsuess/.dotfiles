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
