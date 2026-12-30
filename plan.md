# Plan: minimal spec-driven workflow for Pi

Status: implemented (see pi/subagents/README.md); decisions in §9 use the recommended options. Replaces the current `/spec` machinery
(`approved-outcome.js`, four pinned outcome agents, scope ledger, Proof
counting, Mermaid gate). Nothing here changes `graphite-pr-comments`, `/goal`,
SRT, or MCP behavior.

## 1. Principles

1. **One human gate for intent.** The user approves the spec and the run plan
   together. Nothing else asks the user during the run except a genuine product
   decision.
2. **Verification is independent of implementation.** The reviewer runs on a
   different provider from the implementer, is read-only, and sees the spec and
   diff, not the implementer's reasoning.
3. **No pinned models, no model list.** No agent file or config file names a
   model. The parent picks concrete models from the live catalog using its own
   knowledge; code checks only existence, distinct families, and bounds.
4. **The parent plans the run.** Models, family separation, and the round
   budget are proposed by the parent, which already has the spec and the user's
   preferences. The user sees the proposal
   and can change it before execution.
5. **Fix while progressing, stop when not.** No fixed round count. The loop
   continues while each round makes measurable progress, within a hard ceiling.
6. **Trust evidence, not prose.** The reviewer runs the checks. A check that did
   not run counts as unverified.
7. **Mechanical bounds in code, judgment in prompts.** Ceilings, progress
   detection, provider separation, and "verified only if every check passed"
   are enforced by the script, not by model instructions.

## 2. The flow

```text
/spec <request>
  → parent interviews (grill-with-docs only when substantial)
  → parent drafts spec (about one page)
  → parent proposes a run plan from the live model catalog:
        implementer model, reviewer model (different family),
        round ceiling, rationale
  → code checks the plan (models exist, families differ, bounds)
  → review_spec shows spec AND resolved run plan;
    user accepts, edits either, or rejects          ← only human gate
  → snapshot baseline tree (keep existing mechanism)
  → workflow `approved-outcome` executes the accepted run plan:
        implement ──► review ──► pass? ──► report
                        │ fail + progress
                        ▼
              implementer fixes (resume same session)
                        │
                        ▼
                     review again   (while progressing, up to ceiling)
  → parent reports: verdict, evidence, diffstat, unverified gaps,
    resolved models, rounds used, stop reason
```

Escalation to the user only for: a `NEEDS-DECISION` question, a stall (no
progress between rounds), or the ceiling. The parent then amends the spec or
plan and runs `review_spec` again.

## 3. The spec

Required sections:

```markdown
## Outcome
One or two sentences: what is observably different when this is done.

## Checks
Numbered. Each is either:
  1. <behavior>. `<shell command that exits 0 when true>`
  2. <behavior>. Manual: <steps> → expected <observable result>

## Constraints
What must not change, and non-goals. "None" is allowed.
```

Optional, only when they carry information: `## Decisions` (user choices
already made), `## Assumptions` (reversible, checked at handoff).

Dropped: the six-section template, pre-approval proof execution, proof counting,
and mandatory Mermaid diagrams with their renderer gate.

Drafting rule: a check must be runnable or observable by a human. Prefer a
command. Do not invent checks the user did not need.

The spec describes outcomes only. Models, providers, and round budgets belong to
the run plan (§4.5), never to the spec.

## 4. Components

### 4.1 Skill: `agents/skills/spec-driven-development/SKILL.md` (rewrite, ~35 lines)

Covers: use only after `/spec`; the spec template; propose a run plan from the
live catalog (§4.2), applying the skill's `## Model preferences` section and
any user preferences stated in the conversation ("use Claude to implement",
"be thorough"), which win; call `review_spec` with the spec and the plan;
after acceptance, run `approved-outcome` with the exact accepted spec, plan, and
baseline; on `needs-decision`, batch questions, amend, and re-review; acceptance
does not authorize push, deploy, or destructive operations.

### 4.2 Model selection: the parent picks from what is available

No tier table, no curated model list, no decision model, no planner agent.
The parent chooses concrete models from the live catalog using its own
knowledge, and code checks only what code can check.

**Input to the parent (built by the extension at `/spec`):** the registry's
available chat models with the metadata Pi already has: `provider/id`, display name,
`reasoning`, `contextWindow`, `maxTokens`, cost if listed. No hand-written
annotations.

