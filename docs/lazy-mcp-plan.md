# Lazy routed MCP loading

## Agreed outcome

Normal sandbox-routed Pi sessions read MCP metadata at startup but do not connect
servers or enumerate tools. A small `mcp_connect({server})` tool connects only the
named eligible server and dynamically declares its non-hidden tools for the next
model request. Connections are reused for the session. Fibery and Slack skills
load their own server when needed; `mcp_list` remains metadata-only.

Authority is unchanged: no implicit project approval, enabling disabled entries,
arbitrary endpoints, host fallback, additional transports, or child MCP authority.
`--yolo` and shell MCP commands retain upstream behavior. No idle eviction or
per-tool deferred search is added.

## Implementation and acceptance coverage

1. Keep the upstream manager initially empty; admit selected configurations via
   its dynamic registration boundary. Add a provenance-bound loader, single-flight
   connection handling, bounded errors, and explicit reconnect support. Startup,
   ordinary prompts, status, and approval must not select servers. Revalidate
   configuration/approval on loading and calls; retain retirement and hidden tools.
2. Add portable Fibery/Slack skills under `agents/skills`, using the loader when
   available and existing tools in clients without it. Document lazy behavior and
   update repository-specific MCP invariants (not the runtime system prompt).
3. Test no startup connections, one-server selection, reuse, independent servers,
   failures/retry, disabled/unapproved/changed configuration, shutdown and dynamic
   next-turn declarations against the installed upstream manager. Run routed
   tests and UI checks; full native gate requires an ordinary host terminal.

## Scope and verification

Implementation stays in the coordinator: manager selection, authority, tool
admission, and lifecycle are tightly coupled. Preserve unrelated working changes.
Do not install/deploy from the sandbox. Commit this plan with implementation.

## Verification results

- Reproduced eager startup with a failing no-connections regression before editing.
- Final targeted routing/inventory/child/launcher selection: 212 passed, 4 skipped
  (optional machine-specific fixtures), no failures. Final narrow rerun after
  removing the redundant prompt initialization call: 74 passed, 3 skipped.
- `npm --prefix pi run check:ui`: 42 passed, including installed-runtime next-turn
  declaration projection and real editor input during an explicit 200-tool load.
- Loader tests cover reuse/concurrent selection, independent servers, disabled,
  unsupported/unapproved entries, live drift, capacity, failure/retry, empty tool
  lists, timeout, cancellation, shutdown, policy retirement, and child/provenance
  rejection. Admission is refreshed before the loader returns, not by a later timer.
- Pi's installed skill loader discovers Fibery and Slack without diagnostics.
- `git diff --check`: clean.
- Broad `npm --prefix pi/sandbox test` is not green in this session: native
  controller-directory and Unix-socket operations hit sandbox EPERM. The unrelated
  existing statusbar changes also cause `status-composed.test.mjs` to fail because
  its UI mock lacks `setWorkingVisible`; those files were not repaired here.
- Full `npm --prefix pi run check` remains a host-terminal gate. No installation,
  real Fibery/Slack connection, native acceptance, or physical-terminal deployment
  verification was performed. Run the full gate and `./install.sh config` from an
  ordinary host terminal, then reload/start Pi to discover the skills and loader.

Only the MCP-related hunks in the already-modified UI runtime test are included
with this work; the unrelated statusbar implementation and tests remain untouched.
