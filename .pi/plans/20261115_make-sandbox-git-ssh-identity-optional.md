# Make the sandbox Git SSH identity optional inside the git block

## Context

The uncommitted `pi/sandbox/config.json` edit changes `"git": { "sshIdentityFile": "~/.ssh/agent/id_ed25519" }` to `"git": {}`. The controller then exits with code 1 during startup. `controller-error.log` reports `sandbox Git configuration has an invalid shape` from `exactKeys` in `resolveGitSshIdentity` (`pi/sandbox/filesystem-grants.mjs`). The client only reports `controller did not publish ready state`.

Today, "optional" only means that the whole `git` key may be absent. If `git` is present, it must contain exactly `sshIdentityFile`. The same rule appears in two places:

- `resolveGitSshIdentity` in `filesystem-grants.mjs` validates saved config. `validateFilesystemConfiguration`, `ClientPolicies.compose/capture/activate` in `client-policy.mjs`, and controller startup use it.
- `validateRequest` for `policy.prepare` in `pi/sandbox/protocol.mjs` validates the RPC copy of the config.

Tests currently treat `git: {}` as invalid: `test-filesystem-grant-validation.mjs` ("configured Git identity requires…") and `test-client-policy.mjs` ("policy RPCs are bounded…").

Downstream code already handles a missing identity. `resolveGitSshIdentity` returns `null` when `git` is absent. `buildSrtPolicy` sets `gitSshCommand = null` when there is no identity, and the stale-identity comparisons compare `null` with `null`. Only the shape checks need to change.

Simpler alternative (noted, not chosen): delete the `git` key from `config.json` instead. That already works with no code change. The user asked for the key to be optional, so the plan relaxes the schema. A present `git` object may now omit `sshIdentityFile`.

Out of scope: the controller's `stdio: "ignore"` hides startup errors. Making errors visible is a separate diagnostics change.

## Approach

Treat `sshIdentityFile` as an optional field of the `git` object. `git: {}` means "no identity", the same as an absent `git` key. Unknown keys under `git` still fail validation. When `sshIdentityFile` is present, all existing identity checks stay the same: it must be directly in `~/.ssh/agent`, have no `s.` prefix, be a private regular file, and pass the canonical-path checks.

### Part A — Accept an empty git object in saved-config and RPC validation
- **Ledger:** {"status":"completed","note":null,"evidence":"filesystem-grants.mjs and protocol.mjs accept git:{}; README updated; full suite 114 pass, 0 fail."}

- In `resolveGitSshIdentity`, require `config.git` to be a plain object whose keys are a subset of `["sshIdentityFile"]`. Return `null` when `sshIdentityFile` is absent. Keep the existing error message for bad shapes (non-object, array, null, extra keys). Make the smallest change, either a subset check next to `exactKeys` or an inline check. Do not change `exactKeys` semantics for other callers.
- In `protocol.mjs` `policy.prepare`, keep `exactKeys(git, new Set(["sshIdentityFile"]))` because it already rejects only unknown keys. Run the `string(...)` check only when `sshIdentityFile` is present. First confirm that `exactKeys` in protocol.mjs allows missing keys. Its use with optional `git` on `params.config` suggests that it does.
- Update the README sentences around "optional `git.sshIdentityFile`" (security bullet and "Saved grants and effective policy" schema paragraph). They should say that `git` and `git.sshIdentityFile` are both optional and that an empty `git` object configures no identity.
- Leave the user's `config.json` edit (`"git": {}`) as is. With the code change, it becomes valid.

Acceptance: the controller starts with `"git": {}`, and the effective policy has `gitSshCommand === null`. A configured identity still produces the strict-host-key SSH command. Invalid shapes and bad identity paths are still rejected.

### Part B — Update and extend tests
- **Ledger:** {"status":"completed","note":null,"evidence":"Tests written first: 2 failed before Part A, pass after. Lifecycle Git-identity test now skips when saved config has no identity."}

- `test-filesystem-grant-validation.mjs`: replace `assert.throws(... config({}) ...)` with an assertion that `config({})` validates (returns `[]`). Keep the `extra: true` rejection. Add `config(null)` and an array as still-rejected shapes if they are not already covered.
- `test-client-policy.mjs`: remove `{}` from the rejected `git` list and assert that `git: {}` passes `validateRequest`. Keep the rejections for `{ sshIdentityFile: "key", extra: true }` and `null`. Where the existing fixture builds a policy from saved config, add or extend a case showing that saved `git: {}` yields `gitSshCommand === null`.
- Write these test changes first and confirm that they fail before applying Part A (red/green).

## Verification

- New behavior: `node --test pi/sandbox/test-filesystem-grant-validation.mjs pi/sandbox/test-client-policy.mjs` passes. The new `git: {}` cases fail before Part A and pass after it.
- Regression: run the full sandbox suite (`node --test pi/sandbox/test-*.mjs`), including `test-filesystem-configuration.mjs` (grant edits preserve the Git identity) and `test-controller-lifecycle.mjs`. All tests must pass.
- Smoke: with the working-tree `config.json` (`"git": {}`), start a fresh Pi sandboxed session. The controller must publish ready state, no new `controller-error.log` must appear under `/tmp/pi-srt-501/c/*/`, and a Bash tool call must succeed. If the sandbox prevents the smoke test from running inside this session, report it as unverified for the user to run from a host terminal.
- Failure signal: if `validateFilesystemConfiguration` still throws "invalid shape" for `{}`, or Git over SSH unexpectedly receives an `-i` identity when none is configured, then a check was missed.

<!-- pi-plan-mode:progress:start -->
## Part Progress

- ☑ Accept an empty git object in saved-config and RPC validation
- ☑ Update and extend tests
<!-- pi-plan-mode:progress:end -->