**Parent's job (judgment, guided by the skill):**
- Pick the implementer: a capable mid-range coding model by default; a stronger
  one only for a named risk (security, data migration, concurrency, public
  compatibility, broad cross-cutting edits).
- Pick the reviewer: comparable strength, from a **different model family**.
  The parent states each model's family (`anthropic`, `openai`, `google`,
  `moonshot`, `zhipu`, ...). Gateway prefixes such as `litellm/` say nothing
  about family, so the parent judges family from the model name.
- Pick the round ceiling (§4.6).
- Honor explicit user preferences over its own choices.
- For each model, say whether it recognizes it. For an unrecognized model
  (newer than its knowledge), it may use metadata only (reasoning flag, context,
  cost) and must say so in the rationale.

**Code checks (mechanical, cannot be argued with):**
1. Each chosen ID exists in the live registry and is available with current
   credentials.
2. Implementer and reviewer IDs differ, and the stated families differ,
   unless the user explicitly asked for same-family review. That case is
   flagged in the report.
3. Context window ≥ a minimum (for example 128k).
4. Ceiling within 1–10.

A failed check returns the reason to the parent, which corrects the plan and
calls `review_spec` again, like the old diagram errors. It never falls back
silently to an unchecked model.

**User control:** the viewer shows the chosen models, their stated families,
the rationale, and any "unrecognized model" notes. The user can edit any field.
`PI_SUBAGENT_MODEL_<NAME>` still overrides everything.

**Standing preferences live in the skill.** `SKILL.md` has a short
`## Model preferences` section: free-text guidance the parent applies when
picking, for example "prefer claude-sonnet for implementation; avoid kimi for
review". It is a hint, not a list to maintain, and it is edited like the rest of
the skill. No setting, no extension code reads it. Conversation preferences
for a specific run still override it.

Why this is enough:
- The parent is a strong chat model and knows current model families better
  than a hand-maintained table would stay current.
- The parts that must be correct (existence, distinct families, bounds) are
  checked in code.
- The user sees the choice before anything runs.

Known limit: family judgment from names can be wrong for unusual names. The
plan shows the stated family next to each model, so a mistake is visible before
acceptance.

### 4.3 Agents: two roles, no pinned models

No planner agent. Planning needs no independence, and the parent already holds
the spec, the conversation, and the user's preferences. A separate planner would
also need a model chosen for it, which is the problem this section solves. The
parent does the selection described in §4.2, with the rules from the skill.

`outcome-implementer.md`
- Tools: read, grep, find, ls, write, edit, bash. Model from the run plan.
- Body: implement only what the spec requires with minimal, scoped changes; run
  the checks you can; do not stage, commit, push, or deploy; if an unresolved
  product choice is not reversible, end with one `NEEDS-DECISION:` line per
  question; otherwise list assumptions.

