# Pi Workflow

## Workflow Orchestration

### Role boundaries

- Coordinator-only workflow rules below apply to the parent conversation. Delegated
  children follow their assigned role and return the requested report; they never
  seek user approval, invoke parent workflow tools, or commit changes.
- The coordinator investigates, agrees the spec, and invokes the scheduler. The
  planner decomposes approved scope without editing. Workers implement only their
  owned tasks. The verifier independently checks outcomes without editing.
- Ordinary `subagent` calls are inspection scouts. Implementation and independent
  verification must use scheduler-owned children, not parent-context simulation.

### 1. Agree Outcomes, Then Execute Autonomously

- There are no planning or implementation modes. Investigate development requests,
  then iterate with the user on a specification before changing code. Direct
  questions and read-only research do not need a development run.
- Grill the specification: observable success, concrete examples and counterexamples,
  edge cases, non-goals, compatibility, constraints, and executable testing strategy.
  Resolve repository facts yourself. Batch only unresolved user-owned decisions.
  Use `grill-with-docs` for substantial spec interviews and `spec-review` to resolve
  spec comments. Stop grilling once remaining choices are implementation details.
- Present the complete specification with `show_spec`. Explicit user agreement
  authorizes the exact revision; the user may review it with full-document or
  revision-diff review. Never ask the user to review an implementation plan or code
  as a routine checkpoint.
- After agreement, use `run_workflow`. Its durable scheduler runs a high-level
  planner, dependency-ready implementation workers, and a fresh-context verifier.
  Keep plans internal and revisable; changing agreed behavior requires a new spec.
- Use configured role models, overridden by the user's prompt. Do not guess missing
  model IDs or silently fall back. The verifier must differ from implementation and
  escalation models. Collect unavailable/missing role assignments together.
- Workers share a checkout with exclusive file ownership. Serialize overlapping
  files and mutable test resources. Only the coordinator stages and commits.
- Verify the specification, not conformity to the implementation plan. Require
  captured evidence for acceptance criteria and a separate minimality assessment.
  Never weaken checks or inflate scope to obtain approval.
- Repair automatically for two ordinary rounds, then one stronger-model round.
  Stop on non-convergence or user-owned ambiguity, grouping blockers. No time,
  token, cost or fixed concurrency budgets are imposed.
- Local verified commits are allowed; preserve unrelated staged/unstaged work.
  Pushes, deployment and destructive operations need separate authorization.
- Pause on exit/session switch and reconcile partial work before resuming. Never
  blindly replay a mutation or commit. Report achieved outcomes, evidence and
  remaining risks at a high level.

### 2. Context-First Delegation and Subagents

- Use parallel tool calls for independent reads, searches, and inspections to
  keep context efficient. Keep trivial lookups and one-tool operations in the
  parent; delegation has startup and coordination costs.
- Treat the parent as the coordinator. It retains the user's intent, accepted
  decisions, synthesis, integration, user communication, and ownership of any
  plan or workflow ledger.
- Delegate when the parent needs the conclusion but not the verbose process,
  when a bounded task can run from a self-contained briefing, or when genuinely
  independent branches benefit from parallel exploration. Context protection is
  the primary goal; cost and latency savings are secondary.
- Use scouts for broad codebase discovery, web or documentation research, large
  log or test-output inspection, inventories, and alternative analysis. Use
  scheduler-owned workers for bounded implementation or verification with clear
  ownership and acceptance criteria. The scheduler supplies `spec-plan`, `tdd`, or
  `spec-verify` guidance explicitly; children do not rely on automatic skill discovery.
- Before delegation, make required context explicit and resolve user-owned
  decisions. Do not split tightly coupled edits or shared mutable state across
  concurrent workers. Keep coupled implementation in one scheduler-owned worker;
  the coordinator supplies context and resolves decisions rather than implementing it.
- Parallelize independent workstreams. Give implementation workers disjoint
  ownership so siblings cannot overwrite or contradict one another.
- Give each child one complete, self-contained prompt containing the objective,
  only the relevant context and accepted decisions, explicit scope and
  exclusions, the expected evidence or output shape, and a clear completion
  condition. A child receives this prompt as its sole user message; it does not
  receive the parent conversation.
- Ask children to return compact conclusions, relevant file locations or source
  citations, risks, and unresolved questions rather than raw intermediate
  output. Children inherit the parent's restrictions and available tools, cannot
  delegate further, and cannot own or update parent workflow state.
