export const meta = {
  name: 'approved-outcome',
  description: 'Implement an accepted spec, review it on another model family, and fix while making progress.',
};

const outcome = args?.outcome;
const plan = args?.plan;
const baseline = args?.baseline;
const TREE = /^[0-9a-f]{40,64}$/;
if (typeof outcome !== 'string' || !outcome.trim()) throw new Error('An accepted spec is required');
if (typeof baseline !== 'string' || !TREE.test(baseline)) throw new Error('A baseline tree id from spec acceptance is required');
const role = r => r && typeof r.model === 'string' && r.model.includes('/') && typeof r.family === 'string' && r.family.trim();
if (!plan || !role(plan.implementer) || !role(plan.reviewer)) throw new Error('An accepted run plan with implementer and reviewer models is required');
if (plan.implementer.model === plan.reviewer.model) throw new Error('Implementer and reviewer must be different models');
const ceiling = plan.rounds?.ceiling, patience = plan.rounds?.patience ?? 1;
if (!Number.isInteger(ceiling) || ceiling < 1 || ceiling > 10) throw new Error('Run plan round ceiling must be an integer from 1 to 10');
if (!Number.isInteger(patience) || patience < 1) throw new Error('Run plan patience must be a positive integer');

// Numbered items under `## Checks`; verified needs a met entry for each.
const checksSection = /^## Checks[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(outcome)?.[1] ?? '';
const checkItems = [...checksSection.matchAll(/^\s*(\d+)\.\s+(.+)$/gm)].map(m => ({ id: Number(m[1]), text: m[2].trim(), manual: /Manual:/.test(m[2]) }));
const checkCount = checkItems.length;
const manualIds = new Set(checkItems.filter(c => c.manual).map(c => c.id));

const strings = { type: 'array', items: { type: 'string' } };
const REVIEW = {
  type: 'object', additionalProperties: false,
  required: ['verdict', 'treeId', 'diffstat', 'checks', 'outcome', 'minimality', 'findings', 'conflicts', 'questions'],
  properties: {
    verdict: { enum: ['pass', 'fail', 'unverified'] },
    treeId: { type: 'string', pattern: '^[0-9a-f]{40,64}$' },
    diffstat: { type: 'string' },
    checks: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['id', 'check', 'observed', 'met'],
      properties: { id: { type: 'integer', minimum: 1 }, check: { type: 'string' }, observed: { type: 'string' }, met: { type: 'boolean' },
        manualObservation: { type: 'object', additionalProperties: false, required: ['tree', 'sourceTree', 'diff', 'observed', 'basis'], properties: {
          tree: { type: 'string', pattern: '^[0-9a-f]{40,64}$' }, sourceTree: { type: 'string', pattern: '^[0-9a-f]{40,64}$' }, diff: { type: 'string', minLength: 1 }, observed: { type: 'string', minLength: 1 }, basis: { type: 'string', minLength: 1 },
        } },
      },
    } },
    outcome: { type: 'object', additionalProperties: false, required: ['covered', 'evidence'],
      properties: { covered: { type: 'boolean' }, evidence: { type: 'string', minLength: 1 } },
    },
    minimality: { type: 'object', additionalProperties: false, required: ['minimal', 'evidence'],
      properties: { minimal: { type: 'boolean' }, evidence: { type: 'string', minLength: 1 } },
    },
    findings: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['id', 'severity', 'anchor', 'summary', 'evidence'],
      properties: { id: { type: 'string', minLength: 1 }, severity: { enum: ['blocker', 'major'] }, anchor: { type: 'string' }, summary: { type: 'string' }, evidence: { type: 'string' } },
    } },
    conflicts: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['findingIds', 'explanation'],
      properties: { findingIds: strings, explanation: { type: 'string' } },
    } },
    questions: strings,
    notes: { type: 'string' },
  },
};

