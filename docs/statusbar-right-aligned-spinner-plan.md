# Right-aligned footer activity

## Agreed outcome

Keep the status segments left-aligned and place the existing three-column activity
slot at the far right of the same footer row. Reserve that space while idle so
activity transitions do not move the status segments. Preserve animation and
prompt lifecycle behavior. Give the sandbox-off warning priority at narrow widths.

## Implementation

- Remove the activity prefix from `pi/agent/extensions/statusbar.ts`.
- Truncate status content to leave room for the activity slot, reset ANSI styling,
  and pad to the right edge before appending activity or idle spaces.
- Omit the slot when it would crowd the sandbox-off warning.
- Extend footer regression tests for right-edge placement, stable columns across
  widths 0–180 and activity transitions, and sandbox-off warning priority.
- Preserve all pre-existing edits; do not deploy or modify runtime instructions.

## Evidence

- Red: the alignment regression failed because the old idle row did not extend
  to the right edge (63 columns instead of 180).
- Green: `npm --prefix pi run check:ui` passed all 42 checks, including installed
  runtime tests in both extension load orders.
- Full `npm --prefix pi run check` must run from an ordinary host terminal per
  repository instructions. Installation/deployment was not run in the harness.

Include this plan in the same eventual commit as the implementation and tests.
