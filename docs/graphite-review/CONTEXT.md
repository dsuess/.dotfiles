# Review domain glossary

This glossary describes stack reviews. The root `CONTEXT.md` describes Pi sandbox authority and remains a separate domain document.

| Term | Meaning |
| --- | --- |
| Stack | Branch relationships supplied by Graphite metadata. A supported review uses one linear open path. |
| Branch | A named Git ref. It is not a commit or a PR. |
| Commit | An immutable Git object identified by its full SHA. |
| PR | A GitHub pull request identified by its repository and number. |
| Review snapshot | The selected PR membership, order, commit SHAs, and base information captured for review. |
| Range base | The actual parent of the bottom open commit. |
| Review workspace | A script-owned detached worktree plus state outside its checkout. |
| Local draft | Newly authored, unsent feedback in the script-owned tuicr range session. |
| Imported context | Published GitHub feedback represented as locked local context. It is never outgoing feedback. |
| Approval marker | A local draft containing only trimmed, case-insensitive `LGTM` on a checked synthetic commit-message entry. |
| Assignment | The owning PR and placement chosen for otherwise unscoped feedback within one snapshot. |
| Receipt | A saved remote review identity and the local source comment IDs included in that review. |
| Uncertain attempt | A saved submission attempt whose remote outcome is not yet proved. It blocks repeat submission. |
| Archive | An immutable copy of the old snapshot, drafts, assignments, and marks before a changed snapshot replaces them. |

## Invariants

- Only newly authored commit-message `LGTM` can approve a PR.
- Imported feedback never determines a new verdict or enters a new submission payload.
- A supported stack has exactly one non-merge commit per open PR and one linear ancestry chain.
- Rewritten SHAs never inherit unpublished drafts, guessed line anchors, or old approval markers.
- A successful receipt prevents resend even if the local lifecycle update fails.
- An uncertain network outcome never permits a blind repeat POST.
