# Shift+Tab sandbox toggle

## Agreed outcome

Shift+Tab directly toggles sandbox mode for this conversation, without a menu.
Reuse the command's idle-only controls, immediate host-access warning, lifecycle
indicator, mode-change notice and validated re-enable behavior. Preserve Ctrl+,
for thinking cycling. Do not alter sandbox authority, persistence or child scope.

## Implementation

- Extract the existing command action object locally so the command and shortcut
  share precisely the same mode action; select the opposite current mode at keypress.
- Register Shift+Tab in the SRT routing extension and report errors consistently.
- Extend test harnesses with shortcut registration and test toggling, busy rejection,
  failed re-enable, warning/indicator/notice behavior, and installed editor dispatch
  for legacy backtab and Kitty Shift+Tab without draft mutation or thinking cycling.
- Add the missing statusbar UI mock method exposed by earlier spinner changes so
  composed status coverage can run. Preserve all unrelated work.
- Document the binding. Include this plan in the implementation's eventual commit.

## Evidence and remaining checks

- Red: new shortcut regression failed because Shift+Tab was not registered.
- Green: targeted routing/command/status checks: 79 passed, 3 skipped because the
  reviewed Visonic checkout is absent; no failures.
- Installed runtime CustomEditor/InteractiveMode shortcut dispatch accepts both
  `ESC [ Z` and Kitty `ESC [ 9 ; 2 u` with the repository's actual keybindings.
- Repository terminal/multiplexer configs contain no Shift+Tab override found in
  inspection. Physical keyboard → terminal → multiplexer → active composed editor
  still needs host confirmation after `/reload`; synthetic dispatch is not proof
  of that full path.
- Full `npm --prefix pi run check` must run in an ordinary host terminal. No
  installation or deployment is performed by this harness.
