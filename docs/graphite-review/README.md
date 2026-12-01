# Graphite stack review

`graphite-review` opens one tuicr commit-range session for a linear Graphite stack.
After you exit tuicr, the command shows one preview before it submits GitHub reviews.

## Requirements

- Python 3.11 or newer on `PATH` as `python3`.
- Git with worktree and `--path-format=absolute` support.
- tuicr **0.28.0**, with session format **1.3**.
- Graphite CLI **1.8.6**, with its checked SQLite metadata format.
- GitHub CLI authenticated to `github.com` with repository access.
- Graphite CLI authenticated with a Graphite token.
- An interactive terminal on macOS or Linux.

Other tuicr and Graphite versions stop with an error. Their private storage formats require compatibility checks before support changes.
The command preserves your tuicr configuration and themes.

## Install and authenticate

1. Put a supported Python installation on `PATH`.
2. Run `gh auth login`.
3. Run `gt auth` with your Graphite token.
4. Run `./install.sh config` from the dotfiles repository.
5. Run `~/bin/graphite-review --help`.

Deployment uses GNU Stow. Do not create a manual symlink or copy the executable into `~/bin`.

## Review a stack

```sh
graphite-review https://app.graphite.com/github/pr/OWNER/REPO/NUMBER
```

The command finds a repository from the current directory or its parents.
Normal repositories, linked worktrees, and bare containers with `.bare` or `*.git` directories are supported.
Exactly one GitHub fetch remote must match the URL repository.
Graphite must use that remote. If necessary, configure it with `gt repo remote --set NAME`.

A middle PR URL selects its open ancestors and descendants.
If the selected path forks, the command asks for a tip.
Merged ancestors outside the open range are excluded.
Graphite metadata determines membership. GitHub base and head relationships do not replace missing Graphite metadata.

Each open PR must contain exactly one non-merge commit.
Each commit must directly follow the preceding commit in the stack.
Fork-repository PRs are not supported.
The range starts at the bottom commit's actual parent, not the latest trunk tip.

The command runs `gt get` against the parent repository, or against its review checkout for a bare repository.
It enables remote upstack discovery and disables restacking, checkout, and automatic branch cleanup.
Shared branches, including trunk, can refresh.
Local divergence stops the command before Graphite refresh. It never uses `--force`.
An existing untracked Graphite branch can require manual tracking before another attempt.
Branches open in another worktree can remain behind. Script-owned refs capture the exact GitHub PR heads.

## Use tuicr

- Press `(` or `)` to select an individual commit.
- Add feedback to that commit's `Commit Message (<SHA>)` entry to comment on the commit message.
- Use `:w` to save.
- Use `:q!` after the save to exit without a clipboard prompt.

Native `:submit` cannot publish this range session. Submission occurs through the command's preview after tuicr exits.

Only newly authored, unsent feedback determines a verdict:

| Feedback | Verdict |
| --- | --- |
| Exact `LGTM` on a commit-message entry | `APPROVE` |
| Other feedback without that marker | `REQUEST_CHANGES` |
| No new feedback | Skip |

The marker ignores surrounding whitespace and letter case.
The approval marker wins over objections. Those objections remain in the approval review.
A code-line `LGTM` does not approve. An imported or previously submitted `LGTM` does not approve.
Commit-message and review-level comments become review-body text.

Explicit commit attribution and synthetic commit-message entries determine the owning PR.
The command preserves saved assignments.
For feedback without attribution, the command uses the checked snapshot:

- A snapshot with one PR identifies the owner, including for review-level feedback.
- A file changed by only one PR identifies the owner.
- For a shared file, an inline anchor and its complete range must fit exactly one PR diff.
  The range must stay within one hunk on the specified side, or the new side by default.
  Saved line context, when present, must match the anchor coordinates and content.

Automatic attribution does not require a separate inline placement prompt.
The final stack preview remains the submission confirmation.
Shared-file comments without line locations and review-level feedback across multiple PRs still require an explicit assignment.
Overlapping locations also require an assignment unless saved line context identifies exactly one PR.
For these ambiguous comments, the command asks which PR owns them and shows the target content before inline placement.
The command does not infer ownership from comment wording, timestamps, or the last selected commit.
Invalid inline locations still require a placement choice, even with a known owner.
Unplaceable feedback can enter the review body or be omitted.
The command preserves custom comment-type labels, prefix configuration, line sides, and ranges.

