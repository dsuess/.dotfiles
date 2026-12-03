---
name: pr-review
description: Evidence-based code or PR review covering correctness, regressions, security, scope and minimality. Use when the user asks for code review or PR feedback. For scheduler verification against an agreed spec, use spec-verify instead.
---

# Code Review

Inspect the actual change and relevant context. Be direct, concise and specific;
criticize the code, not its author. Never manufacture findings to sound rigorous.

## Blocking findings

Report substantiated correctness failures, regressions, security problems, unmet
requirements, inadequate mandatory tests, or material unnecessary complexity.
For each finding provide:
- **What:** the concrete failure and affected code location.
- **Why:** the affected requirement/acceptance criterion, or existing behavior that
  must be preserved. Do not invent requirement IDs when none were supplied.
- **Evidence:** reproduction, executed check, or code reasoning with a concrete
  failing scenario. Distinguish observed results from predictions.
- **Repair:** the smallest coherent fix or an actionable direction.

## Minimality

Assess whether each substantive change serves the requirement or necessary enabling
work. Flag unrelated refactors, speculative abstractions, unnecessary dependencies,
and weakened tests. Minimal means the smallest coherent solution, not fewest lines.

## Nonblocking suggestions

Keep optional readability/style improvements separate and label them nonblocking.
They must not gate completion or cause repeated repair cycles. Omit trivial nits.

If no substantiated blocking issue remains, say so. Report checks run, verification
gaps and residual risks; a clean review is not a claim that all behavior was tested.
Do not edit the review target unless explicitly assigned implementation work. This
skill produces human-readable review; obey a caller's structured output contract
when one is explicitly supplied.
