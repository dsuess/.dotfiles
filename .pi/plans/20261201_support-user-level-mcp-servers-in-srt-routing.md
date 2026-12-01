# Support user-level MCP servers in SRT routing

## Context

The SRT extension replaces Pi’s built-in session MCP integration using `createMcpExtension`, controller-owned stdio transports, and approval-aware loopback HTTP transports. Its current configuration reader admits only trusted-project `.pi/mcp.json` definitions with saved workspace approval. It deliberately excludes user-level configuration and extension registrations.

The requested change makes enabled, valid definitions in `~/.pi/agent/mcp.json` eligible automatically, without project trust or a workspace approval dialog. The existing Fibery and Slack user definitions use literal loopback HTTP and fit the accepted transport subset. Resolve the user configuration location using Pi’s public `getAgentDir()` API, so configured agent-directory overrides continue to work.

The user explicitly selected restricted transports: literal stdio or unauthenticated literal `http://127.0.0.1` / `http://[::1]` endpoints only. Remote HTTP, OAuth, headers, environment expansion, command substitution, and unsupported fields remain rejected. Automatically admitted does not mean host stdio execution or an exemption from the planning mutation guard.

Existing repository instructions, `CONTEXT.md`, and `pi/sandbox/README.md` describe project-only routed authority and explicitly reject global servers. Those statements must change alongside the implementation. Project approval remains workspace-scoped and distinct from user-configured authority; extension registrations remain excluded.

Preserve controller readiness and policy-generation binding, generated runtime directories, the shared two-process stdio limit, direct exposure for non-hidden offerings, hidden-tool behavior, no-replay guarantees, and existing lifecycle cleanup. No new filesystem grants, approval-store schema, discovery tools, resource tools, or host fallback are needed. Preserve unrelated working-tree changes and do not edit the runtime system prompt.

## Questions & Answers

| Question | Answer |
|---|---|
| Should user-level MCP definitions be fully trusted, or only admitted under the existing restricted transport rules? | Keep restricted transports: skip approval for user definitions, but retain literal stdio and unauthenticated literal-loopback HTTP only. Remote HTTP, OAuth, headers, and expansions remain rejected. |

## Approach

Extend the existing routed admission path rather than adding a parallel MCP manager or transport. Configuration origin determines authorization: user definitions derive authority from their current user configuration; project definitions require current-session project trust and matching saved workspace approval. Both use the same restricted transport validation and execution boundaries.

### Part A — Resolve scoped configuration and authorization
- **Ledger:** {"status":"completed","note":null,"evidence":"Shared restricted normalization and scoped reader implemented, with project-only persistence unchanged. `node --test pi/agent/extensions/srt-tool-routing/workspace-approval.test.mjs`: 24/24 pass, including automatic untrusted/noninteractive user admission, Stow retargeting, precedence/overlays/disabled overrides, unsafe sources/transports, and corrupt-store independence."}

Refactor the restricted configuration reader in `workspace-approval.mjs` so user and project entries share transport validation while retaining explicit source and scope. Supply the runtime agent directory from the extension boundary, with injectable paths for hermetic tests. Keep configuration reads bounded and reject special files. Support ordinary Stow-managed user configuration aliases with a canonical source identity and revalidation; retain the existing stricter project-file symlink rules.

Read user configuration independently of project trust. Read project configuration only after current-session trust. Match upstream precedence: a trusted project launch definition replaces a same-name user definition, while a project entry containing only `enabled`, `exposure`, or `toolExposure` overlays that user definition. Treat an enabled project replacement or overlay as project-controlled authority requiring approval; never silently fall back to the user definition when the selected project entry is invalid or unapproved. Honor disabled entries and reject normalized name collisions.

Keep relative stdio working directories relative to the session workspace, matching Pi’s documented behavior. Preserve the literal-value restrictions and exposure normalization. Do not admit extension registrations.