The stack preview lists PRs from bottom to top, reviewed SHAs, verdicts, bodies, and inline comments.
Choose **Submit all**, **Return to tuicr**, or **Cancel**.
Return rebuilds payloads from the saved session. Cancel preserves drafts without submission.

## Imported GitHub context

Published review bodies and review threads appear as locked context.
Current unresolved threads use GitHub's supplied line locations when those locations match the owning commit diff.
Resolved, outdated, and unplaceable feedback appears in labelled summary context.
The command does not guess new anchors after a rebase.

Imports include the PR number, author, source URL, and status.
They are not native tuicr remote-thread controls. You cannot resolve a GitHub thread through these imports.
Imports never determine a new verdict and never enter a new submission payload.

## Workspaces and drafts

The command retains a detached review worktree beside the repository.
It prints the worktree location on success, cancellation, and failure.
State, aliases, receipts, session backups, and archives reside in:

```text
<GIT_COMMON_DIR>/graphite-review/
```

Tuicr keeps the range session in its own review store.
The script resolves that session through `tuicr review list` and its complete identity.
It does not select the newest file by timestamp.

URLs for other members of the same reviewed stack reuse the workspace.
A clean workspace can move to a new snapshot.
Tracked edits, untracked files, and ignored files prevent movement. The command never resets your edits.
A repository lock prevents concurrent refreshes. A review lock protects its state.
The command also checks tuicr's active-session registry before external session edits.

Identical PR membership and SHAs resume drafts, assignments, and review marks.
Changed membership or SHAs archive the old state and session before checkout movement.
New snapshots start without old local drafts or approval markers.
Only published GitHub feedback carries forward as imported context.

## Submission and recovery

Before the batch starts, the command checks open state, head and base SHAs, branch identities, commit counts, and exposed permissions.
It rejects self-review. A changed snapshot requires another refresh and review.
Submission is not atomic across PRs.

Each successful PR review gets a saved remote receipt.
Its local source comments become locked. Later failures do not undo completed reviews.
A rerun excludes completed source comment IDs, even if a crash prevented a local lifecycle update.

Each preview includes a small HTML receipt marker:

```text
<!-- graphite-review:ATTEMPT_ID -->
```

The command records an uncertain attempt **before** a review POST.
After response loss or restart, it looks for that marker in your published reviews.
A matching author, reviewed SHA, and verdict prove success.
It never blindly repeats an uncertain POST.

If no unique matching receipt exists, the command stops and prints the PR URL and attempt identity.
An explicit HTTP client rejection preserves drafts and stops the batch. After you correct the rejection, a new preview permits another attempt.
Timeouts, server errors, and lost responses remain uncertain.
An absent receipt for an uncertain attempt remains blocked rather than offering an unsafe automatic retry.
Keep the state and inspect the PR on GitHub.

To resume a partial batch or reconcile a lost response, rerun the original command:

```sh
graphite-review https://app.graphite.com/github/pr/OWNER/REPO/NUMBER
```

An uncertain attempt must be reconciled before a rewritten snapshot can replace it.
Signals and tuicr failures never trigger automatic submission.

## Verification

```sh
python3 tests/graphite-review.test.py
node --test tests/audio-device-switcher.test.js tests/obsidian-sync.test.mjs
```

The Python tests use disposable repositories and mocked GitHub writes.
Live canaries proved tuicr individual-commit comments, locked imports, saved-session resume, and bare-checkout Graphite initialization and refresh.
Authenticated GitHub context reads also passed.
The ownership regression tests cover automatic attribution, ambiguous locations, saved assignments, and excluded imported or submitted feedback.
A new live TUI canary could not run in the sandbox because `pty.openpty` reported `out of pty devices`.
The attribution change therefore has no new end-to-end TUI verification.
A live multi-PR stack and a real review POST remain unverified.
A real POST requires separate user approval and a disposable target.
