export const meta = {
  name: 'approved-outcome',
  description: 'Implement an approved outcome, then review and verify the candidate.',
};

const outcome = args?.outcome;
if (typeof outcome !== 'string' || !outcome.trim()) throw new Error('An approved outcome is required');

phase('Implement');
const implementation = await agent(outcome, {
  agentType: 'outcome-implementer', label: 'Implementer',
});
if (implementation === null) return { disposition: 'incomplete', reason: 'Implementation did not finish' };

phase('Review');
const review = await agent(outcome, {
  agentType: 'outcome-reviewer', label: 'Reviewer',
  schema: {
    type: 'object', properties: { passed: { type: 'boolean' }, findings: { type: 'string' } },
    required: ['passed', 'findings'], additionalProperties: false,
  },
});
if (review?.passed !== true) return { disposition: 'needs-review', implementation, review };

phase('Verify');
const verification = await agent(outcome, {
  agentType: 'outcome-verifier', label: 'Verifier',
  schema: {
    type: 'object', properties: { passed: { type: 'boolean' }, evidence: { type: 'string' } },
    required: ['passed', 'evidence'], additionalProperties: false,
  },
});
return { disposition: verification?.passed === true ? 'verified' : 'unverified', implementation, review, verification };