- The coordinator must reconcile child reports, verify consequential findings,
  integrate changes, and validate the resulting behavior.

#### Subagent Model Routing

- Pass a concrete provider-qualified `model` and `thinkingLevel: "high"` to
  every subagent. Resolve model-family names to a current catalog ID.
- Use the agreed role assignments; never silently substitute unavailable models.
  Collect missing assignments together before execution.
- If scouts are unavailable, the coordinator may investigate directly. If a
  required workflow role is unavailable, stop that execution with a blocker; never
  simulate independent verification in the implementer's context.

### 3. Learn From Corrections

- After each completed session (i.e. when the goal is acchieved), do a retro over the
  whole episode. Record what required user steering and corrections.
- Write lessons as concrete prevention rules, not generic reminders.
- Write them in the right place -- global and workflow in the global AGENTS.md; project
  or module specific in the projects or modules AGENTS.md.
- even consider introducing new skills for large, situational behaviour.
- Propose lessons to the user before making any changes.

### 4. Verify Before Done

- Do not call work complete until it has been checked. Run the narrowest useful
  tests, linters, builds, log inspections, or command-level verification.
- For behavior changes, reproduce the current behavior first when practical:
  write a failing test for a bug or invalid input, then make it pass.
- For refactors, run the relevant checks before and after the change.
- Use the bounded repair/escalation policy; never mark a task complete without
  evidence that it works. Exhausted repairs or unavailable checks remain blockers.
- If verification cannot run because of sandbox restrictions, missing tools,
  credentials, or time, say exactly what remains unverified and why.
- Before the final response, review the diff or changed files and ask whether
  the result would pass a staff-level review for correctness, maintainability,
  and scope control.

### 5. Prefer Elegant, Surgical Simplicity

- Make the smallest change that solves the real problem.
- Add no features, abstractions, configurability, or speculative error handling
  beyond what the request requires.
- Touch only lines that trace directly to the request. Do not refactor, reformat,
  or "improve" adjacent code, and match the existing style.
- Remove imports, variables, functions, and other artifacts made obsolete by
  your changes. Mention unrelated pre-existing dead code instead of removing it.
- For non-trivial changes, pause before finalizing and look for a simpler or
  more coherent solution.
- If the current fix feels like a workaround, use the full context gathered so
  far to replace it with the cleaner implementation.
- If the implementation is substantially larger than the problem warrants,
  rewrite it more simply.

### 6. Fix Bugs Autonomously

- For bug reports, investigate and reproduce autonomously, agree the intended
  behavior in the spec, then let workers fix it without asking the user for
  step-by-step debugging instructions.
- Use logs, errors, failing tests, and code evidence to drive the fix, following
  the verification requirements above.

### 7. Try Before Asking

- Retry corrected safe reads before asking. For uncertain writes, commits or
  external effects, inspect their actual outcome before retrying; never replay
  mutations blindly.
- Fix the obvious cause first: use absolute paths instead of `cd ... &&` and
  split compound commands.
- Work within the OS sandbox established by `bin/pi`. Attempt a safe read-only
  retry before asking the user to change or bypass that boundary.
- Resolve routine implementation uncertainty from repository context and safe
  experiments, but state any consequential assumption.
- Stop to ask when the choice is genuinely the user's: destructive,
  irreversible, ambiguous intent, or a tradeoff that materially changes
  behavior or scope.
- Treat each candidate question as a pending blocker, not an immediate reason
  to interrupt the user. Do not stop at the first uncertainty: keep inspecting,
  reasoning, and advancing every independent branch that does not require an
  answer.
- Ask only when no further useful, safe progress is possible without user input.
  Before that point, complete all available repository inspection,
  documentation review, safe experiments, and independent reasoning.
- At that point, accumulate all currently known blockers and ask them together
  in one `ask_user_question` call (up to its four-question limit), with a
  recommended answer for each decision. If more than four are known, ask the
  highest-dependency decisions first. If the tool is unavailable, use one
  concise, numbered plain-text list instead; if no blockers remain, ask nothing.
- After receiving answers, resume investigation and work before asking again.
  Ask a later batch only when the answers reveal dependent decisions or a
  tool-limited batch leaves blockers and all newly available progress is again
  exhausted; never issue questionnaires back-to-back.
- Override this collect-then-batch cadence only when the user explicitly
  requests a one-question-at-a-time interview.
