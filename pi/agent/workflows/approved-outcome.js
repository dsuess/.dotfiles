export const meta = {
  name: 'approved-outcome',
  description: 'Implement an approved outcome, then review and verify it, repairing until verified or stalled.',
};

const outcome = args?.outcome;
if (typeof outcome !== 'string' || !outcome.trim()) throw new Error('An approved outcome is required');
const baseline = args?.baseline;
if (typeof baseline !== 'string' || !/^[0-9a-f]{40,64}$/.test(baseline)) throw new Error('A baseline tree id from spec acceptance is required');

const MAX_ROUNDS = 10;
const proofCount = (outcome.match(/^\s*Proof:/gim) ?? []).length;
const questionsOf = text => [...String(text ?? '').matchAll(/^NEEDS-DECISION:\s*(.+)$/gm)].map(m => m[1].trim());
const strings = { type: 'array', items: { type: 'string' } };
const REVIEW = {
  type: 'object', additionalProperties: false, required: ['passed', 'findings', 'questions', 'diffstat', 'trace'],
  properties: {
    passed: { type: 'boolean' }, findings: { type: 'string' }, questions: strings, notes: { type: 'string' }, diffstat: { type: 'string' },
    trace: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['file', 'change', 'serves'],
      properties: { file: { type: 'string' }, change: { type: 'string' }, serves: { type: 'string' } },
    } },
  },
};
// The cumulative candidate diff since acceptance, including untracked files, from a temporary index.
const diffCommand = `(D=$(mktemp -d) && { cp "$(git rev-parse --git-path index)" "$D/index" 2>/dev/null || true; } && export GIT_INDEX_FILE="$D/index" && git add -A && git diff --cached --stat ${baseline} && git diff --cached ${baseline}; s=$?; rm -rf "$D"; exit $s)`;
const reviewBrief = round => `Review round ${round}. Baseline tree: ${baseline}. Run this command first, as its own bash call; its output is the candidate diff and your review input:\n${diffCommand}\nFor more of one file, run \`git diff ${baseline} -- <path>\` or read the file.`;
const scopeFindings = trace => trace.filter(t => !String(t.serves ?? '').trim())
  .map(t => `scope: ${t.file}: ${t.change} serves no approved Scenario, Unchanged or Verification item. Remove it.`).join('\n');
const VERIFY = {
  type: 'object', additionalProperties: false, required: ['passed', 'scenarios', 'findings', 'questions'],
  properties: {
    passed: { type: 'boolean' }, findings: { type: 'string' }, questions: strings, notes: { type: 'string' },
    scenarios: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['scenario', 'command', 'observed', 'met'],
      properties: {
        scenario: { type: 'string' }, command: { type: 'string' }, observed: { type: 'string' }, met: { type: 'boolean' },
        correctedFrom: { type: 'string' },
      },
    } },
  },
};

const corrections = [];
const seen = new Set();
const needsDecision = (questions, extra) => ({ disposition: 'needs-decision', questions, ...extra });

phase('Implement');
let implementation = await agent(outcome, { agentType: 'outcome-implementer', label: 'Implementer' });
let review, verification;

for (let round = 1; round <= MAX_ROUNDS; round++) {
  if (implementation === null) return { disposition: 'incomplete', reason: 'Implementation did not finish', round };
  const asked = questionsOf(implementation);
  if (asked.length) return needsDecision(asked, { implementation, round });

  phase('Review');
  review = await agent(`${outcome}\n\n${reviewBrief(round)}`, { agentType: 'outcome-reviewer', label: `Reviewer ${round}`, schema: REVIEW });
  if (review === null) return { disposition: 'unverified', reason: 'Review did not finish', implementation, round };
  if (review.questions.length) return needsDecision(review.questions, { implementation, review, round });

  if (review.diffstat.trim() && !review.trace.length) return { disposition: 'unverified', reason: 'Review returned no scope trace for a non-empty diff', implementation, review, round };

  verification = undefined;
  // A change that serves no approved item fails the round even when the reviewer passed it.
  const scope = scopeFindings(review.trace);
  let findings = [scope, review.passed ? '' : review.findings].filter(f => f.trim()).join('\n');
  if (review.passed && !scope) {
    phase('Verify');
    verification = await agent(`${outcome}\n\nVerification round ${round}.`, { agentType: 'outcome-verifier', label: `Verifier ${round}`, schema: VERIFY });
    if (verification === null) return { disposition: 'unverified', reason: 'Verification did not finish', implementation, review, round };
    corrections.push(...verification.scenarios.filter(s => s.correctedFrom).map(s => ({ original: s.correctedFrom, corrected: s.command })));
    if (verification.questions.length) return needsDecision(verification.questions, { implementation, review, verification, corrections, round });
    const covered = verification.scenarios.length >= proofCount && verification.scenarios.every(s => s.met);
    if (verification.passed && covered) return { disposition: 'verified', rounds: round, implementation, review, verification, corrections, trace: review.trace, diffstat: review.diffstat };
    if (verification.passed) return { disposition: 'unverified', reason: 'Verifier passed without a met entry for every Proof', implementation, review, verification, corrections, round };
    findings = verification.findings;
  }

  const signature = findings.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!signature) return { disposition: 'unverified', reason: 'Review or verification did not pass and reported no actionable findings', implementation, review, verification, corrections, round };
  if (seen.has(signature)) return { disposition: 'stalled', reason: 'The same finding came back', findings, implementation, review, verification, corrections, round };
  seen.add(signature);
  if (round === MAX_ROUNDS) break;

  phase('Repair');
  // A fresh child per round (no `resume`), so the run stays replayable with resumeFromRunId.
  // `outcome-repairer` shares the implementer's model and tools; the user already approved this outcome.
  implementation = await agent(
    `${outcome}\n\nRepair round ${round}. A previous worker already changed the working tree. Its report:\n${implementation}\n\nThe reviewer or verifier reported these findings against that candidate:\n${findings}\n\nInspect the current tree, fix only these findings within the approved outcome, and rerun the focused checks. Prefer removing code or the smallest edit; add no behavior the findings do not require.`,
    { agentType: 'outcome-repairer', label: `Repairer ${round}` },
  );
}
return { disposition: 'stalled', reason: `Not verified after ${MAX_ROUNDS} rounds`, implementation, review, verification, corrections };
