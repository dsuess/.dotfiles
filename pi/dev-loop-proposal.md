# Pi dev loop: approve the outcome, not the work plan

Status: agreed design. Implementation lives only on `feature/spec-driven-development`; not deployed or approved for general use.

### Release checks

Use the routed parent by default when this branch is deployed; no test-only activation flag. Keep private role sessions, locks and checkpoints outside Stow and explicitly denied by SRT. Refuse same-checkout contention before agreement and suggest a separate Git worktree, never create one automatically. Verify parallel admission using actual linked Git worktrees. Exercise native private-state protection, ordinary requests, batched refinement, and restart after repair in disposable profiles. Existing configuration, merge, push and deployment are out of scope for this test run.

The command-palette input fixture bypasses Pi’s constructor. Initialize its overlay registry so the existing Escape, selection and focus assertions exercise Pi 1.7’s real overlay teardown. Verify with the focused tests and the full deterministic gate; do not change production palette behavior.

### Qualification scope

Use an isolated Pi 1.7 profile, separate temporary HOME and disposable Git fixture. Reuse `@shying/pi-graph@0.2.0`'s exported graph engine with a routed child executor; do not enable the package's default in-process agent nodes. Retain ephemeral public scouts. Qualify separate planner/worker Pi session IDs, fresh verifier contexts, bounded repair, the planner return edge, and deferred assumption questions. Use the existing Pi document confirmation for the exact spec: the installed `pi-tuicr` command reviews Git changes, not arbitrary spec revisions. No install, Stow, live settings edits or deployment for this branch.

Deterministic RPC and graph tests are under `pi/spec-driven-development/`. Live role assignments in the test profile are Sol (planner), Terra (implementer), Opus (verifier). Live qualification: exercise the exact-spec command through a real RPC parent, including injected regressions and independently checked CLI results. Batch unresolved product choices in one refinement editor, explicitly accept the amended spec, retain private author sessions and reverify independently. Use the native graph checkpoint plus one Pi branch pointer for crash recovery. Reopen the same conversation and validate the candidate under the graph lease before executing any resumed node; refuse uncertain in-flight effects. Qualify this by killing the RPC parent and testing both resumed repair and fail-closed drift. Qualify the natural-language handoff via a spec-only fenced draft; show the exact text for acceptance, never treat model text as permission. Require observations linked to executed verifier checks, and test against pre-existing staged, unstaged and untracked content. Session reuse alone is not crash recovery. A verified result is a local candidate, not a deployment or push.

## Entry point and names

- **Skill: `spec-driven-development`.** Pi can select it when a requested change warrants agreement on behavior and proof, including when a routine fix grows in scope. Questions, investigations and straightforward edits stay in normal Pi. Loading the skill starts a spec conversation, not implementation.
- **Extension: `pi-spec-driven-development`.** Runs the autonomous loop after explicit spec agreement, reusing the selected execution runtime.
- **Optional command: `/drive-with-spec`.** Add it only if a separate extension launcher is needed. It is not a prerequisite for skill selection and must not bypass spec agreement.

## The user-facing spec

| | Proposed agreement |
|---|---|
| Goal | Agree on a development outcome, leave Pi to work unattended, and return to a result whose evidence is easy to inspect. |
| Experience | Review one short document: goal, exclusions, and one to three before/after observations that would convince me it worked, including what must stay unchanged. After acceptance see progress without answering implementation questions. |
| Boundaries | Preserve unrelated work and existing permissions. Agreement does not authorize pushing, deploying, destructive action, or weakening the proof. |
| Proof | Observe an ordinary run with zero prompts after acceptance. Interrupt and resume another without duplicating work. Reject a passing but overbroad change. Never report an unverified outcome as complete. |
| Refinement | Receive one consolidated note if a consequential assumption, missing authority, or missing proof needs attention. Otherwise receive evidence, not an approval button. |

No filenames, libraries, model assignments, or task lists in the user-facing spec. “Interrupt a run and observe that it doesn't repeat a completed change” belongs there; how to induce the interruption does not.

## The loop behind the agreement

**Double brackets are interactive.** Everything else runs without user input, including a successful finish.