Compose automatically eligible user entries with matching approved project entries without writing user entries into the workspace approval store. Keep approval dialogs, saved fingerprints, and workspace revocation project-only. A missing or malformed project approval store must not revoke independent valid user authority; report admission problems without disabling core tools or accidentally bypassing project precedence.

Acceptance: isolated reader/admission tests demonstrate automatic user admission in trusted and untrusted workspaces, correct project precedence and overlays, disabled behavior, retained transport rejection, and unchanged project approval persistence.

### Part B — Bind user authority to routed transport lifecycle and status
- **Ledger:** {"status":"completed","note":null,"evidence":"Runtime boundary resolves getAgentDir(); both scopes use existing controller/HTTP transports with live normalized authority validation. Project revoke closes only project transports; user Serena is explicitly excluded from inspection. Explicit reconnect reloads changed definitions because upstream reconnect retains original entries. Narrow approval/routing/HTTP/Serena/extension tests: 109 passed, 5 existing skips, 0 failures; includes real upstream manager user stdio and local HTTP, stale handles, queued sends, mixed-scope revoke, and no replay."}

Integrate the combined admission result with `installReviewedMcp` and the existing `createMcpExtension` configuration hooks. Retain source/scope provenance checks before transport creation and require the controller-owned stdio or existing loopback HTTP transport for both configuration scopes.

Validate each admitted user definition against its live normalized configuration identity on connection, execution, and queued sends. Removal, disabling, source retargeting, or material configuration changes retire stale authority; reconnect must use a fresh currently eligible definition. Preserve policy retirement, controller loss, reload, replacement, shutdown, cleanup deadlines, and no tool-call replay. Workspace approval changes and `/mcp revoke` must retire project transports without revoking unchanged user transports.

Keep all general user MCP tools blocked during planning. Require project provenance as well as the original reviewed launch/profile for the Serena inspection exception, preventing a user server named `serena` from acquiring it.

Update `/mcp` command descriptions, status, and read-only configuration guidance to distinguish user-configured eligibility from project approval. Show source scope without exposing argument or environment values. Explain that `/mcp approve` and `/mcp revoke` operate on project authority, and that user entries are disabled or removed in the user configuration and refreshed through reload/reconnect. Preserve existing manager ownership and host-adapter independence.

Acceptance: integration tests connect user stdio and loopback HTTP without approval, keep mixed-scope servers independent, retire stale user definitions, preserve user connections on project revocation, and enforce planning and controller boundaries.

### Part C — Document and verify the expanded authority boundary
- **Ledger:** {"status":"blocked","note":"Implementation, documentation, targeted tests, and native SRT verification are complete; the full Pi gate is blocked by unrelated command-palette overlay-cleanup failures and Docker Sandboxes preflight prerequisites.","evidence":"Updated CONTEXT.md, pi/AGENTS.md, pi/sandbox/README.md and native user-scope coverage. Narrow MCP suite: 109 passed/5 skipped/0 failed. After the gate-specified dependency install, `npm --prefix pi/sandbox test`: 265 passed/6 skipped/0 failed. Native MCP: 3/3 passed (project and user capacity/lifecycle plus adversarial user descendants); remaining native SRT tests: 5/5 passed; native archive isolation: 1/1 passed. ask-user-question: 598 tests passed and typecheck passed. `npm --prefix pi run check` serial retry passed UI performance and earlier stages but stopped at three command-palette/input.test.mjs failures in installed Pi removeOverlay (`undefined.delete`). `npm --prefix pi/sandbox run test:native` preflight stopped at Pi-app Docker Sandboxes diagnose: Authentication not signed in, Global network policy not initialized; native SRT tests were therefore also run directly and passed. git diff --check and changed-module syntax checks pass. Logs: /tmp/pi-full-check-serial.log, /tmp/pi-sandbox-tests-final.log, /tmp/pi-native-tests.log, /tmp/pi-native-mcp.log, /tmp/pi-native-rest.log. Unrelated working-tree files preserved; runtime system prompt untouched; no deployment or implementation commit performed."}

