# Silent successful sandbox toggles

## Agreed outcome

Successful Shift+Tab and `/sandbox on|off` switches update only the statusbar.
Remove conversation mode notices and notification popups. Preserve errors,
explicit status output, idle gates, validation and the red host-access indicator.
The same silence applies to mode actions selected from the sandbox menu.

## Implementation

- Make the shared mode action return no message; command and shortcut await it
  without success reporting. Continue publishing lifecycle state in `finally`.
- Delete the conversation notice and obsolete popup-warning constant.
- Update tests and sandbox documentation without touching unrelated edits.
- Include this plan in the same eventual commit as its implementation.

## Verification

- Red: regressions failed on existing mode notifications, conversation messages,
  and unconditional command success reporting.
- Green: routing, command UI, sandbox status and composed footer tests: 79 passed,
  3 skipped because the reviewed Visonic checkout is unavailable.
- Errors and failed re-enable indicators remain tested; actual mode notices no
  longer enter the conversation. Diff whitespace check passes.
- Full `npm --prefix pi run check` remains an ordinary-host-terminal requirement.
  Reload and physically confirm toggles are silent in the user's terminal.

## Proposed lesson (not applied to agent instructions)

For frequent UI toggles with a persistent status indicator, avoid duplicating
successful state changes into notifications or model-visible conversation notices
unless that additional output is explicitly requested.
