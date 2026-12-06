# Qualification tests only

From the feature worktree (not the deployed checkout), with the native Pi 1.7 executable:

```sh
npm ci --prefix pi/agent/extensions/pi-spec-driven-development --ignore-scripts
npm ci --prefix pi/sandbox --ignore-scripts
node pi/sandbox/apply-srt-workspace-write-patch.mjs
python3 pi/spec-driven-development/test-profile.py /opt/homebrew/bin/pi
node --test pi/spec-driven-development/*.test.mjs pi/agent/extensions/subagent/test/runtime.test.mjs
node pi/spec-driven-development/test-roles.mjs /opt/homebrew/bin/pi
```

The RPC discovery test explicitly loads the worktree extension in a temporary profile. The role test uses the real graph engine, a loopback scripted provider, five real Pi child invocations, a separate checkout, private role sessions, and the candidate SRT controller with empty saved grants. Neither test uses your normal agent directory or model credentials. The test profile flag is required to register `/drive-with-spec`. Do not add it to your normal environment. No installer is needed.

### Opt-in live qualification (uses gateway credits)

```sh
python3 pi/spec-driven-development/test-live.py /opt/homebrew/bin/pi
python3 pi/spec-driven-development/test-live.py /opt/homebrew/bin/pi --inject-defect
```

The test drives `/drive-with-spec` through the real RPC parent with the Sol/Terra/Opus routes in `test-models.json`. It accepts only the fixture spec, checks the phase sequence and final report, then independently runs both CLI examples and inspects the Git diff. `--inject-defect` reintroduces the original bug after the first worker exits; it requires rejection, one repair, and a new verifier pass. Only the `harness token` hook gets the original HOME; the parent, children, controller, sessions, settings and repository use temporary directories. No credential values are written into the test profile. The test reads the existing `litellm` provider endpoint and model metadata.

Add `--restart --inject-defect` to kill the actual RPC parent at a confirmed step boundary, reopen the same saved Pi session, and exercise the remaining verification and repair. The test waits for the native checkpoint lease to expire; it never steals a live lease. `recovery.test.mjs` also kills separate coordinator processes during an uncertain write and changes the checkout while paused. Neither case may launch another child.

To resume after a crash in the qualification profile: reopen the same Pi conversation and run `/drive-with-spec` with no arguments. Pi must already have saved a real conversation before the first launch. A pending operation, different model binding, or changed checkout is a stop, not a retry. No separate audit database is used. Use `--automatic` for the natural-language path (no command): the parent must read the skill, present a draft for exact acceptance, and finish the workflow. The dirty checkout fixture preserves staged, unstaged and untracked user work. A claimed observation must cite an actual verifier command; semantic coverage of the accepted spec still requires reviewer judgment. A passing fixture does not establish live behavior for arbitrary repositories.
