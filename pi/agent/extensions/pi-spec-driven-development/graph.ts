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
export type Turn = (role: Role, prompt: string, session: string | undefined, signal?: AbortSignal) => Promise<{ output: string; evidence: {command:string; output:string; failed:boolean}[]; fingerprint?: string }>;

function strings(value: unknown): value is string[] { return Array.isArray(value) && value.every(x => typeof x === 'string' && x.trim()); }

type Recovery = {
  store: import('./recovery.ts').RecoveryStore; runId?: string; binding: string; baseline: any;
  fingerprint: () => Promise<string>; onStart: (id: string) => void;
};
export async function runGraph(spec: string, turn: Turn, signal?: AbortSignal, recovery?: Recovery, context = {}) {
  const engine = new GraphEngine(graph, { async execute(node, ctx) {
    const role = ctx.nodeId as Role;
    const start = new Date().toISOString();
    const state = ctx.state;
    let prompt = `${node.prompt}\nAgreed outcomes and proof:\n${spec}`;
    if (role === 'planner') prompt += `\nInspect the repository, then return a concise private plan. No user questions. Plan constraint: ${state.planConstraint ?? 'none'}`;
    if (role === 'worker') prompt += `\nPlan: ${state.plan}\nRepair findings: ${JSON.stringify(state.findings ?? [])}\nCheck assumptions at handoff. Return JSON {"summary":"...","questions":[...]}. Only include crucial unresolved user choices. If the plan itself is invalid, include a nonempty replan string with the observed constraint and recommended change. Never broaden authority.`;
    if (role === 'verifier') prompt += '\nInspect the actual change and independently run the agreed proof. Return JSON {"correctness":"pass|fail|unverified","minimality":"pass|fail|unverified","findings":[...],"questions":[...],"summary":"..."}. Include concrete material failures only in findings; put crucial user decisions in questions. Also return observations: one {"criterion":"agreed observable outcome","command":"exact bash command you executed","observed":"actual result"} per promised observation. Run each agreed proof as its own bash call, exactly as agreed, with nothing added, and cite that call. Quote the executed command exactly, without shell prompt or markdown. Missing proof is unverified. Never fix the candidate.';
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
        if (r.replan && state.planConstraint) throw new Error(`Blocked: repeated replan request: ${r.replan.trim()}`);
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
        const observations = Array.isArray(r.observations) ? r.observations : [];
        const substantiated = observations.length > 0 && observations.every(o =>
          typeof o?.criterion === 'string' && o.criterion.trim() && typeof o.observed === 'string' && o.observed.trim() &&
          result.evidence.some(e => !e.failed && e.command === o.command));
        const proved = substantiated && r.correctness === 'pass' && r.minimality === 'pass' && !r.findings.length && result.evidence.length > 0;
        values.disposition = failed && concrete && n < 3 && !repeated ? 'repair' : questions.length ? 'refine' : proved ? 'verified' : 'unverified';
        Object.assign(values, { passes: n, questions, findings: r.findings, summary: r.summary, observations, evidence: result.evidence });
      }
    }
    if (recovery) values.fingerprint = result.fingerprint ?? await recovery.fingerprint();
    return { kind: 'success', attempts: 1, startedAt: start, endedAt: new Date().toISOString(),
      usage: { turns: 1, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 },
      writes: Object.entries(values).map(([path, value]) => ({ path, value, nodeId: role })) };
  } }, { checkpointStore: recovery?.store });
  const result = await engine.run({ checkpoint: !!recovery, signal, runId: recovery?.runId,
    input: recovery ? { spec, binding: recovery.binding, baseline: recovery.baseline, fingerprint: await recovery.fingerprint(), ...context } : {},
    onEvent: e => { if (e.type === 'graph_start') recovery?.onStart(e.runId); },
  });
  if (result.status !== 'completed') throw new Error(result.error || `Spec workflow ${result.status}`);
  return result.state;
}

// An amendment is a new accepted revision, not another repair or a fresh author.
// Keep only native role-session references during this parent command.
type Refinement = { spec: string; questions: string[]; summary: string };
export async function runAgreedSpec(spec: string, turn: Turn, refine: (review: Refinement) => Promise<string | undefined>, signal?: AbortSignal, recovery?: Recovery) {
  const authors = new Map<Role,string>();
  const answered = new Set<string>();
  if (recovery?.runId) {
    const { snapshot } = await recovery.store.load(recovery.runId);
    const saved = snapshot.state.input as any;
    if (saved.binding !== recovery.binding || saved.spec !== spec) throw new Error('Spec or session mismatch');
    for (const [role,id] of Object.entries(saved.authors ?? {})) authors.set(role as Role, String(id));
    for (const [role,thread] of Object.entries(snapshot.threads ?? {})) if (!authors.has(role as Role)) authors.set(role as Role, thread.sessionId);
    for (const q of saved.answered ?? []) answered.add(q);
  }
  while (true) {
    const state = await runGraph(spec, (role, prompt, session, abort) => {
      if (session && !authors.has(role)) authors.set(role, session);
      return turn(role, prompt, authors.get(role), abort);
    }, signal, recovery, { authors: Object.fromEntries(authors), answered: [...answered] });
    if (recovery && state.fingerprint !== await recovery.fingerprint()) throw new Error('Candidate changed after proof');
    if (state.disposition !== 'refine') return state;
    const open = state.questions as string[];
    if (open.some(q => answered.has(q.trim().toLowerCase()))) return { ...state, disposition: 'unverified', summary: 'A previously answered question remains unresolved; stopped instead of prompting again.' };
    const delta = (await refine({spec, questions: open, summary: String(state.summary)}))?.trim();
    if (!delta) return state; // dismissal never accepts a provisional result
    if (recovery) recovery = { ...recovery, runId: undefined };
    for (const q of open) answered.add(q.trim().toLowerCase());
    spec += `\n\nUser-agreed clarification (supersedes conflicting earlier assumptions):\n${delta}`;
  }
}