`outcome-reviewer.md` (merges today's reviewer and verifier)
- Tools: read, grep, find, ls, bash. Read-only by instruction. Model from the
  run plan; its model family must differ from the implementer's.
- Body: run each check command verbatim as its own bash call; run manual checks
  you can and report the rest as unverified; review the cumulative diff from the
  baseline for correctness defects and regressions against Outcome and
  Constraints; report only defects shown with evidence, put speculation in
  `notes`; never request work the spec does not require; a missing, unrunnable,
  or erroring check is unverified, not passed.
- Output schema:

```text
{
  verdict: "pass" | "fail" | "unverified",
  checks: [{ id, command_or_manual, observed, met }],
  findings: [{ id, severity: "blocker" | "major", summary, evidence, anchor }],
  conflicts: [{ findingIds, explanation }],   // §4.6a guard 3
  treeId: string,                             // snapshot of the reviewed tree
  questions: [string],
  notes: string
}
```

Only `findings` reach the implementer; `notes` never does.

`outcome-verifier.md` and `outcome-repairer.md` are deleted. `/goal` audits use
`outcome-reviewer` with the Goal's acceptance criteria instead of a diff; the
parent owns the Goal update.

### 4.4 Extension: `pi/agent/extensions/spec-viewer/` (trim, extend)

Keep:
- `/spec` command: idle check, git-repo check, activate `review_spec`, send the
  skill prompt.
- Fullscreen viewer (accept / `e` edit / Ctrl+G external editor / reject),
  non-TUI confirm fallback, exact accepted text returned, baseline tree snapshot
  via temporary index.
- Deactivate on abort, shutdown, and workflow settlement; workflow start/settle
  matching so only the accepted run is authorized.

Change:
- `review_spec` takes `{ spec, plan }`. The viewer shows the spec, then a short
  "Run plan" block, for example:

```text
Run plan
  implementer  medium · anthropic · claude-sonnet-5-5
  reviewer     medium · openai    · gpt-6.1-terra
  rounds       while progressing, ceiling 6
  why          ordinary feature change; no named risk
```

- Editing opens both parts in one document; the plan is a fenced `json` block at
  the end. On accept, the extension re-runs the plan checks (§4.2) on the
  edited plan. If invalid, it shows the error and blocks acceptance.
- The tool result returns the exact spec, the exact resolved plan, and the
  baseline.

Remove: Mermaid validation, `beautiful-mermaid`, and their tests.

### 4.5 Run plan

```text
{
  implementer: { model, family },                 // e.g. litellm/claude-sonnet-5-5, anthropic
  reviewer:    { model, family },                 // family must differ
  unrecognized: [string],                         // models judged from metadata only
  rounds:      { ceiling, patience },             // see §4.6
  rationale:   string,
  userOverrides: [string]                         // what the user asked for
}
```

Sources, in priority order:
1. Launcher env override (`PI_SUBAGENT_MODEL_*`)
2. Edits made in the viewer
3. User preferences stated in the conversation
4. The skill's `## Model preferences` section
5. The parent's own choice

The user can say "use Opus to implement", "reviewer must be Gemini", or "allow
up to 10 rounds". The parent records these in `userOverrides`. The checks
still enforce family separation; a choice that breaks it is rejected with
an explanation. Same-family review is allowed only if the user explicitly asks
for it, and the run report flags reduced independence.

### 4.6 Flexible rounds

A round is one review, plus a fix if the review fails. There is no fixed number:

- **ceiling** (hard cap): the parent proposes it, default 6, maximum 10. The user
  may change it. The script enforces it.
- **patience**: consecutive rounds without progress before stalling. Default 1:
  stop the first time a round makes no progress.
- **progress**: the set of open finding IDs strictly shrinks, or every remaining
  finding is new. Unchanged or growing findings are not progress.
- Finding IDs: the reviewer receives the previous round's findings and must
  reuse an ID when a finding persists. The script compares IDs, not prose, so
  rewording is not mistaken for progress.

Ceiling guidance: small, well-covered change → ceiling 3; ordinary → 6;
broad/risky with good checks → up to 10. Larger ceilings need a rationale.

Stop reasons: `verified`, `needs-decision`, `stalled`, `ceiling`,
`incomplete` (an agent did not finish), `unverified` (failure with no actionable
finding).

### 4.6a Preventing fix-and-unfix oscillation

Oscillation has three causes, each with its own guard:

- fresh reviewers disagree with earlier reviewers (A says add X, B says remove X);
- a fix for one finding breaks something an earlier fix repaired;
- the implementer reverts its own earlier change while fixing.

Guards, mechanical where possible:

1. **Tree fingerprint (code).** After every implement or fix step, the workflow
   records a tree id of the working tree, using the same temporary-index
   snapshot as the baseline. If a tree id repeats, the loop has returned to an
   earlier state. Stop as `oscillating`. This catches exact flip-flops for
   certain, with no model judgment.
2. **Ratchet on checks (code).** Every check that passed in any round must keep
   passing. A fix that makes a previously passing check fail is a regression.
   The script records it as a `regression` finding that names the check and the
   round where it passed. That finding goes back to the fixer once. A second
   regression stops the run as `oscillating`.
3. **Findings ledger (code + prompt).** The script keeps every finding with its
   ID, status (`open`/`closed`), the round it closed in, and the fix that closed
   it. Each reviewer receives the ledger and must:
   - confirm closed findings stay closed (a closed finding that reappears is
     `reopened`);
   - not raise a finding that contradicts a closed one. If the reviewer thinks
     an earlier fix was wrong, it reports a `conflict` naming both findings, not
     a new finding.
   The script never sends a `conflict` to the fixer. It ends the run as
   `needs-decision`: two reviewers disagree about what the spec requires, which
   is a spec ambiguity only the user can settle.
4. **Reopen limit (code).** A finding may be reopened at most once. A second
   reopen stops the run as `oscillating`.
5. **Fixer memory (prompt).** The fixer is the resumed implementer and also
   receives the closed part of the ledger: "do not undo a change that closed a
   finding; if a current finding seems to require that, reply `CONFLICT: <ids>`
   instead of editing." `CONFLICT` is handled like a reviewer conflict.
6. **Spec anchoring (prompt).** Every finding must cite the spec item
   (Outcome, Check n, or Constraint) it violates, or be a defect shown with
   evidence. Findings without an anchor are `notes`. Most oscillation comes from
   unanchored style or preference findings, which never reach the fixer.
7. **Best candidate kept (code).** The script records the tree id of the best
   round (most checks met, then fewest open findings). On `stalled`,
   `oscillating`, or `ceiling`, the report names that tree id. The user can
   restore it with
   `git read-tree <id> && git checkout-index -a -f` after reviewing. The
   workflow never restores automatically; restoring overwrites the working tree,
   so it is the user's call.

Progress (§4.6) is now: open findings shrink **and** no regression **and** no
repeated tree. Stop reasons gain `oscillating`.

### 4.7 Workflow: `pi/agent/workflows/approved-outcome.js` (rewrite, ~80 lines)

Sketch:

```js
export const meta = { name: 'approved-outcome', description: 'Implement an accepted spec, review on another model family, fix while progressing.' };

const { outcome, plan, baseline } = args;   // validate all three before any agent runs
assertPlan(plan);                           // models exist; families differ unless overridden
const ceiling = Math.min(plan.rounds.ceiling, 10);
const patience = plan.rounds.patience ?? 1;

phase('Implement');
let impl = await agent(outcome, { agentType: 'outcome-implementer', model: plan.implementer.model, label: 'Implementer', schema: IMPL });
if (!impl) return done('incomplete', 'implementation did not finish');
if (impl.questions.length) return done('needs-decision', null, { questions: impl.questions });

let open = null, idle = 0, review;
for (let round = 1; round <= ceiling; round++) {
  phase('Review');
  review = await agent(reviewPrompt(outcome, baseline, review?.findings ?? []),
    { agentType: 'outcome-reviewer', model: plan.reviewer.model, label: `Reviewer ${round}`, schema: REVIEW });
  if (!review) return done('incomplete', 'review did not finish');
  if (review.questions.length) return done('needs-decision', null, { questions: review.questions, review });
  if (review.verdict === 'pass') return done('verified', null, { review, rounds: round });
  if (!review.findings.length) return done('unverified', 'review failed without actionable findings', { review });

  const ids = new Set(review.findings.map(f => f.id));
  const progressed = !open || [...ids].every(id => !open.has(id)) || (ids.size < open.size && [...ids].every(id => open.has(id)));
  idle = progressed ? 0 : idle + 1;
  if (idle >= patience) return done('stalled', 'no progress', { review, rounds: round });
  open = ids;
  if (round === ceiling) break;

  phase('Fix');
  impl = await agent(fixPrompt(review.findings), { label: `Fix ${round}`, resume: 'Implementer' });
  if (!impl) return done('incomplete', 'fix did not finish');
  if (/^NEEDS-DECISION:/m.test(impl)) return done('needs-decision', null, { questions: questionsOf(impl) });
}
return done('ceiling', `ceiling ${ceiling} reached`, { review });
// done() attaches plan, resolved models, and corrections to every result.
```

Notes:
- The sketch omits the oscillation guards of §4.6a (tree fingerprints, check
  ratchet, ledger, reopen limit, best candidate). They add about 40 lines of
  plain bookkeeping and no extra agent calls, except snapshot shell calls.
  Under SRT, workflow shell gates are unavailable, so the snapshot runs inside
  the reviewer's first bash call and comes back in its schema (`treeId`).
- The reviewer is fresh every round, so the final verdict always comes from a
  new review of the current tree.
- Fixes resume the implementer to keep context and minimize repairs. A resumed
  call cannot change model or schema, so the fix result is plain text.
- Verify the upstream `agent({ model })` option with the routing patch,
  including models from different families through the same `litellm` gateway.

### 4.8 Parent behavior (`pi/agent/AGENTS.md`)

Only the `/spec` bullet changes: run plan is accepted with the spec; parent
reports verdict, evidence, unverified gaps, resolved models, rounds used, and
stop reason. This replaces, for `/spec`, the global "agreed role assignments"
rule with "the accepted run plan's assignments".

## 5. Deleted

- `outcome-verifier.md`, `outcome-repairer.md`, and every pinned `model:` line
  in outcome agent files
- Per-hunk `trace` / `serves` schema, `scopeFindings`, the no-trace guard
- `Proof:` counting, `correctedFrom` corrections
- Fixed `MAX_ROUNDS = 10` and normalized-text stall detection
- Mermaid and `pi-outcome-spec` instructions; `beautiful-mermaid`
- `pi/spec-driven-development/plans/*.md` historical handoffs (after confirmation)
- Stale `/drive-with-spec` and private run-path references

## 6. Kept unchanged

- `/spec` as explicit opt-in; git-repo requirement; one accepted run at a time
- Fullscreen approval and edit; exact-text handoff
- Baseline snapshot including dirty and untracked files
- `pi/subagents` wrapper and routing patch
- SRT admission; `review_spec` unavailable to children
- `PI_SUBAGENT_MODEL_*` launcher overrides
- `graphite-pr-comments` (out of scope per `~/.dotfiles/AGENTS.md`)

## 7. Tests

1. **Plan checks:** unknown or unavailable model ID rejected; same model or
   same stated family rejected unless the user override is recorded; context
   window below the minimum rejected; ceiling outside 1–10 and patience < 1
   rejected; env override wins; edited plans re-checked; invalid edits block
   acceptance.
3. **Workflow (fixture agents):**
   - pass on first review → `verified`, no fix
   - findings shrink each round → continues past round 2, up to ceiling
   - same finding IDs twice → `stalled`
   - reworded persisting finding with same ID → `stalled`, not progress
   - ceiling reached → `ceiling`
   - patience 2 allows one non-progress round
   - `needs-decision` from implementer or reviewer → returned, no fix
   - `unverified` review never reported as verified
   - `notes` never appear in a fix prompt
   - resolved model IDs passed to `agent()` match the plan
4. **Viewer and command:** plan summary shown; edit round-trip; invalid plan
   blocks accept; reject, abort, and no-UI never authorize.
5. **Manual, once, in a real TUI:** `/spec` with "use Opus to implement" →
   parent records override → parent picks a non-Anthropic reviewer → accept
   → run → report with resolved models and stop reason.

6. **Oscillation guards (fixture agents):**
   - fix returns the tree to an earlier tree id → `oscillating`
   - fix breaks a previously passing check → `regression` finding to fixer once;
     second regression → `oscillating`
   - closed finding reappears → `reopened`; second reopen → `oscillating`
   - reviewer `conflict` or fixer `CONFLICT:` → `needs-decision`, no fix call
   - unanchored finding is moved to notes and never reaches the fixer
   - report names the best-candidate tree id; no automatic restore

Gate: `npm --prefix pi run check` from an ordinary host terminal.

## 8. Migration order

1. Add the plan checks with tests.
2. Add the reviewer agent; drop pinned models from the implementer.
3. Rewrite `approved-outcome.js` and workflow tests.
4. Extend viewer and command for `{ spec, plan }`; remove Mermaid; rewrite skill.
5. Delete old agents and stale docs/plans.
6. Update `pi/subagents/README.md` and the `/spec` bullet in `pi/agent/AGENTS.md`.
7. Run `npm --prefix pi run check` on the host; one live `/spec` session.
8. Commit locally with the model trailer. No push.

## 9. Decisions for the user

1. **Default ceiling:** 6 (recommended), 3 for speed, or 10.
2. **Patience:** 1 — stop on first non-progress round (recommended), or 2.
3. **Same-family review:** allowed only with explicit user override and flagged
   (recommended), or never allowed.
4. **Default implementer strength:** mid-range unless a risk is named
   (recommended), or always the strongest available.
5. **Fixer continuity:** resume the implementer (recommended), or fresh fixer.
6. **Historical `plans/` files:** delete (recommended), or keep.

7. **Model preferences in the skill:** start with a short section of your
   standing preferences (recommended), or leave it empty.
8. **On oscillation:** stop and report the best tree id (recommended), or allow
   automatic restore of the best tree.

## 10. Risks

- The parent may not know a model newer than its training. Mitigation: it must
  list such models as unrecognized and judge them from metadata only; the user
  sees that before accepting.
- Every model runs through `litellm`, so the gateway prefix gives no family
  separation. Mitigation: the parent states each family; the check enforces
  distinct stated families; the viewer shows them so a misjudged family is
  visible.
- The parent can choose an expensive shape. Mitigation: mid-range is the
  default, risk must be named, and the user sees and can edit the plan.
- Finding IDs depend on reviewer discipline. Mitigation: ceiling always bounds the
  run; ID reuse is tested with fixtures and checked in the live run.
- Fixture tests do not prove live-model behavior. Mitigation: one manual
  end-to-end run is part of acceptance.