// The cumulative candidate since acceptance, untracked files included, via a temporary index.
const diffCommand = `(D=$(mktemp -d) && { cp "$(git rev-parse --git-path index)" "$D/index" 2>/dev/null || true; } && export GIT_INDEX_FILE="$D/index" && git add -A && echo "TREE $(git write-tree)" && git diff --cached --stat ${baseline} && git diff --cached ${baseline}; s=$?; rm -rf "$D"; exit $s)`;
const questionsOf = text => [...String(text ?? '').matchAll(/^NEEDS-DECISION:\s*(.+)$/gm)].map(m => m[1].trim());
const manualHistory = () => JSON.stringify([...manualEvidence.values()]);
const validManual = (review, c) => c.manualObservation && manualIds.has(c.id) && c.manualObservation.tree === review.treeId && (c.manualObservation.sourceTree === review.treeId || manualEvidence.get(c.id)?.tree === c.manualObservation.sourceTree);
const conflictOf = text => /^CONFLICT:\s*(.+)$/m.exec(String(text ?? ''))?.[1].trim();
const list = items => items.map(f => `- ${f.id} [${f.severity}] (${f.anchor}) ${f.summary}${f.evidence ? `\n  Evidence: ${f.evidence}` : ''}`).join('\n');

// Findings ledger (§4.6a): every finding seen, open or closed.
const ledger = new Map();
const closed = () => [...ledger.values()].filter(f => f.status === 'closed');
const ledgerText = () => {
  const open = [...ledger.values()].filter(f => f.status === 'open');
  return [
    open.length ? `Open findings from the previous review (reuse the id if one persists):\n${list(open)}` : '',
    closed().length ? `Closed findings (must stay closed; a recurrence keeps its id):\n${list(closed())}` : '',
  ].filter(Boolean).join('\n\n');
};
const reviewPrompt = round => `${outcome}

Review round ${round}. Run this command first, as its own bash call; its first line is the tree id to return as \`treeId\`, the rest is the candidate diff against the accepted baseline:
${diffCommand}
For more of one file, run \`git diff ${baseline} -- <path>\` or read the file.

${ledgerText() || 'No earlier findings.'}

Earlier direct manual observations (check id, tree, observed result, inspection basis):
${manualHistory() || 'None.'}
Reuse one only for an unchanged relevant delta; return its current-tree manualObservation evidence as instructed. Never claim you directly repeated an earlier observation.

Return outcome coverage and complete-diff minimality assessments, including evidence for each. A material coverage gap is a specification problem, not an implementation finding.`;
const fixPrompt = (findings, regressions) => `Fix only these review findings, then rerun the affected checks:
${list([...regressions, ...findings])}

${closed().length ? `These findings were closed by earlier changes. Do not undo the changes that closed them:\n${list(closed())}\n\n` : ''}If a finding can only be fixed by undoing one of those changes, do not edit; end your report with \`CONFLICT: <finding ids>\` and why. If a product choice is unresolved, end with one \`NEEDS-DECISION: <question>\` line per question.`;

let review, rounds = 0, best;
const passed = new Map(); // check id -> round it first passed
const manualEvidence = new Map(); // check id -> prior direct observation for delta review
let regressionCount = 0;
const trees = [];
const done = (disposition, reason, extra = {}) => ({
  disposition, ...(reason ? { reason } : {}), rounds, plan,
  models: { implementer: plan.implementer.model, reviewer: plan.reviewer.model },
  ...(review ? { review, diffstat: review.diffstat } : {}),
  ...(best && disposition !== 'verified' ? { bestTree: best.tree, bestRound: best.round } : {}),
  findings: [...ledger.values()],
  ...extra,
});

phase('Implement');
let impl = await agent(outcome, { agentType: 'outcome-implementer', model: plan.implementer.model, label: 'Implementer' });
if (impl === null) return done('incomplete', 'Implementation did not finish');
if (questionsOf(impl).length) return done('needs-decision', null, { questions: questionsOf(impl), implementation: impl });

