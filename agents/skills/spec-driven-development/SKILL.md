---
name: spec-driven-development
description: Guide explicit spec-driven development in Pi, from outcome agreement through independent review and automatic fixing.
disable-model-invocation: true
---

# Spec-driven development

Stay in the parent conversation; only you talk to the user. Inspect the current behavior first and resolve repository facts yourself. For an ambiguous goal, discuss the plausible directions and their consequences, and batch the user's decisions.

## The spec

Keep it to about one page. It describes outcomes only, never files, design, models or round budgets.

- `## Outcome`: what is observably different when this is done, in one or two sentences.
- `## Checks`: numbered. Each item is a behavior plus either a shell command in backticks that exits 0 only when it holds, or `Manual:` steps with the expected observable result. Prefer commands. Do not invent checks the user does not need. Do not pipe into `diff` or use process substitution; the sandbox cannot create its temporary files.
- `## Constraints`: what must not change, and non-goals. `None` is allowed.
- Optional `## Decisions` (choices the user already made) and `## Assumptions` (reversible ones). The implementer and reviewer see only the accepted spec, so include any fact they need that the checkout does not show, such as an agreed upstream revision. Preserve user corrections in `Decisions`; when revising after a decision, mark superseded assumptions explicitly rather than silently removing them.

## The run plan

Choose the models yourself from the available models listed when `/spec` started. Use your own knowledge of them.

- Implementer: a capable mid-range coding model. Choose a stronger one only for a named risk, such as security, data migration, concurrency, public compatibility or broad cross-cutting edits, and name that risk in the rationale.
- Reviewer: comparable strength from a different model family. State each model's family (`anthropic`, `openai`, `google`, `moonshot`, `zhipu`, ...). Judge the family from the model name; gateway prefixes such as `litellm/` say nothing about it.
- List models you do not recognize in `unrecognized` and judge them only from the listed metadata.
- Rounds: `ceiling` 3 for a small, well-covered change, 6 for an ordinary one, up to 10 for a broad or risky one with good checks. Leave `patience` at 1 unless the user asks otherwise.
- User preferences in the conversation win over this skill; record them in `userOverrides`. Same-family review is allowed only when the user asks for it: set `allowSameFamily` and record the request.
- Launcher pins listed at `/spec` start must be used as given.

## Model preferences

Standing preferences for choosing models. They apply unless the user says otherwise in the conversation.

- None yet.

## Review and run

Call `review_spec` with the spec and the plan. It checks the plan and returns any problem with the model list; fix it and call again. The user sees both and may edit either. Do not ask for approval in chat or treat opening this skill as agreement.

After acceptance, run the `approved-outcome` workflow through `SubagentWorkflow` with exactly the args the tool returns. Do not implement it yourself, impersonate a role or substitute a scout. The workflow implements, reviews on the other model, and fixes while each round makes progress.

The reviewer records positive observed evidence, whether the checks collectively cover the Outcome, and whether the entire diff is minimal. A material coverage gap returns as `needs-decision`; revise and re-accept the spec rather than asking the implementer to satisfy an unaccepted requirement. Automated checks rerun every round. Manual evidence can be reused only for a demonstrated unchanged relevant delta, with its original observation and current-tree basis recorded.

When it returns:

- `verified`: report the evidence, diffstat and models used.
- `needs-decision`: batch its questions to the user with your recommendation, amend the spec or plan, and call `review_spec` again for fresh acceptance.
- Anything else: report the stop reason and what remains unverified. If it names a `bestTree`, tell the user they can restore that state with `git read-tree <id> && git checkout-index -a -f`. Never restore it yourself.

Acceptance does not authorize a push, deployment, data loss or extra permissions.