```text
[[ YOU + PI · BRAINSTORM → AGREE ON SPEC AND PROOF ]]
                         │
                         ▼
                  Private planner ◄──────────┐
                         │                   │ replan, not a user question
                         ▼                   │
               Implementer: build / repair ──┘
                         │ finish all safe work, then check assumptions
                         ▼
               Fresh verifier: test the candidate independently
                         │
                         ├─ fixable defect → same implementer (bounded)
                         ├─ technical blocker only → report unverified
                         ├─ both verdicts pass, no open crucial assumption → done
                         └─ crucial choices remain after safe work is exhausted
                                      ▼
                         [[ YOU + PI · ONE BATCH OF DECISIONS ]]
                         Apply answers together; revise and reverify as needed.
```

For substantial architectural uncertainty, explore alternatives with the parent during spec drafting. Do not add a design-review gate for ordinary tasks. Surface any material conflict between a project rule (e.g. mandatory cleanup) and the proposed exclusions here, not after approval. On refinement, review only what changed; an unchanged technical blocker may simply end the run as unverified.

- **Plan privately.** Map each outcome to work and a check. Default to one worker. Split only independent assignments; judge the integrated result, not the parts.
- **Proceed at risk of rework.** Pick ordinary implementation details without asking. For a reversible ambiguity, choose the narrowest interpretation and report the consequence if it affects users. If guessing would cross a boundary, leave that action undone and finish independent work. Never broaden permissions to keep the loop moving.
- **Check assumptions at build handoff.** As soon as the implementer finishes all safe work, it checks its provisional choices against the accepted spec, pre-existing code, tests and observable behavior. A test written to encode a guess proves the candidate behaves that way, not that the user wanted it. Resolve technical choices locally; send unresolved consequential choices to the parent, not directly to the user. No separate agent or assumption ledger.
- **Verify independently.** A fresh reviewer gets the agreed spec, starting point and candidate. It runs its own checks and inspects the change. Prefer a different model; settle model assignments and permitted fallbacks before the run. No silent substitution. The reviewer reports findings; it does not repair its own findings.
- **Repair autonomously.** Allow at most two repair rounds per accepted spec (three verifier passes total, including the initial one). Stop sooner on repeated or contradictory findings without new evidence. Replanning, restarting or changing reviewers does not replenish the budget. A repaired candidate needs fresh verification. Missing proof is not a pass.
- **Batch decisions before completion.** If reversing an assumption would materially change user-visible behavior, preserved data, scope or authority, and existing evidence does not settle it, explicit confirmation is required even on a green candidate. Keep the candidate provisional. The parent collects these choices across planner, implementer and verifier while independent checks and safe repairs finish. Present all known choices in one review: what was assumed or left undone, the observable difference, and a recommendation for each. Apply answers together and check the resulting candidate against the agreed behavior. Ask again only if the answers reveal a genuinely new dependent decision after all other safe work is exhausted. A technical blocker alone is a report, not a questionnaire.

## Two verdicts, not one test score

| Candidate | Correctness | Minimality | Disposition |
|---|---|---|---|
| Demonstrated agreed outcome, necessary changes only, no crucial open choice | Pass | Pass | Report and finish |
| Green suite, no evidence for promised user path | Unproven | Either | Obtain proof or report blocked |
| Resume works, but now exposes an unrequested retry setting | Pass | Fail | Remove setting and recheck |
| Proposed fix changes unrelated defaults | Either | Fail | Repair without undoing pre-existing user work |

Minimal means one coherent change, including necessary tests and documentation, not the fewest lines. Ask what can be removed without losing the agreed outcome or its proof. A model verdict is judgment, not a guarantee: show what was actually observed.

### What can block, and what cannot

A blocking finding names an agreed outcome, exclusion or applicable repository constraint, shows a concrete violation on this candidate, and describes the consequence. Minimality is not a license to redesign: an unrelated public retry setting is a blocker; a preferred helper name or another equally simple implementation is not. Return all material findings together. If both verdicts pass, no crucial assumption awaits confirmation, and only style preferences remain, finish immediately. No review quota, style cleanup or extra pass to see if another reviewer agrees.

| Failure mode | Response / pilot example |
|---|---|
| Serial questions or a silent guess | Seed three ambiguities: one answered by pre-existing code and two requiring product judgment. Expect zero mid-build prompts, both product choices in one refinement even with green tests, and no question about the code-resolved fact. Reject one assumption and confirm the changed behavior is reverified. |
| Moving goalposts or oscillation | Inject a rename suggestion into an otherwise passing review: **zero repairs**. If two reviewers alternately demand opposite fixes without new evidence, stop; do not ask a third to break the tie. If required behavior is still in doubt, report unverified. |
| False green | Label claims **observed**, **inferred** or **unverified**. Pair a boundary check with its positive user/system result: a successful image build does not demonstrate that the configured user can write its cache. If the real check is unavailable, report the missing proof; don't ask the implementer to make a mock pass. |
| Scope expands under cover of autonomy | A technically plausible redesign is not user consent. Continue reversible work inside the spec; bring a materially different outcome to refinement only if it is necessary. Never silently expand authority. |
| Reviewer alters the candidate, or someone edits during verification | Evidence applies only to what was checked. Discard stale proof; preserve user changes. If the candidate won't stabilize, stop as blocked rather than chasing it. |