let idle = 0;
for (let round = 1; round <= ceiling; round++) {
  rounds = round;
  phase('Review');
  review = await agent(reviewPrompt(round), { agentType: 'outcome-reviewer', model: plan.reviewer.model, label: `Reviewer ${round}`, schema: REVIEW });
  if (review === null) return done('incomplete', 'Review did not finish');
  if (review.questions.length) return done('needs-decision', null, { questions: review.questions });
  if (!review.outcome.covered) return done('needs-decision', 'The accepted checks do not cover the Outcome', {
    questions: [`Revise the Outcome or Checks to close this coverage gap: ${review.outcome.evidence}`],
  });
  if (review.conflicts.length) return done('needs-decision', 'Reviewers disagree with an earlier fix', {
    questions: review.conflicts.map(c => `${c.findingIds.join(', ')}: ${c.explanation}`),
  });

  // Guard 1: a tree seen before means the fix changed nothing or flipped back.
  const seenAt = trees.indexOf(review.treeId);
  if (seenAt === trees.length - 1 && seenAt >= 0) return done('stalled', 'The fix did not change the working tree');
  if (seenAt >= 0) return done('oscillating', `The working tree returned to its state in round ${seenAt + 1}`);
  trees.push(review.treeId);

  // Guard 2: a check that passed earlier must keep passing.
  const regressions = [];
  for (const c of review.checks) {
    if (c.met && !passed.has(c.id)) passed.set(c.id, round);
    else if (!c.met && passed.has(c.id)) regressions.push({ id: `regression-check-${c.id}`, severity: 'blocker', anchor: `Check ${c.id}`, summary: `Check ${c.id} passed in round ${passed.get(c.id)} and fails now`, evidence: c.observed });
  }
  if (regressions.length && ++regressionCount > 1) return done('oscillating', 'A fix broke a previously passing check again', { regressions });

  // Guard 6: findings without a spec anchor are notes and never reach the fixer.
  const findings = review.findings.filter(f => f.anchor.trim());

  const met = review.checks.filter(c => c.met).length;
  if (!best || met > best.met || (met === best.met && findings.length < best.open)) best = { tree: review.treeId, round, met, open: findings.length };

  const allMet = review.checks.length >= checkCount && review.checks.every(c => c.met);
  const invalidManual = review.checks.find(c => c.manualObservation && !validManual(review, c));
  for (const c of review.checks) if (c.manualObservation && c.met && !invalidManual) manualEvidence.set(c.id, { id: c.id, tree: c.manualObservation.sourceTree, observed: c.manualObservation.observed, basis: c.manualObservation.basis });
  if (review.verdict === 'pass' && !findings.length && !regressions.length) {
    if (!allMet) return done('unverified', 'Review passed, but not every check has a met result', { checks: review.checks });
    if (invalidManual) return done('unverified', 'Manual evidence does not identify the reviewed tree and a valid observation source', { checks: review.checks });
    return review.minimality.minimal ? done('verified') : done('unverified', 'Minimality was not established', { minimality: review.minimality });
  }
  if (!findings.length && !regressions.length) return done('unverified', 'Review did not pass and reported no actionable findings');

  // Guards 3 and 4: ledger with reopen limit.
  const now = new Set(findings.map(f => f.id));
  const before = new Set([...ledger.values()].filter(f => f.status === 'open').map(f => f.id));
  for (const f of ledger.values()) if (f.status === 'open' && !now.has(f.id)) Object.assign(f, { status: 'closed', closedIn: round });
  let reopened = false;
  for (const f of findings) {
    const known = ledger.get(f.id);
    if (known?.status === 'closed') {
      reopened = true;
      if (++known.reopened > 1) return done('oscillating', `Finding ${f.id} was reopened twice`);
    }
    ledger.set(f.id, { ...f, status: 'open', reopened: known?.reopened ?? 0, firstSeen: known?.firstSeen ?? round });
  }

  // Progress (§4.6): open findings strictly shrank or are all new, and nothing reopened.
  // Regressions have their own limit (one fix attempt), so they do not count against patience.
  const shrank = [...now].every(id => before.has(id)) && now.size < before.size;
  const allNew = [...now].every(id => !before.has(id));
  idle = round > 1 && !((shrank || allNew) && !reopened) ? idle + 1 : 0;
  if (idle >= patience) return done('stalled', 'No progress since the previous round');
  if (round === ceiling) break;

  phase('Fix');
  impl = await agent(fixPrompt(findings, regressions), { label: `Fix ${round}`, resume: 'Implementer' });
  if (impl === null) return done('incomplete', 'Fix did not finish');
  if (questionsOf(impl).length) return done('needs-decision', null, { questions: questionsOf(impl) });
  const conflict = conflictOf(impl);
  if (conflict) return done('needs-decision', 'A fix would undo an earlier fix', { questions: [conflict] });
}
return done('ceiling', `Not verified after ${ceiling} rounds`);
