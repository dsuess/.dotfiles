---
name: spec-driven-development
description: Use for a requested code change when agreeing on observable behavior and proof would prevent material rework, including when a routine fix uncovers a consequential product choice. Not for explanations, investigations, mechanical edits, or straightforward fixes with an established outcome.
---

# Spec-driven development

Stay in the parent conversation. First inspect the current behavior. For ambiguous goals, brainstorm the plausible directions and their consequences with the user. A large diff alone is not a reason to use this workflow.

Present one short spec: the goal, what must remain unchanged, and one to three before/after observations that would convince the user it worked. Keep files, technical design, model selection and the implementation plan out of it. Resolve repository facts yourself and group user decisions. When the draft is ready for agreement, return the whole spec as your final answer inside a single `pi-outcome-spec` fenced block, with nothing outside it. The extension shows that exact text for explicit acceptance. Do not separately ask for approval in chat or treat opening this skill as agreement.

After agreement, hand the accepted spec to the configured pi-spec-driven-development runner. If no qualified runner is available, say so and stop. Do not impersonate a worker or verifier or substitute an ordinary scout. Spec acceptance does not authorize a push, deployment, data loss or extra permissions.

Only the parent interacts with the user. Let the implementer proceed with reversible assumptions and check them at handoff. When useful independent work is exhausted, batch crucial unresolved product choices together, including what was assumed, the observable difference and a recommendation. Apply answers together and require fresh verification of the resulting candidate. A technical blocker alone is a report, not a question.