Update the existing glossary in `CONTEXT.md` to distinguish user-configured routed authority from saved project approval, keeping implementation details out of the glossary. Update `pi/AGENTS.md` and the routed MCP sections of `pi/sandbox/README.md` to replace project-only/global-rejection statements with the scoped rules, precedence, supported subset, status meanings, revocation semantics, and unchanged sandbox boundaries. Do not create a separate ADR for this reversible extension of the existing design.

Add regression coverage to the existing approval, routing, and extension harnesses with isolated user configuration directories; tests must not read personal servers or launch them implicitly. Reuse local HTTP fixtures and controller mocks, plus native SRT coverage for real process confinement. Review the final diff for unrelated changes and keep the integrated plan document with any implementation commit, as required by the repository.

Acceptance: documentation agrees with behavior, targeted tests and the full Pi verification gate pass, or any unavailable native prerequisite is reported precisely rather than represented as verified.

## Critical Files

- `pi/agent/extensions/srt-tool-routing/workspace-approval.mjs`: restricted configuration normalization, source identity, scoped admission, and existing workspace approval persistence.
- `pi/agent/extensions/srt-tool-routing/routed-mcp.mjs`: manager integration, transport provenance, dynamic declarations, planning checks, and MCP commands.
- `pi/agent/extensions/srt-tool-routing/index.ts`: public Pi agent-directory resolution and runtime integration boundary.
- Existing approval/routing/extension tests: hermetic configuration fixtures and regression evidence across scope and lifecycle transitions.
- `CONTEXT.md`, `pi/AGENTS.md`, and `pi/sandbox/README.md`: authority terminology, development invariants, and user-visible operation.

## Verification

New-feature scenarios:

- User-only stdio and loopback HTTP work without prompts or approval-store writes, including noninteractive and untrusted-project sessions.
- Both ordinary and Stow-linked user configuration paths resolve safely; missing, malformed, oversized, or special-file configuration produces bounded diagnostics and no unauthorized connection.
- Trusted project replacements and enable/exposure-only overlays follow upstream merge semantics but require project approval; untrusted project files are not opened. Disabled overrides suppress user servers without launching them.
- A user server remains usable when unrelated project approval is absent, malformed, rejected, or revoked. A project override never falls back to unapproved user authority.
- Config removal, disabling, changes, and symlink retargeting invalidate old user tool handles and queued messages. Fresh reconnect uses only the current identity and never replays calls.
- User HTTP receives no OAuth provider or credential headers; remote URLs, expansions, substitutions, mixed transports, and unsupported fields remain rejected.

Regression checks:

- Existing project approval fingerprints, private store safety, confirmation rereads, revocation, canonical workspace scope, and CLI/`--yolo` behavior remain intact.
- Mixed user/project servers preserve core tools and one another’s declarations; total stdio capacity stays two and HTTP consumes no process slot.
- Planning blocks general user tools and user Serena impersonation. Only the original verified project profile retains its inspection exception.
- `/sandbox off` does not host-launch MCP stdio. Controller loss, policy changes, reload, and session replacement retire affected authority with no replay.

Run the narrow approval, routed-MCP, HTTP, Serena, and extension tests during development, followed by `npm --prefix pi run check` from the host terminal. The full gate includes deterministic, UI, and native SRT/Docker checks; report missing prerequisites separately. Use a local fixture for connection smoke tests rather than invoking real Fibery or Slack operations. No deployment is required for verification; any requested deployment must use the repository’s Stow installer.

<!-- pi-plan-mode:progress:start -->
## Part Progress

- ☑ Resolve scoped configuration and authorization
- ☑ Bind user authority to routed transport lifecycle and status
- ⛔ Document and verify the expanded authority boundary
<!-- pi-plan-mode:progress:end -->
