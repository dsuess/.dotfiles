# Add Graphite stack reviews with tuicr

## Context

Add `bin/graphite-review`, a command that accepts a Graphite stack URL and reviews its open PRs through one tuicr commit-range session. The command discovers a Git repository from the current directory or its parents, including a bare repository. Each supported PR contains exactly one commit. The stack must form one linear ancestry chain.

The repository deploys `bin/` through GNU Stow. New executables must deploy through `./install.sh config`, never through manual symlinks or copies. Existing unrelated working changes must remain untouched. The saved plan document belongs in the same eventual commit as the implementation.

Terminology: a **stack** is Graphite's ordered branch relationship, a **review snapshot** records its PRs and commit SHAs, and an **approval marker** is newly authored feedback containing only `LGTM` on a commit-message entry. A branch, commit, and PR are different objects. This command supports their one-to-one relationship rather than assuming it universally.

The root `CONTEXT.md` describes Pi sandbox authority, not code review. Add a separate review glossary without changing that existing domain document.

Research established these constraints:

- Installed versions are tuicr 0.28.0 and Graphite 1.8.6. tuicr supports a commit range and individual-commit navigation, but native `:submit` only works in PR mode. The script supplies submission after the range session exits. References: [tuicr CLI](https://raw.githubusercontent.com/agavra/tuicr/v0.28.0/docs/CLI.md) and [submission implementation](https://raw.githubusercontent.com/agavra/tuicr/v0.28.0/src/app/submit.rs).
- tuicr's saved comments contain `commit_id`. Its `review comments` JSON omits this field. Review-level comments and comments authored against multiple selected commits can lack attribution. References: [comment model](https://raw.githubusercontent.com/agavra/tuicr/v0.28.0/src/model/comment.rs), [comments CLI](https://raw.githubusercontent.com/agavra/tuicr/v0.28.0/src/review_cli.rs), and [session model](https://raw.githubusercontent.com/agavra/tuicr/v0.28.0/src/model/review.rs).
- tuicr 0.28.0 displays a synthetic `Commit Message (<short SHA>)` entry for a selected individual commit. These comments need review-body placement, not an inline GitHub file anchor. Reference: [diff loading](https://raw.githubusercontent.com/agavra/tuicr/v0.28.0/src/app/diff_load.rs).
- Graphite supplies `gt get` with `--remote-upstack`, `--no-restack`, and `--no-checkout`. It can update shared branches, including trunk. Branches checked out elsewhere can remain unrefreshed. References: [command reference](https://graphite.com/docs/command-reference) and [worktree behavior](https://graphite.com/docs/multiple-worktrees).
- Graphite's current local metadata includes `.graphite_metadata.db`, `.graphite_repo_config`, and `.graphite_pr_info` in the Git common directory. Public implementations demonstrate SQLite branch-parent relationships and PR mappings. These are implementation details, not a stable public API. References: [git-workon adapter](https://github.com/lettertwo/git-workon/blob/main/git-workon-lib/src/stack/graphite.rs) and [jrepo adapter](https://github.com/josh-sola/jrepo/blob/main/gt-api/src/stack/graphiteLocal.ts).
- GitHub provides thread locations and resolved/outdated states. Its locations are the authority for published feedback after a rebase. Reference: [tuicr GitHub thread adapter](https://raw.githubusercontent.com/agavra/tuicr/v0.28.0/src/forge/github/review_threads.rs).

Accepted risks: local metadata and tuicr session formats need narrow compatibility checks. Shared branches can refresh, but the command never forces local divergence away. Imported feedback is locked context, not native tuicr remote-thread controls. Cross-PR submission is not atomic.

Live authenticated behavior remains unverified: GitHub CLI authentication was unavailable during planning. Bare-repository Graphite initialization and session import require implementation canaries. Fail explicitly if either integration cannot satisfy the contract. Do not silently replace Graphite membership with GitHub base/head inference.

## Questions & Answers

| Question | Answer |
|---|---|
| If the Graphite URL points to the middle of a stack, which PRs should the script review? | Full linear stack: include open ancestors and descendants. If it forks, ask for a tip rather than choose silently. |
| What should happen if a branch contains multiple commits or the stack is not a clean linear commit chain? | Reject unsupported stacks. Require exactly one commit per open PR and matching linear ancestry. |
| Is one tuicr session for the whole range essential, or would a sequence of PR review sessions work? | One range session. |
| What should “sync to GitHub” do after you exit tuicr? | “Same as how tuicr syncs to github. same process, but with multiple PRs.” Subsequent answers define verdict inference and the preview. |
| Given that native :submit cannot publish a range session, which script-level equivalent do you want? | Look for a commit-comment LGTM to approve. Everything else becomes request changes. Display proposed actions before submission and allow a return to tuicr. |
| How should we handle comments with no commit ID, such as review summaries or comments made with multiple commits selected? | Resolve attribution after exit. Ask which PR owns each comment and offer skip or cancel. Offer summary placement when inline coordinates do not match. |
| Should the review worktree survive completion so you can inspect, resume, or retry failed submissions? | Keep the worktree and state. Also reuse the tree on multiple runs of the same stack review. |
| Can the script define the stack from GitHub PR base/head relationships, without requiring Graphite authentication or local gt metadata? | Require Graphite's stack metadata. |
| What exactly should trigger approval, and what if a PR has both LGTM and substantive comments? | LGTM always wins. Exact, trimmed, case-insensitive LGTM approves even with other comments. No new comments means skip. |
| How should the script obtain fresh Graphite stack metadata without overwriting your working branches? | “You can overwrite the worktree if it doesn't have any changes on it.” A subsequent answer authorizes shared branch refresh. |
| When you rerun the same stack review after a rebase or new commits, what should happen to the old feedback? | Carry comments through GitHub: “just sync with github comments. if github doesn't do it correctly, you shouldn't have to either.” No custom historical line remapping. |
| How should the proposed per-PR approvals and change requests be confirmed? | One stack preview, with Submit all, Return to tuicr, or Cancel. Preserve successful receipts if a later PR fails. |
| May gt refresh shared development branches, or must your clean-worktree permission apply only to script-owned review data? | Shared branches may refresh. Run gt get against the parent repository, allowing trunk and stack branch updates. Stop on local divergence rather than force. |
| Should existing GitHub review comments appear inside the stack-wide tuicr session? | Read-only imported context. Use GitHub's thread locations. Show unresolved/current threads inline and outdated or unplaceable feedback in a labelled summary. Never resend imports. |
| Where can an exact LGTM approval marker be written? | Commit-message comments only. Publish the marker in the PR review body. It wins over other comments. No new feedback means skip. |
| What happens to feedback that was never submitted when the stack is rewritten? | Archive drafts and trust GitHub. Resume drafts automatically only when SHAs are unchanged. Never transplant old LGTM markers to rewritten commits. |

## Approach

Use one executable Python script with standard-library JSON, SQLite, subprocess, and configuration parsing. Require Python 3.11 or newer, Git, authenticated `gh`, authenticated `gt`, and a supported tuicr version. Keep external commands behind small functions for fixture-based tests. Do not add a private service, a Graphite API client, or a tuicr fork.

The command follows one stateful flow: discover and refresh the stack, prepare a reusable checkout, import review context, run tuicr, resolve feedback, preview actions, then submit. State and archived artifacts remain outside the tracked checkout.

### Part A — Establish the checked integration boundaries
- **Ledger:** {"status":"completed","note":null,"evidence":"13 boundary tests pass on host. Real tuicr 0.28.0 PTY canary on disposable two-commit repository proved individual selection, commit-message LGTM/full SHA persistence, external locked import, same session/draft resume, and rejection of imported-comment deletion as read-only. Installed gt 1.8.6 schema established via real init (including bare-linked checkout). Session path canonicalization corrected from actual /private/var and trailing-slash output. gh auth status now succeeds. Canary driver retained at /tmp/graphite-review-research/canary.py; no remote writes."}

Add the executable entry point, dependency checks, and narrowly scoped adapters with tests before the complete review flow.

Accept the documented URL form `https://app.graphite.com/github/pr/OWNER/REPO/NUMBER`, including harmless query strings and fragments. Reject malformed hosts, repository coordinates, and PR numbers before local or remote changes. Provide concise usage and recovery errors.

Discover normal repositories, linked worktrees, and bare repositories through Git, with an ancestor search that also recognizes common bare-container layouts. Resolve the canonical Git common directory for state ownership. Match the URL repository to a configured remote. Reject ambiguous remote selection instead of assuming `origin`.

Establish the actual supported Graphite metadata schema and tuicr session schema through fixtures and local canaries. Read Graphite SQLite data read-only after `gt` finishes. Resolve tuicr session paths through its session listing and exact review identity, not timestamp guesses or markdown output. Use its announced session slug as supporting evidence when available.

The adapters must reject missing fields, corrupt metadata, unsupported schemas, and mismatched identities. Do not implement legacy metadata migration or silent fallback. Define a bounded supported version contract and prove it against the installed versions.

Acceptance: malformed inputs cause no mutations, supported fixtures preserve commit attribution, and unsupported formats produce actionable errors. A real tuicr canary proves saved-session imports and resume before this mechanism powers submissions.

### Part B — Refresh Graphite and reuse a safe review checkout
- **Ledger:** {"status":"completed","note":null,"evidence":"30 tests pass covering repository boundaries, full middle stack, forks, merged ancestor exclusion, missing mappings, workspace aliases/reuse, dirty preservation, process lock, same-snapshot resume and archive, checked bottom-parent range and multi-commit rejection. Authenticated read-only gt get canary succeeded in disposable bare repository /tmp/graphite-review-live-minimal.git with detached checkout, remote-upstack/no-restack/no-checkout/no-delete-all/no-interactive; actual PR metadata adapter accepts output. Existing untracked local branch canary failed explicitly without force, as intended. No remote mutations or review POSTs. Full multi-PR authenticated disposable stack remains unavailable; fixtures cover ancestry."}

Create or reuse a script-owned review worktree beside the repository. Record its ownership and snapshot in the Git common directory. Place state outside the worktree so review artifacts do not make the checkout dirty. Maintain aliases from previously reviewed PR numbers to the same review workspace, allowing URLs for different members of an unchanged stack to reuse it.

Use the checkout as a Graphite command context for bare repositories. If Graphite initialization is absent, determine the remote default trunk and initialize noninteractively without resetting existing Graphite configuration. Run `gt get` for the linked PR with remote upstack enabled, restacking disabled, and automatic checkout disabled. Do not use `--force`, perform branch cleanup, or rebase commits.

Shared branch refresh is authorized. Respect Graphite's other-worktree limitations and stop on divergence. Fetch PR snapshots into script-owned refs when necessary to obtain exact remote objects without forcing skipped shared branches. Check every fetched SHA against current GitHub PR details.

Derive membership and parent ordering from Graphite metadata. Cross-check PR identity, open state, branch mapping, and Git ancestry against GitHub and fetched objects. Exclude merged history outside the open review range. Reject inconsistent histories, duplicate mappings, merge commits, missing PRs, and multi-commit branches. If Graphite supplies multiple open descendant paths, ask for a tip and retain only that linear path plus its ancestors.

Use the bottom open commit's actual parent as the range base, not the latest moving trunk tip. Check out the snapshot tip detached so a development branch already checked out elsewhere does not block review. The worktree contains the whole commit chain, not simultaneous branch checkouts.

Only move the review checkout when it is clean, including untracked files. Refuse reuse during another active review process or on an unowned directory. Never reset user edits. Preserve the workspace after success, cancellation, and failure, and print its location.

Acceptance: normal and bare repositories yield the same checked range. A rerun reuses the directory. Dirty review worktrees and divergent branches remain intact.

### Part C — Import GitHub context and preserve local drafts
- **Ledger:** {"status":"completed","note":null,"evidence":"33 tests pass including deterministic locked imports, author/remote identities, owning SHA, same-file distinct PRs, outdated summary context, draft preservation, LEFT/RIGHT/range/file anchors, nested thread/comment pagination. Authenticated GraphQL+REST context fetch against public PR anmho/skills#25 succeeded (outdated thread preserved). Real bootstrap/save_session canary with installed tuicr succeeded; live inspection revealed empty sessions are pruned, so bootstrap temporarily marks a file reviewed and clears the mark before import. Saved-session writer uses tuicr .tuicr.lock, active registry check, identity validation and backups. No GitHub writes other than read-only GraphQL queries."}

Fetch existing PR review bodies and threads with pagination. Track remote IDs, authors, owning PRs, locations, and resolved/outdated states. Published reviews and comments remain context only. They never influence a new verdict or enter a new submission payload.

Import unresolved, current comments at GitHub's supplied locations when those locations match the owning one-commit PR diff. Attach the current owning commit ID so individual-commit selection shows the correct context. Place outdated, resolved, or unplaceable feedback in clearly labelled context with its PR and source URL. Do not invent corrected line locations.

Represent imported comments with tuicr's locked lifecycle state and deterministic import IDs. Keep their remote identity in script state. Modify only the script-owned local range session, never an existing native PR session. Preserve user configuration and themes. Bootstrap or seed the range session only through the checked adapter established in Part A.

Resume newly authored drafts and review marks for identical snapshots. When membership or SHAs change, archive the old snapshot, drafts, assignments, and marks before moving the clean checkout. Start new local feedback and re-import published GitHub context. Do not carry approval markers or unpublished line anchors onto new SHAs.

Use atomic state updates and a per-review process lock. Reject active tuicr sessions before external session edits. Maintain a backup before session rewrites. Refuse imports on unsupported schemas rather than stripping fields or overwriting unknown state.

Acceptance: remote feedback is visible as locked context, same-SHA drafts survive reruns, and rebases preserve archives without stale approvals or guessed anchors.

### Part D — Review the range and preview attributed verdicts
- **Ledger:** {"status":"completed","note":null,"evidence":"42 tests pass. Added range TUI, identity-preserving return loop, complete saved-session attribution, synthetic-entry collision guard, unscoped owner/target-content placement prompts, summary/skip/cancel, exact commit-message LGTM approval with objections, code-line/remote LGTM exclusions, configured type-prefix and file-comment conventions, range sides and stack preview including deterministic receipt marker. Fixture tests prove Return rebuilds actions, cancel/TUI failure have zero API submissions. Real Part A PTY canary proved individual selection and synthetic commit-message persistence."}

Run one interactive tuicr session with the checked base-to-tip range and normal terminal input. Preserve the session identity across Return to tuicr. Never publish automatically on a signal, TUI error, or missing session. Explain that `(` and `)` select individual commits and expose their commit-message entries.

Read the complete saved session after tuicr exits. Select only new, unsent local drafts. Attribute commit-scoped comments by full SHA. Resolve a synthetic commit-message path against its unique snapshot SHA when necessary, including a single-PR range. Never treat an ordinary tracked filename as a synthetic entry without matching adapter evidence.

Ask for an owning PR for every remaining unscoped comment, with skip and cancel choices. Persist assignments by comment identity and snapshot. For unscoped inline comments, show the target content and require placement confirmation, not merely a matching numeric line. Offer review-body placement when a location cannot be checked.

Infer each PR verdict from its new feedback:

- A whole, trimmed, case-insensitive `LGTM` comment on its commit-message entry means `APPROVE`.
- Any other new feedback without that marker means `REQUEST_CHANGES`.
- No new feedback means skip.
- An approval marker wins over substantive feedback, but that feedback remains in the outgoing approval review.
- A code-line LGTM is ordinary feedback, not an approval marker.

Convert commit-message comments and review-level comments into the review body. Check ordinary line and range comments against the owning PR's current diff, preserving old/new sides and rename paths. Follow tuicr's file-comment convention where an anchor exists. Offer summary placement or omission for unplaceable comments. Preserve configured comment-type labels and prefix behavior without changing user configuration.

Show one bottom-to-top preview with each PR title, number, reviewed SHA, verdict, and outgoing comments. Clearly distinguish imported context from outgoing feedback. Offer Submit all, Return to tuicr, or Cancel. Any return rebuilds attribution and payloads from the edited session. No GitHub write occurs before explicit Submit all.

Acceptance: LGTM-plus-objection approves and includes the objection. Ordinary feedback requests changes. Remote LGTM never approves. Cancellation and Return to tuicr cause zero submissions.

### Part E — Submit recoverably and document the command
- **Ledger:** {"status":"blocked","note":"Implementation and fixture verification complete; deployment is blocked by existing ~/bin/pi Stow conflict and uncommitted managed Obsidian settings. Deployed executable help/discovery cannot be verified without resolving user-owned targets. No target files removed or adopted.","evidence":"71 Python tests pass, including explicit HTTP rejection retry, uncertain outcome/restart block, response-loss reconciliation, success once/lock, partial receipts, preflight head/closed/self-review/permission errors. Full node pi/test-gate.mjs deterministic passed all stages (last SRT suite 233 pass, 5 skip, 0 fail). Independent Obsidian test passes; audio-device test retains pre-existing /Malformed/ versus Unexpected record failure. py_compile, direct executable --help and git diff --check pass. Added docs/graphite-review/{README,CONTEXT}.md and isolated approval invariant in AGENTS.md, preserving its existing uncommitted lesson. ./install.sh config attempted; bin package aborted because ~/bin/pi is a real file, Pi package had existing models/settings conflicts, and installer stopped on dirty Obsidian settings. ~/bin/graphite-review does not exist, confirming deployment remains blocked. No real review POST, remote mutation or commit. Real multi-PR authenticated stack remains unverified; live tuicr/bare gt/get/GitHub context canaries passed as recorded in A–C."}

Re-fetch PR state, head SHAs, relevant base information, and permissions before submission. Reject a changed snapshot or closed PR and return to refresh/review. Do not silently post feedback on a newly rebased head. Reject impossible approval or change-request actions, including self-review, before the batch starts where the API exposes the restriction.

Use `gh api` with explicit repository endpoints to create one GitHub review per actionable PR. Include the reviewed commit SHA, inferred event, review body, and checked inline comments. Preserve tuicr's essential GitHub behavior: line sides, ranges, comment-type text, summary fallback, and local lifecycle transitions after success.

Submit bottom-to-top and save the remote review ID and included source comment IDs after each success. Lock successfully submitted local comments, so a retry sends only remaining feedback. Stop on a failed PR without undoing completed reviews. Retain state and explain the recovery command.

Guard ambiguous network outcomes with a saved attempt identity and remote reconciliation. Do not blindly repeat a POST after a timeout or crash. Use a small review-body receipt marker if required for deterministic reconciliation, show it in the preview, and exclude imported remote data from resend candidates. If the outcome cannot be proved, stop and show the relevant PR rather than risk duplicates.

Add focused documentation under `docs/graphite-review/`, including a domain glossary and command usage. Explain authentication, supported versions, stack constraints, shared branch refresh, approval semantics, imported-context limitations, archives, and partial submission recovery. Record the reusable rule that only newly authored commit-message LGTM can approve and that imported feedback never determines a new verdict. Keep any repository instruction edit isolated from the existing uncommitted changes.

Deploy the executable only through `./install.sh config`. Respect its existing Obsidian clean-baseline checks and report deployment blockers without discarding unrelated edits. Include the saved plan in the eventual implementation commit, without automatically committing unrelated work.

Acceptance: success yields exactly one expected review per actionable PR. Partial failures preserve receipts and drafts. Reruns do not duplicate completed or uncertain submissions.

## Critical Files

- `bin/graphite-review`: executable, checked external adapters, and review workflow.
- `tests/graphite-review.test.py`: isolated fixture and command-level tests, with no real review POSTs.
- `docs/graphite-review/`: review glossary and operational documentation, separate from the root Pi sandbox context.
- `install.sh`: read-only deployment reference unless a directly necessary deployment correction emerges. `bin/` already uses Stow.
- Git common-directory state and tuicr saved-session files: runtime integration boundaries. These are not tracked dotfiles or deployment targets.

## Verification

Regression checks:

- Run the existing independent repository tests before and after implementation. Review the final diff for unrelated changes.
- Check executable discovery and help through the Stow deployment path. No manual target symlinks are allowed.

New-feature checks:

- Use temporary normal, linked-worktree, bare, and bare-container repositories with nested current directories. Check remote mismatch and ambiguous remote errors.
- Exercise Graphite fixtures for middle URLs, full stacks, merged ancestors, branch forks, unsupported schemas, duplicate mappings, and missing metadata. Assert no GitHub-only membership fallback.
- Check one-commit ancestry, bottom-parent range selection, remote/local SHA mismatch, merge commits, and multi-commit rejection.
- Check reuse from different member URLs, clean checkout refresh, dirty checkout refusal, locks, same-SHA draft resume, and changed-SHA archives.
- Exercise tuicr 0.28.0 session fixtures for line, old-side deletion, range, file, review-level, and commit-message comments. Include multiple PRs that modify the same file.
- Check read-only GitHub imports, pagination, author and remote identity preservation, outdated context, and exclusion from verdicts and payloads.
- Check exact LGTM, mixed-case and whitespace LGTM, LGTM with objections, code-line LGTM, old or imported LGTM, ordinary feedback, and empty PRs.
- Exercise attribution prompts, invalid inline placement, summary fallback, edit-and-return, cancellation, TUI errors, and interrupts. Assert zero POSTs before explicit submission.
- Compare outgoing payloads to tuicr conventions. Check review bodies, custom type labels, LEFT/RIGHT sides, range anchors, and reviewed commit IDs.
- Simulate head changes, permission errors, self-review, API rejection, partial batch success, restart after success, and response-loss after remote success. Assert no blind duplicate review creation.

Integration canaries:

- Use a real tuicr terminal session on disposable local commits to prove individual selection, commit-message LGTM persistence, imported locked comments, and resume. No GitHub submission is needed for this canary.
- With authenticated access, use a disposable Graphite stack to check bare-repo initialization, remote-upstack discovery, and shared branch behavior. A real review POST requires explicit user approval and a disposable target.
- If credentials or terminal access prevent a canary, state the exact unverified integration. Fixture success alone must not be described as verified live behavior.

<!-- pi-plan-mode:progress:start -->
## Part Progress

- ☑ Establish the checked integration boundaries
- ☑ Refresh Graphite and reuse a safe review checkout
- ☑ Import GitHub context and preserve local drafts
- ☑ Review the range and preview attributed verdicts
- ⛔ Submit recoverably and document the command
<!-- pi-plan-mode:progress:end -->
