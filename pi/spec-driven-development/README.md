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

`test-models.json` contains the intended **live** model assignments; the scripted test does not impersonate them. Authentication through the configured token helper has not succeeded under the isolated HOME. These tests do not yet prove parent-process crash recovery, post-refinement re-entry or the quality of a live model verdict.
