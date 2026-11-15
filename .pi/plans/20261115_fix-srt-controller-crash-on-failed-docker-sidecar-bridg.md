# Keep the SRT controller alive when a private Docker bridge fails

## Context

**What happened in session `01a1dd47…`.** Pi itself did not crash. The per-workspace SRT controller did:

- At 03:40:38Z the model ran one Bash call that ended with `docker info`. The tool result was `controller transport unavailable: peer closed`.
- Because routing fails closed, the routing extension removed every tool (`toolsRemoved` system entry). The model then produced an empty reply and the turn ended, so Pi looked dead.
- The user restarted with `pi --session …` (new controller at 14:41:07 local, generation 1) and typed "continue".

**Root cause, from code and logs.**

1. Inside the sandbox, `docker` talks to the controller's private broker socket. `WorkspaceDockerSidecar.bridge()` in `pi/sandbox/docker-sidecar.mjs` first awaits `ensure()`, which lazily runs `preflightPiApp()` and sidecar inspect/create through `sbx`.
2. `ensure()` currently fails. `sbx --app-name pi-srt diagnose --json` reports "daemon requires auth", and the unified log at 14:40:38 shows `sbx` launched and then keychain lookups for `com.docker.sandboxes-auth` failing. This workspace has no `sidecar.json`, so the sidecar has never been created successfully.
3. The `catch` in `bridge()` calls `client.destroy(error)`. No `'error'` listener is attached to `client` on that path because listeners are attached only after `ensure()` succeeds. `destroy(err)` emits `'error'` on the socket. With no listener, that error becomes an `uncaughtException`, and the controller handler in `controller.mjs` responds with `recordFatal` → `process.exit(1)`. A local Node reproduction confirmed that this exact pattern triggers `uncaughtException`.
4. Evidence is also lost: `controller.mjs` deletes `controller-error.log` on startup, so the restart wiped the fatal stack.

**Why it happens "every now and then".** Any Docker client call in a sandboxed session crashes the whole controller while the sidecar cannot be ensured. `docker info`, `docker compose …`, and `dev-preflight.sh docker` all count. Earlier sessions show the same `peer closed` result after `docker compose` and `dev-preflight.sh docker` calls (2026-09-20, 2026-10-06). Other `peer closed` cases in `.dotfiles` sessions happened during controller development and are not related to this bug.

**Two separate problems.**
- *Operational:* the dedicated `pi-srt` sbx app is unauthenticated. The user must run `sbx --app-name pi-srt login` from an ordinary host terminal, as documented in `pi/sandbox/README.md`. This is not a code change, and the plan does not run it.
- *Defect:* a failed Docker dial must fail only that connection. The controller and every other tool must keep working. This is consistent with the existing invariant that a sidecar failure must not disable core tools.

**Scope.** Fix the crash only. Preserving `controller-error.log` across restarts would help diagnosis, but it is a separate change and is left out to keep the fix surgical.

## Approach

Make every failure in `bridge()` local to the connection. Attach error handling to the accepted client socket before any await. Also guard the bridge's pipe endpoints, so stream errors such as EPIPE on `child.stdin` after the `sbx exec` child exits, or write errors on `client`, cannot become uncaught events. Keep the existing behavior: the Docker CLI connection is closed on failure, and `ensure()` resets `this.ready` so a later call can retry after login.

### Part A — Make Docker bridge failures connection-local and cover them with a regression test
- **Ledger:** {"status":"completed","note":null,"evidence":"Added early client 'error' listener and pipe-endpoint error handlers in bridge(); new regression test fails on old code (pass 3/fail 1) and passes with fix (4/0). npm --prefix pi/sandbox test: 250 pass, 1 unrelated fail (host-adapters.test.mjs missing node_modules module)."}

- In `WorkspaceDockerSidecar.bridge()` (`pi/sandbox/docker-sidecar.mjs`), register an `'error'` handler on `client` at the start, before `await this.ensure()`. A failed `ensure()` or spawn then destroys only that socket. Keep `client.destroy(error)` in the catch block, which is safe once a listener exists. Keep the existing `terminate` behavior on the success path. A persistent `on` listener is fine; `once` alone would leave a second error unhandled.
- Add `'error'` handlers on `child.stdin` and `child.stdout` (and on `client` as a pipe destination), so a peer exiting mid-stream tears down that bridge only. Cleanup must still remove the bridge from `this.bridges` exactly once.
- Do not change `ensure()`, preflight, sidecar validation, broker socket permissions, or the controller's global fatal handlers. Those handlers are still correct for real invariant violations.
- Add a regression test to `pi/sandbox/test-docker-sidecar.mjs`:
  - Construct `WorkspaceDockerSidecar` with an injected `preflight` that rejects, for example with "Pi app is not authenticated".
  - Start the broker in the fixture's private directories and connect a client to its socket.
  - Assert that the client observes close or error, that no `uncaughtException` fires in the test process, and that a second connection is accepted and handled the same way.
  - Assert that `activeBridgeCount()` stays 0.
- Acceptance: the new test fails on the current code because the uncaught socket error fails the test, and passes after the fix. The existing sidecar tests still pass.

## Critical Files

- `pi/sandbox/docker-sidecar.mjs` — broker `bridge()`, where the unhandled socket error comes from. This is the only behavior change.
- `pi/sandbox/test-docker-sidecar.mjs` — regression coverage for a failed ensure and repeated connections.
- `pi/sandbox/controller.mjs` — read-only reference. Its `uncaughtException` handler is why a stray socket error kills the controller.

## Verification

- **Regression (new):** run the narrow sidecar test (`node --test pi/sandbox/test-docker-sidecar.mjs`). The failing-ensure case must pass without an uncaught exception and must accept a second connection.
- **Existing suite:** `npm --prefix pi/sandbox test` passes.
- **Full gate:** run `npm --prefix pi run check` from an ordinary host terminal, as `pi/AGENTS.md` requires. It needs native SRT/Docker, so it cannot run in this sandbox.
- **Manual canary:** deploy with `./install.sh config` from a host terminal. While `pi-srt` is still unauthenticated, ask Pi in a sandboxed session to run `docker info`, then `ls`.
  - Success: `docker info` fails with a connection error, and `ls` still works without restarting Pi.
  - Failure signal: `controller transport unavailable: peer closed`.
- **Operational follow-up (user, host terminal):** run `sbx --app-name pi-srt login`, then `docker info` from Pi. It should create the sidecar and write `sidecar.json` under the workspace's controller runtime root.

<!-- pi-plan-mode:progress:start -->
## Part Progress

- ☑ Make Docker bridge failures connection-local and cover them with a regression test
<!-- pi-plan-mode:progress:end -->
