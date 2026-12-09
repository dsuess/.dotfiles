# Large-checkout baseline, visible failures and reliable live runs

## Goal
A spec run starts and finishes in a checkout whose per-path inventory exceeds the graph's 2 MB state limit (e.g. 30k+ files), and an automatic run that fails is reported in chat.

## Scenarios
1. Given a checkout with more than 30,000 files, when a run starts, then graph state holds only the baseline's `index`, `head` and `fingerprint`; the per-path map is saved under `~/.pi/private-spec-runs/baselines/<fingerprint>.json` and reloaded on recovery.
2. Given an accepted draft from the automatic path, when the workflow throws, then a displayed `Spec run failed: <error>` message is posted instead of only an extension error.
3. Given a draft in a fence of four or more backticks (needed around a nested `mermaid` fence), when the turn settles, then it opens for acceptance like a three-backtick draft; a mismatched closing fence is ignored.
4. Given an agreed proof, the verifier runs it as its own bash call exactly as agreed, so its observation can cite that executed command. Drafted proofs are single commands that exit 0 only when the scenario holds, are run against the current code first, and avoid `diff` on pipes.

Proof: `node --test pi/spec-driven-development/candidate.test.mjs pi/spec-driven-development/viewer.test.mjs` (the new tests fail before the fix), and `python3 pi/spec-driven-development/test-live.py /opt/homebrew/bin/pi --unrouted --large --automatic` (fails before the fix with `Graph state is … bytes; maxStateBytes is 2097152`). Before scenarios 3–4, 4 of 14 live runs hung or ended unverified; afterwards 14 of 14 routed, unrouted-large, explicit-command and `--inject-defect` runs were verified.

## Unchanged
Graph roles, recovery validation, verifier changed-path reporting, and the `/drive-with-spec` command path.

## Out of scope
Raising `maxStateBytes`; relaxing the exact-command observation rule; widening SRT writes to `/private/tmp`, where Apple `diff` hardcodes its temporary file for pipe inputs.
