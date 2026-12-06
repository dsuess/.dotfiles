// Only the graph engine is reused. It must never construct its default SDK agents.
import { compileGraph, GraphEngine } from '@shying/pi-graph/runtime';

const role = (prompt: string, mode: 'thread' | 'isolated') => ({ type: 'agent', prompt, context: { mode }, retry: { maxAttempts: 1 } });
const graph = compileGraph({ schemaVersion: 2, name: 'spec-driven-development', entry: 'planner',
  nodes: { planner: role('Map the spec to a private plan and checks.', 'thread'),
    worker: role('Implement the accepted outcome with the smallest coherent change.', 'thread'),
    verifier: role('Independently check behavior and minimality. Style preferences do not block.', 'isolated') },
  edges: [{ from: 'planner', to: 'worker' }, { from: 'worker', cases: [{ when: { path: 'needsReplan', op: 'eq', value: true }, to: 'planner' }], default: 'verifier' },
    { from: 'verifier', cases: [{ when: { path: 'disposition', op: 'eq', value: 'repair' }, to: 'worker' }], default: '__end__' }],
  limits: { maxConcurrency: 1, maxSteps: 9, timeoutMs: 1800000 },
});

export type Role = 'planner' | 'worker' | 'verifier';
export type Turn = (role: Role, prompt: string, session: string | undefined, signal?: AbortSignal) => Promise<{ output: string; evidence: string[] }>;

function strings(value: unknown): value is string[] { return Array.isArray(value) && value.every(x => typeof x === 'string' && x.trim()); }

// No on-disk graph replay until candidate reconciliation is implemented. Native role
// sessions still persist; an interrupted writer is never blindly started a second time.
export async function runGraph(spec: string, turn: Turn, signal?: AbortSignal) {
  const engine = new GraphEngine(graph, { async execute(node, ctx) {
    const role = ctx.nodeId as Role;
    const start = new Date().toISOString();
    const state = ctx.state;
    let prompt = `${node.prompt}\nAgreed outcomes and proof:\n${spec}`;
    if (role === 'planner') prompt += `\nInspect the repository, then return a concise private plan. No user questions. Plan constraint: ${state.planConstraint ?? 'none'}`;
    if (role === 'worker') prompt += `\nPlan: ${state.plan}\nRepair findings: ${JSON.stringify(state.findings ?? [])}\nCheck assumptions at handoff. Return JSON {"summary":"...","questions":[...]}. Only include crucial unresolved user choices. If the plan itself is invalid, include a nonempty replan string with the observed constraint and recommended change. Never broaden authority.`;
    if (role === 'verifier') prompt += '\nInspect the actual change and independently run the agreed proof. Return JSON {"correctness":"pass|fail|unverified","minimality":"pass|fail|unverified","findings":[...],"questions":[...],"summary":"..."}. Include concrete material failures only in findings; put crucial user decisions in questions. Never fix the candidate.';
    const result = await turn(role, prompt, ctx.thread?.sessionId, ctx.signal);
    const values: Record<string, unknown> = {};
    if (role === 'planner') values.plan = result.output;
    else {
      const text = result.output.trim();
      const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(text);
      const r = JSON.parse(fenced ? fenced[1] : text);
      if (!strings(r.questions) || typeof r.summary !== 'string' || !r.summary.trim()) throw new Error(`Malformed ${role} report`);
      if (role === 'worker') {
        values.questions = [...new Set([...(state.questions as string[] ?? []), ...r.questions])];
        if (r.replan !== undefined && (typeof r.replan !== 'string' || !r.replan.trim())) throw new Error('Invalid replan request');
        if (r.replan && state.planConstraint) throw new Error('Blocked: repeated replan request');
        values.needsReplan = Boolean(r.replan);
        if (r.replan) values.planConstraint = r.replan;
      }
      else {
        const statuses = ['pass','fail','unverified'];
        if (!statuses.includes(r.correctness) || !statuses.includes(r.minimality) || !strings(r.findings)) throw new Error('Malformed verifier verdict');
        const questions = [...new Set([...(state.questions as string[]), ...r.questions])];
        const n = Number(state.passes ?? 0) + 1;
        const concrete = r.findings.length > 0 && result.evidence.length > 0;
        const repeated = r.findings.some((f: string) => (state.findings as string[] ?? []).includes(f));
        const failed = [r.correctness,r.minimality].includes('fail');
        const proved = r.correctness === 'pass' && r.minimality === 'pass' && !r.findings.length && result.evidence.length > 0;
        values.disposition = failed && concrete && n < 3 && !repeated ? 'repair' : questions.length ? 'refine' : proved ? 'verified' : 'unverified';
        Object.assign(values, { passes: n, questions, findings: r.findings, summary: r.summary, evidence: result.evidence });
      }
    }
    return { kind: 'success', attempts: 1, startedAt: start, endedAt: new Date().toISOString(),
      usage: { turns: 1, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 },
      writes: Object.entries(values).map(([path, value]) => ({ path, value, nodeId: role })) };
  } });
  const result = await engine.run({ checkpoint: false, signal });
  if (result.status !== 'completed') throw new Error(result.error || `Spec workflow ${result.status}`);
  return result.state;
}

// An amendment is a new accepted revision, not another repair or a fresh author.
// Keep only native role-session references during this parent command.
type Refinement = { spec: string; questions: string[]; summary: string };
export async function runAgreedSpec(spec: string, turn: Turn, refine: (review: Refinement) => Promise<string | undefined>, signal?: AbortSignal) {
  const authors = new Map<Role,string>();
  const answered = new Set<string>();
  while (true) {
    const state = await runGraph(spec, (role, prompt, session, abort) => {
      if (session && !authors.has(role)) authors.set(role, session);
      return turn(role, prompt, authors.get(role), abort);
    }, signal);
    if (state.disposition !== 'refine') return state;
    const open = state.questions as string[];
    if (open.some(q => answered.has(q.trim().toLowerCase()))) return { ...state, disposition: 'unverified', summary: 'A previously answered question remains unresolved; stopped instead of prompting again.' };
    const delta = (await refine({spec, questions: open, summary: String(state.summary)}))?.trim();
    if (!delta) return state; // dismissal never accepts a provisional result
    for (const q of open) answered.add(q.trim().toLowerCase());
    spec += `\n\nUser-agreed clarification (supersedes conflicting earlier assumptions):\n${delta}`;
  }
}
