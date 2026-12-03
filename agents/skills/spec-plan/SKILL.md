---
name: spec-plan
description: Turn an agreed specification into a high-level implementation graph with acceptance coverage, dependencies, file ownership and checks. Use for autonomous planner assignments; the plan is internal and does not require user review.
---

# Internal Implementation Planning

Inspect repository context and the agreed specification. Produce the smallest coherent
implementation approach, not a tool-call recipe or exhaustive rewrite. Do not change
source, seek user approval, or question the user; report unresolved behavioral choices
to the coordinator instead of silently broadening scope.

Map every acceptance criterion to work and checks. Keep tightly coupled implementation
in one task. Split independent tasks only when useful, assigning exact files and naming
shared mutable test/build resources. Dependencies must identify concrete predecessor
outputs, not arbitrary ordering. Include regression checks and relevant edge cases.

Prefer existing mechanisms. Avoid unrelated refactors, speculative configuration,
compatibility layers without a requirement, and unnecessary abstractions. Treat accepted
non-goals as constraints, not opportunities to improve adjacent code.

Repair plans address the supplied findings without weakening requirements. Recovery
assessments inspect partial changes and uncertain effects before proposing a retry;
never assume an interrupted write or commit did not occur. Use the assigned report
schema, including a recovery-specific schema when supplied. Plans remain internal and
revisable; material changes to agreed behavior require coordinator-led spec amendment.