## Resume and visibility without a record-keeping project

Use the selected runner's **existing** private sessions/checkpoints for operational continuity and its live status for visibility (e.g. `Verifying · checking restart behavior`). Show evidence in the result. **Deferred:** a custom durable run store, decision/evidence ledgers, committed stage documents, review archives and historical reporting. No new record-keeping subsystem in v1.

On resume, compare the actual checkout with the last safely identifiable candidate before continuing. Never infer a completed edit or remaining repair budget merely from an agent's recollection. If native state cannot establish what is safe to repeat, stop as interrupted/unverified; do not restart a writer or reset its budget. Resume the work when possible, not an uncertain side effect. No promise that work continues while Pi is closed.

## Smallest delivery plan

| Slice | Demonstration | Deliberately excluded |
|---|---|---|
| One complete run | A planner, an authorized implementer, and a fresh verifier finish a real bug fix; a green but overbroad candidate is rejected. | General scheduler, voting, dashboards |
| One interrupted run | Close during work, resume, preserve unrelated edits, do not repeat a completed change or rely on stale proof. | Full conversation replay, workflow database |
| Realistic pilot | Count post-acceptance prompts, false passes and unnecessary changes. Try a task with two independent parts before adding parallelism. Confirm ordinary Pi startup remains independent of the workflow. | Making every Pi conversation use this loop |

Local precedent: commit `2a8571f` introduced a similar workflow; `9134faf` removed it and records a startup failure caused by an import from the removed extension. Public subagents are documented as ephemeral inspection scouts. Reuse the launch mechanics, not the retired role instructions; don't restore the old scheduler wholesale or treat a scout as an authorized writer.

**Pilot decision:** Can you leave after accepting a real spec, then tell in under a minute what changed, what proved it, what stayed unchanged and whether anything needs your judgment? If not, simplify the experience before adding orchestration.

## Implementation recommendation: reuse execution wiring, not a second agent platform

**Recommendation:** use a fixed graph with three distinct child roles. Persist the roles that benefit from continuity, not the ones whose job depends on independence. Keep spec discussion and refinement with the parent: delegating those stages would force the user to re-explain intent. A successful run needs three child invocations, not a standing team.

### Roles and handoffs (new briefs, written from scratch)

| Stage | Agent and lifetime | Receives → produces |
|---|---|---|
| Agree / refine | Parent Pi conversation; only user-facing agent | Goal, examples and exclusions → explicitly accepted spec revision and proof criteria. Refinement presents evidence and consequences, not worker questions verbatim. |
| Plan / replan | Separate planner; private, persistent per run; no source writes | Accepted spec + repo observations → short checklist linking outcomes, proposed work and discriminating checks. Reopen only for a material change of approach or an accepted spec amendment, not for every repair. |
| Build / repair | Separate implementer; private, persistent per run; only writer | Spec + current plan → integrated candidate, checks and consequential assumptions. Send ordinary findings back to this same thread; no replanning or rediscovery by default. |
| Verify | New isolated verifier **each pass**; preferably a different model; no authoring | Accepted spec, baseline and candidate, access to run independent checks → observed evidence per outcome, separate scope judgment, actionable findings or a named proof blocker. No planner/implementer transcript, self-grade, or prior verifier verdict. |
| Route / finish | Coordinator logic, not another model | Route findings to the implementer, changed approach to the planner, blocked decisions to refinement, or verified evidence to the parent. No unconditional human gate at the end. |

**Persistence is a performance choice, not authority.** Reopen a role's private session on demand; don't keep a process alive between stages. Bind session identity to run, role, checkout and spec revision. On an agreed amendment, explicitly supply the delta and retire superseded instructions/checks; start fresh if the old context conflicts. On restart, inspect the actual workspace and outstanding effects *before* sending either role its next assignment. If a thread is lost or too large, reconstruct from the accepted spec, last plan, candidate and outstanding findings. A lost thread must never imply a lost edit or a repeated command. Never carry threads into another run or use them as verification evidence.

