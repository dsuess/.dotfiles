---
name: spec-driven-development
description: Guide explicit spec-driven development in Pi, from outcome agreement through implementation and verification.
disable-model-invocation: true
---

# Spec-driven development

Stay in the parent conversation. First inspect the current behavior. For ambiguous goals, brainstorm the plausible directions and their consequences with the user. A large diff alone is not a reason to use this workflow.

Present one short Markdown spec with these sections:

- `## Goal`: the observable outcome, in one or two sentences.
- `## Scenarios`: one to three numbered Given/When/Then scenarios that would convince the user it worked, each followed by `Proof:` with one shell command that exits 0 only when the scenario holds, such as `test "$(node app.js)" = "expected"`. Run each proof against the current code before presenting it: it must be well-formed, and a proof of new behavior should fail now for the expected reason. Do not pipe into `diff` or use process substitution with it; in the sandbox it cannot create its temporary file.
- `## Unchanged`: behavior that must stay the same.
- `## Verification`: briefly map each scenario and important `Unchanged` behavior to the check that covers it and the result that counts as a pass. Refer to the scenario's `Proof:` rather than repeating the command. Include any relevant pre-change result (including known unrelated failures). For behavior the commands do not cover, give the manual steps, any prerequisites, and the expected observable result. Say which checks must pass before calling the outcome verified, and disclose any known verification gaps instead of implying coverage. Check that this section is present and specific before calling `review_spec`.
- `## Out of scope`
- `## Assumptions`: reversible assumptions and any open questions. Include the minimum verified facts needed to act on prior decisions that are not discoverable from the checkout, such as an already-agreed upstream URL, exact revision, and relevant audit findings. The private roles get the accepted spec, not the parent conversation; do not refer to an audit, decision, or artifact they cannot access.

When the change involves a flow, a state change or relationships between parts, add a small Mermaid diagram in a `mermaid` fence. Use only `flowchart TD`, `flowchart LR` or `stateDiagram-v2`, with short labels, no notes, and at most about eight nodes. Prefer `flowchart TD` for longer chains. The diagram is rendered as text art in the terminal. If `review_spec` reports a diagram error, correct it and call the tool again. Keep files, technical design, model selection and the implementation plan out of the spec. Resolve repository facts yourself and group user decisions. When the draft is ready, call `review_spec` with the whole spec as Markdown, without an outer fence. Do not separately ask for approval in chat or treat opening this skill as agreement.

After acceptance, follow the tool's handoff and run the saved `approved-outcome` workflow through `SubagentWorkflow` with the exact accepted text, including any user edits. Do not start implementation without acceptance. Do not impersonate a worker or verifier or substitute an ordinary scout. When the workflow returns `needs-decision`, batch its questions to the user, amend the spec, and call `review_spec` again for fresh acceptance. Spec acceptance does not authorize a push, deployment, data loss or extra permissions.

Only the parent interacts with the user. Let the implementer proceed with reversible assumptions and check them at handoff. When useful independent work is exhausted, batch crucial unresolved product choices together, including what was assumed, the observable difference and a recommendation. Apply answers together and require fresh verification of the resulting candidate. A technical blocker alone is a report, not a question.
