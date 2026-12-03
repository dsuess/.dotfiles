# Pi Configuration Development

Repository-wide rules are in `../AGENTS.md`. `agent/AGENTS.md` is Pi's runtime system prompt; do not modify it unless the user requests a prompt change.

## Deployment

- `agent/` is stowed to `~/.pi/agent`, and `sandbox/` to `~/.pi/sandbox`.
- Deploy only with `./install.sh config`.
- Preserve unrelated runtime-written settings in `agent/settings.json`.

## SRT tool-routing invariants

- Suppress native child tools only when SRT routing is active. Routed children must remain fail-closed, including when the parent selects `/sandbox off`.
- Pi, provider authentication, extension UI, and known non-core adapters stay on the host. Normal launches start sandboxed. On normal launches, the seven core tools and user Bash use per-operation SRT unless the user explicitly selects conversation-local `/sandbox off`.
- Normal execution admission fails closed; session startup schedules asynchronous controller preparation after yielding to the UI. Missing SRT package, verified patch, controller, policy, sidecar inventory, or routing handshake must leave native core tools disabled and block execution until validated readiness.
- `pi --yolo` is the explicit host-native bypass: it must skip background SRT initialization and routing, retain Pi's native built-ins, and warn on stderr. The launcher starts every normal Pi process with native built-ins disabled and the routing extension activates required replacements only after core provenance and readiness checks. Admit known host adapters by name without manual package provenance checks. Missing host adapters must not block startup.
- A root Pi client owns the canonical-workspace controller lease. Reloaded and child clients attach through opaque capabilities; they cannot start or release a controller.
- While sandboxed, tool commands receive only the private Docker broker endpoint. Do not expose host Docker sockets, Docker Sandboxes control variables, SSH agents, credential stores, or controller state through grants. Explicit off mode uses ordinary host-user access, environment values, and Docker configuration. Never add a filesystem-only host Docker exception.
- Keep the controller sandbox-only. Bind effective grant snapshots to individual clients, not shared leases. A saved grant edit updates the current client and future clients. Other active clients retain their snapshots until explicit `/sandbox reload`. Do not include saved configuration bytes in controller replacement identity or use global SRT policy updates for client-local changes.
- `/sandbox` provides explicit user controls through a menu and subcommands. Show only the opposite-mode action in the menu. Keep exact syntax and behavior consistent with `sandbox/README.md`. Do not expose mode or grant changes as model tools or shell endpoints. Keep status available without dialogs. Cancellation must not change state. Reject unsupported non-interactive mutations explicitly.
- Require idle operation boundaries for mode and grant changes. Validate the effective policy and controller readiness before enabling sandboxing. If re-enabling fails, block core execution rather than continue silently on the host. If save succeeds but activation fails, report the mismatch and block sandboxed operations until successful refresh.
- Preserve off mode and the effective snapshot across Pi `/reload` in the same process and conversation. Reset sandbox mode on `/new`, `/resume`, `/fork`, and restart, except explicit `--yolo` launches. Replacement conversations load saved defaults. Child agents must not inherit off authority. Keep the planning mutation guard independent of sandbox mode.
- After `/sandbox off`, display an immediate host-access warning and one persistent red `● sandbox: off — host access` indicator in the sandbox footer segment without another confirmation dialog. Controller health updates must not erase the indicator. Re-enabling affects future operations only. It cannot undo host effects or stop escaped background processes.
- Saved filesystem grants retain the versioned `filesystem.readOnly` and `filesystem.readWrite` schema in `sandbox/config.json`. Write atomically through the resolved Stow target. Preserve deployment symlinks. Retain edits in git. Serialize edits. Reject stale revisions.
- Validate grants as safe existing regular files or directories; reject special targets and SRT pattern characters in lexical and canonical paths. Retain and revalidate target type in effective snapshots. Bound both lexical Stow/symlink paths and canonical targets. Preserve credential/runtime exclusions for every alias, even for workspace matches. Allow safe grants to overlap the workspace and compose their authority additively; read-only grants never reduce workspace writes or gain writes outside the workspace. Allow identical canonical saved targets and combine their effective authority during policy composition. Reject non-identical parent/child overlaps between saved grants. Keep saved snapshots lossless for symlink-retarget validation. Read-write includes read but never changes OS permissions or privileges. Removal revokes only configured access, not derived workspace or tool access.
- The only SSH private material explicitly readable by sandboxed tools is the configured `~/.ssh/agent/` Git identity. Never expose the user's primary or signing keys or SSH agent socket. This identity is a push-capable credential exception, not a filesystem grant.
- Grants never create Docker mounts, PATH entries, generated-HOME contents, or forwarded environment access. Do not claim automatic once/session permission prompts work without a production broker lifecycle. Use `pi-sbx` for persistent Docker management, not `/sandbox`.
- Pi SRT routing must not add proxy-side credential masking or token substitution. Forward tool-environment secrets directly. Keep sandboxed credential files and control sockets denied, apart from reviewed policy exceptions.
- Keep Ketch host-side. Do not add a Ketch broker.
- Keep routed MCP admission separate from host adapters, project trust, and filesystem grants. Admit enabled valid user definitions automatically from Pi’s public agent directory, independently of project trust; project-controlled definitions require saved workspace approval. Both scopes use controller-owned stdio or literal loopback HTTP through the host extension. Bind each definition to canonical source/scope provenance, live configuration authority, and the current policy generation.
- Keep versioned approvals at `~/.pi/routed-mcp/approvals.json`, outside Git and Stow. Store only canonical workspace paths, revision tokens, and normalized launch or endpoint fingerprints. Use private directories, atomic serialized updates, and strict schema checks. Reject unsafe symlink targets. Keep the store denied to sandboxed tools and server descendants, including broad workspaces.
- Read bounded user `mcp.json` independently of trust, allowing Stow aliases with canonical identity revalidation. Read bounded `.pi/mcp.json` only after current-session project trust, retaining strict project symlink rejection. Trusted project launch entries replace same-name user entries; enabled/exposure/toolExposure-only overlays inherit the user launch but require project approval. Disabled project overrides suppress user entries; invalid or unapproved overrides never fall back. Offer the built-in approval dialog once per interactive session. Show launch summaries without secret values and HTTP endpoints with their host authority boundary. Cancellation starts no unapproved process and saves nothing. Read the configuration again before saving approval. Require reapproval for changed launch definitions or new enabled servers, not ordinary source edits.
- Keep `/mcp` status and reconnect behavior with explicit approval status, retry, and revocation commands. Non-interactive clients can use saved approvals but cannot create them. Reject extension registrations, remote HTTP, OAuth, headers, expansions, command substitution, and unsupported fields in both scopes. Project approval-store errors must not revoke independent user authority. `/mcp approve` and `/mcp revoke` affect project authority only; disable/remove user entries in user configuration and reload/reconnect. Invalid admission must not disable core tools.
- Recheck scope-specific authority and launch identity on connection, tool calls, and queued messages. User removal, disabling, material edits, or source retargeting retire stale authority. Retire revoked or stale process groups before further execution. Retire process groups before policy activation and on session replacement. Never replay an ambiguous call. Keep stdio under SRT after `/sandbox off`. HTTP retains eligible host endpoint authority, bound to current controller readiness and client policy. Preserve upstream MCP behavior for `--yolo` and shell CLI dispatch.
- Admit HTTP only at literal `http://127.0.0.1` or `http://[::1]` endpoints. Reject URL credentials, query strings, fragments, DNS aliases, and mixed transport fields. Discard upstream OAuth providers; never forward them. Disable redirects and authentication recovery. Bound requests, messages, streams, and cleanup. Retire on configuration drift, scope-specific revocation, controller loss, policy retirement, reload, replacement, and shutdown. Never replay tool POSTs. HTTP consumes no stdio process slot and cannot receive the Serena planning exception.
- Normalize non-hidden MCP offerings to direct exposure. Honor disabled servers and hidden tools. Add no codemode, discovery, or resources. Keep per-server declarations independent of core tools and other servers. Preserve the shared two-process limit and message limits. Never use host fallback for capacity errors.
- Compose dynamic MCP declarations with the independent planning guard. Block all general MCP tools during planning, regardless of names or server hints. Permit only the four inspection offerings from the original verified project-scoped Serena profile, never a user server named Serena. Require explicit approval for Visonic after migration. Never seed approval from committed paths. Do not restore retired or unrelated definitions during planning exit.
- Use generated runtime paths for MCP and language-server writes, including npm cache. Do not broaden grants or change host installation permissions to satisfy startup prerequisites.
- For launcher or routed-command changes, test the exact documented argument order and the real user-Bash path; model prose is never evidence that a shell command executed.
- Baseline sandbox reads for Stow-managed resources must cover deployed aliases and canonical targets. Resolve reviewed targets before SRT starts. Add regression cases outside the workspace and existing read roots. Do not discover arbitrary symlink targets or grant their protected contents.