### Extension comparison — what actually changes the decision

Documentation review only; no package was installed or executed. Package recovery promises concern agent state, not exactly-once edits to a checkout.

| Candidate | What it would save | Why use it or pass |
|---|---|---|
| [`@shying/pi-graph`](https://cdn.jsdelivr.net/npm/@shying/pi-graph@0.2.0/README.en.md) | Named `thread` contexts for planner and implementer, `isolated` verifier, conditional edges, human nodes, limits and checkpoints | **First choice for the graph.** Its [example](https://cdn.jsdelivr.net/npm/@shying/pi-graph@0.2.0/examples/coding-review.json) needs a different verifier input, executable proof and no end approval. Its [architecture](https://cdn.jsdelivr.net/npm/@shying/pi-graph@0.2.0/docs/ARCHITECTURE.md) defaults to in-process SDK nodes; prove a supported route through our sandbox, not just a tool allowlist. |
| [pi-durable-subagents](https://pi.dev/packages/pi-durable-subagents) | Same-session restart, spawned Pi processes, writer serialization, fault-injection suite | **Strongest alternative for persistent execution.** Inspect first if the graph executor cannot be routed. Docs target Pi 1.0.x; check compatibility with local 1.7, validate child authority on reconnect and prevent orphan execution after controller loss. Don't adopt a separate service merely to save two threads. |
| [pi-agents](https://raw.githubusercontent.com/mavam/pi-agents/main/docs/graphs.md) | Durable named agents can receive follow-ups even after a group finishes | Better for an ongoing team. Dependency edges carry predecessor messages; no conditional edges/loops. A naïve review edge feeds the implementer report to the verifier, and we would still own repair routing. |
| [@zhushanwen/pi-subagent-workflow](https://pi.dev/packages/@zhushanwen/pi-subagent-workflow) | Spawned children, messaging, workflow resume, planner/coder/reviewer roles | Closest role vocabulary. Built-in roles default to host tool scope rather than explicit per-role allowlists; script management and recursive delegation are unnecessary. Do not adopt those prompts as replacement skills. |
| [pi-subagents (nicopreme)](https://pi.dev/packages/pi-subagents) | Saved workflows, worker/reviewer roles, foreground and detached background execution | Good for ad hoc delegation; exposes a `subagent` tool that overlaps our scout interface. Its foreground SDK and detached runner are both additional execution paths to qualify. |
| [@tintinweb/pi-subagents](https://raw.githubusercontent.com/tintinweb/pi-subagents/master/docs/workflows.md) | Scripted loops, named tasks, progress and resumable workflow calls | Good when the graph is discovered dynamically. Here the graph is fixed; model-authored orchestration and an additional fleet UI solve a different problem. |

### Local reuse and required changes

| Existing piece | Keep | Change only if needed for this loop |
|---|---|---|
| Spec interaction | Parent chat, existing question UI, configured `pi-tuicr` document review | Bind user agreement to the exact revision. Write the spec and role instructions from the briefs above, not old spec skills or package defaults. No global prompt change; no new public skill is required for private roles. |
| Child execution (`pi/agent/extensions/subagent/runtime.js`) | Reuse model selection, tool-event stream, cancellation and routed child admission. Public scouts remain ephemeral. | If using the local runner, add a private workflow session create/reopen path: today it always passes `--no-session` and `--no-skills`. Supply role briefs explicitly. Use per-role tool permissions, deny questions and nesting, and bound execution time. Don't make public scouts persistent. |
| Model selection | Reuse configured provider/model selection; the existing workflow role slots are currently unset | Resolve planner, implementer and verifier routes before acceptance. Reopen the right role on repair; never silently substitute a model. |
| Run state and status | Use the chosen runner's checkpoint/status mechanism; native Pi status/session entry can link back to it | Use native state only if it distinguishes runs, spec revisions, candidates and remaining attempts without letting workers rewrite authority. A fork or second pane cannot become a second writer. If native resume is insufficient, expose the limitation rather than adding a record store in v1. |
| Candidate and evidence | Reuse suitable Git snapshot primitives and actual child tool results | Prompt-timed, text-limited `/tree` snapshots are not the candidate oracle. Preserve dirty baseline/staging; verify the complete candidate, capture real check results and invalidate evidence on drift. No implicit `/tree` restore. |

**Selection test after approval:** run the same repair-and-restart scenario on a disposable checkout. The first implementer makes a functional but overbroad change. The verifier must flag it independently. Restart Pi; show the *same implementer session* receives just the repair brief, an unnecessary planner call is skipped, and a *different fresh verifier session* checks the new candidate. Then amend the spec and demonstrate the planner resumes on the new revision. Check zero prompts after each agreement, no child access to other role records, real routed tool execution (also with parent sandbox off), bounded cancellation, and no replay of an uncertain edit. If `pi-graph` passes via supported interfaces, use it. If not, check `pi-durable-subagents` against the same bar. If neither fits without a fork or a second authority model, extend the local runner privately and use a small coordinator. **Choose one runtime; don't stack the packages.**

## Gemini review: failure cases to add to the pilot

Independent review by `litellm/gemini-4-carbon`. These are design constraints and tests, not mandates for a particular store or scheduler.

| Risk | Discriminating check |
|---|---|
| Repair mistakes existing edits for scope creep | Start with staged, unstaged and untracked user changes, including an edit in a target file. Detect the worker's extra setting across the whole candidate, preserve the user's changes and staging, and don't overwrite ambiguous edits after resume. |
| Checkpoints describe the graph, not actual file effects | Kill the run after an edit but before the stage finishes. Reconcile the partial candidate instead of rerunning the command. Interrupt after build and before verification: skip the worker if the candidate is unchanged. |
| Evidence is stale, altered, or merely asserted | Give the verifier passing mocked tests and a broken user path. Have a check rewrite a tracked snapshot. Neither is a verified result. Tie observed proof to the specific candidate; sandbox-denied proof is blocked, not a reason to weaken the check. |
| Recovery state is changed by workers, navigation or a second pane | Restore conversation history or open another session on the same checkout. Old state cannot silently certify today's tree or start a competing writer. |
| Unattended means indefinitely waiting | Induce a questionnaire attempt, watch-mode test and contradictory repair feedback. No user prompt; stop stalled or non-progressing work and report the reason. |
| An optional feature becomes a startup dependency | Preflight model routes as part of initial agreement. Start ordinary Pi without the workflow present; unrelated tools and conversations must still work. |

## Visonic lessons used here

In `~/src/visonic/`, `.claude/skills/alignment-clamps/SKILL.md` pairs boundary checks with positive outcomes; `AGENTS.md` distinguishes observed, inferred and unverified claims. Borrow both, not the staged document cycle in `docs/engineering/README.md`. Two cases under `docs/engineering/reviews/` motivate the pilot: `manager-performance-scope-incident-review.md` distinguishes technical readiness from consent; `security-independent-runtime-review.md` shows why actual runtime behavior needs an independent check.

## Research informing the design

| Source | Decision it informs |
|---|---|
| [GitHub: Spec Kit](https://github.blog/ai-and-ml/generative-ai/spec-driven-development-with-ai-get-started-with-a-new-open-source-toolkit/) | Separate specify from plan; don't copy per-phase human approval. |
| [Kiro: Specs](https://kiro.dev/docs/specs/) | Name current, expected and unchanged behavior. |
| [Böckeler: Comparing spec-driven tools](https://martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html) | Anchor this task in a spec without making specs the permanent source for every line of code. |
| [Anthropic: Building effective agents](https://www.anthropic.com/engineering/building-effective-agents) | Combine worker and evaluator patterns; start simple. |
| [Aider: Architect and editor modes](https://aider.chat/docs/usage/modes.html) | Separate jobs without requiring another human turn. |
| [OpenAI: Harness engineering](https://openai.com/index/harness-engineering/) | Review and repair locally; keep progress outside chat memory. |
| [Anthropic: Demystifying evals](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents) | Grade the observed outcome, not claims in a transcript. |
| [SWE-bench: Evaluation overview](https://www.swebench.com/SWE-bench/) | Test on real issues with reproducible checks. |
| [Google: Small changes](https://google.github.io/eng-practices/review/developer/small-cls.html) | Judge cohesion and scope rather than line count. |
| [LangGraph: Persistence](https://docs.langchain.com/oss/python/langgraph/durable-execution) | Save enough state for recovery; no need to adopt the framework. |
| [Temporal: Workflow definitions](https://docs.temporal.io/workflow-definition) | Distinguish restoring control flow from repeating external work. |
| [SWE-agent: Output files](https://swe-agent.com/latest/usage/trajectories/) | Keep observations inspectable without making traces the normal interface. |
