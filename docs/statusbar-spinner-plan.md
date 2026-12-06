# Stable statusbar spinner slot

## Agreed outcome

Reserve the existing three-column activity prefix when idle. The spinner remains
visible only during activity; all statusbar segments keep their columns when it
appears or disappears. Keep the single-row layout, animation lifecycle, and narrow
sandbox-off warning unchanged.

## Implementation

- Render three spaces instead of omitting the inactive spinner prefix in
  `pi/agent/extensions/statusbar.ts`.
- Add a regression comparing idle, active animation frames, blocking prompts and
  settled output across widths 0–180 after replacing the spinner with a space.
- Check the same alignment transition in the installed interactive runtime in
  both extension load orders, including sandbox-off warning fallback.

## Verification

- Baseline: existing 13 footer tests passed.
- Red: the new spinner-slot regression failed on the missing idle prefix.
- Green: `npm --prefix pi run check:ui` passed all 42 tests, including the
  installed interactive runtime checks in both load orders and widths 0–180.
- Full `npm --prefix pi run check` requires an ordinary host terminal per
  repository instructions; do not run installation or deployment in the harness.

Preserve all pre-existing statusbar and test edits; no unrelated changes or
runtime system-prompt edits belong to this fix.