## Correction lessons

- Verify sandboxed Git SSH through the SRT controller without requiring a Docker sidecar. Report the separate native Docker gate and its prerequisites independently.

- When a terminal-input listener tracks a custom editor's focus, load it after all editor-replacing extensions. Verify the installed package resolver's actual order and exercise the composed editor; a standalone TUI test cannot establish extension load order.

- Do not make optional host extensions startup prerequisites or maintain manual package provenance manifests for them. Keep core SRT ownership and routed MCP approval checks separate.

- Resolve saved grants and derived workspace authority additively when correcting workspace startup failures; do not request removal of valid shared defaults.
- Keep derived workspace writes independent of saved grant access. Explicit grant edits must replace or remove every canonical match.

## Verification

- Run the narrowest relevant package checks during development.
- Before completing Pi changes, run `npm --prefix pi run check` from an ordinary host terminal. The full gate includes deterministic routing tests and native SRT/Docker checks.

## UI performance checks

- Keep prompt hooks bounded. Preserve safety ordering instead of moving required checks after model execution.
- Keep history scans, context projection, filesystem reads, and subprocesses out of render callbacks.
- Run `npm --prefix pi run check:ui` after changes to prompt hooks or footer rendering.
- Do not increase performance budgets to hide a regression. Use operation counts and isolated local transport fixtures.
- Run UI performance checks only through explicit test commands. Never add session watchers, persistent widgets, or automatic Git hooks.

- Removing a readiness wait changes first-request tool availability. Background initialization must retain required waits and be tested against the installed runtime declaration projection; do not describe zero-wait startup as functionality-preserving.

- Distinguish actual terminal rendering/UI readiness, service preparation, and execution readiness. Deferring every service until Return moves latency rather than removing it. Start sandbox, MCP and Git discovery asynchronously at session startup; retain single-flight execution gates, upstream bounded MCP first-request wait, and fresh per-prompt captures. Sandbox green means sandbox health only, not whole-session readiness.

- Never treat `async`, `void`, a timer, or `setImmediate` as off-thread execution. Startup, MCP declaration bursts, periodic status/authority validation, and submission must not perform blocking filesystem/process work on the TUI thread. Test continuous input and maximum event-loop gaps through actual service work, not only artificially pending promises.

- Test composed extension startup in both load orders. A synchronous composition request before asynchronous provenance preparation is pending, not failed; keep tools disabled until routing readiness validates them, without throwing a false provenance error or blocking the TUI.
