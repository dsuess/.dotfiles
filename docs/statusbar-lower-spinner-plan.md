# Lower-looking spinner glyphs

## Agreed outcome

Keep the spinner in its current right-aligned terminal cell, but lower its dots
visually. Do not add a row or change layout, timing, or lifecycle behavior.

## Implementation

- Replace the ten upper-three-row Braille frames with the same dot patterns
  shifted down one Braille row (dots 1/2/3 → 2/3/7 and 4/5/6 → 5/6/8).
- Update frame assertions and add a regression checking ten distinct one-column
  frames with the top dot row empty.
- Preserve unrelated existing edits. Include this plan with the eventual commit.

## Verification

- Red: the new regression rejected the old initial glyph `⠋`.
- Run `npm --prefix pi run check:ui` for footer and installed-runtime coverage.
- Full `npm --prefix pi run check` is restricted to an ordinary host terminal.
- Actual font appearance needs user confirmation after `/reload`; terminal cells
  provide no pixel-level vertical positioning.
