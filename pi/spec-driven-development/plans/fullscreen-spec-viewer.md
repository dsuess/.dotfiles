# Fullscreen spec viewer with Mermaid diagrams

## Goal
You review specs, refinement questions and run reports in a fullscreen Pi viewer that shows formatted text and rendered Mermaid diagrams. You can edit the spec in the viewer or in nvim before accepting it.

## Scenarios
1. Given a model draft with a valid `mermaid` flowchart, when the turn settles, then a fullscreen viewer shows the formatted spec with box-drawing art. Enter accepts; Esc rejects.
2. Given the open viewer, Ctrl+G opens `externalEditor`/`$VISUAL`/`$EDITOR` and shows the edited text again; `e` opens Pi's built-in editor. Only the edited text can be accepted.
3. Given a model draft whose Mermaid block fails to render or is wider than the terminal, no viewer opens; the model receives the errors and rewrites, up to 2 times, then the failure is reported in chat.
4. Given a spec I edited with an invalid diagram, Enter is blocked and the error is shown.
5. The final run report is posted to chat as before and also opened in the viewer.

Proof: `node --test pi/spec-driven-development/viewer.test.mjs`, plus a rendering check through pi-tui's `TuiAltScreen` overlay.

## Unchanged
Explicit acceptance, single-amendment refinement, recovery through `/drive-with-spec`, and the RPC/non-TUI confirm dialogs.

## Out of scope
Image/SVG output, other Mermaid diagram types, saving specs to files, and graph or role changes.

## Decisions
- Renderer: `beautiful-mermaid` 1.1.3 ASCII output. Its parser silently drops unknown lines, so the viewer checks every line itself.
- Spec format: light Given/When/Then with a runnable proof for each scenario, based on Kiro, GitHub spec-kit and the "verifiable specs" guidance. It avoids spec-kit's full template.
