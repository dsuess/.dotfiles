// Run plan for an accepted spec: who implements, who reviews, how many rounds.
// The parent proposes it from the live catalog; this module only checks what
// code can check (models available, distinct families, bounds).

export type Role = { model: string; family: string };
export type RunPlan = {
  implementer: Role;
  reviewer: Role;
  rounds: { ceiling: number; patience?: number };
  rationale: string;
  unrecognized?: string[];
  userOverrides?: string[];
  allowSameFamily?: boolean;
};
type Model = { provider: string; id: string; name?: string; reasoning?: boolean; contextWindow?: number; maxTokens?: number; cost?: { input?: number; output?: number } };
type Registry = { getAvailable(): Model[] };

export const MIN_CONTEXT = 128_000;
const HEADING = '## Run plan';
const ROLES = { implementer: 'OUTCOME_IMPLEMENTER', reviewer: 'OUTCOME_REVIEWER' } as const;
const key = (m: Model) => `${m.provider}/${m.id}`;

/** Launcher pins (PI_SUBAGENT_MODEL_<ROLE>), which outrank any plan. */
export function launcherPins(env = process.env): Partial<Record<keyof typeof ROLES, string>> {
  const pins: Partial<Record<keyof typeof ROLES, string>> = {};
  for (const [role, name] of Object.entries(ROLES) as [keyof typeof ROLES, string][]) {
    const value = env[`PI_SUBAGENT_MODEL_${name}`]?.trim();
    if (value) pins[role] = value;
  }
  return pins;
}

/** One line per available chat model, for the parent to choose from. */
export function catalog(registry: Registry): string {
  return registry.getAvailable().map(m => {
    const facts = [m.name && m.name !== m.id ? m.name : '', m.reasoning ? 'reasoning' : '',
      m.contextWindow ? `${Math.round(m.contextWindow / 1000)}k context` : '',
      m.cost?.input || m.cost?.output ? `$${m.cost.input ?? 0}/$${m.cost.output ?? 0} per Mtok` : ''].filter(Boolean);
    return `- ${key(m)}${facts.length ? ` (${facts.join(', ')})` : ''}`;
  }).join('\n');
}

export function planErrors(value: unknown, registry: Registry, env = process.env): string[] {
  const plan = value as RunPlan;
  if (!plan || typeof plan !== 'object') return ['the run plan is missing'];
  const errors: string[] = [];
  const available = new Map(registry.getAvailable().map(m => [key(m).toLowerCase(), m]));
  const pins = launcherPins(env);
  for (const role of ['implementer', 'reviewer'] as const) {
    const r = plan[role];
    if (!r || typeof r.model !== 'string' || typeof r.family !== 'string' || !r.family.trim()) { errors.push(`${role} needs a model and a family`); continue; }
    const model = available.get(r.model.toLowerCase());
    if (!model) errors.push(`${role} model ${r.model} is not available`);
    else if (model.contextWindow && model.contextWindow < MIN_CONTEXT) errors.push(`${role} model ${r.model} has a ${model.contextWindow}-token context; at least ${MIN_CONTEXT} is required`);
    if (pins[role] && pins[role]!.toLowerCase() !== r.model.toLowerCase()) errors.push(`the launcher pins the ${role} to ${pins[role]}`);
  }
  if (plan.implementer?.model && plan.implementer.model === plan.reviewer?.model) errors.push('implementer and reviewer must be different models');
  const sameFamily = plan.implementer?.family && plan.implementer.family.trim().toLowerCase() === plan.reviewer?.family?.trim().toLowerCase();
  if (sameFamily && !(plan.allowSameFamily === true && plan.userOverrides?.length)) errors.push('the reviewer must be from a different model family unless the user asked for same-family review (allowSameFamily plus a userOverrides entry)');
  const { ceiling, patience = 1 } = plan.rounds ?? ({} as RunPlan['rounds']);
  if (!Number.isInteger(ceiling) || ceiling < 1 || ceiling > 10) errors.push('rounds.ceiling must be an integer from 1 to 10');
  if (!Number.isInteger(patience) || patience < 1) errors.push('rounds.patience must be a positive integer');
  if (typeof plan.rationale !== 'string' || !plan.rationale.trim()) errors.push('the run plan needs a rationale');
  return errors;
}

/** The reviewable document: the spec, then the plan as an editable JSON block. */
export function compose(spec: string, plan: RunPlan): string {
  return `${spec.trim()}\n\n${HEADING}\n\n\`\`\`json\n${JSON.stringify(plan, null, 2)}\n\`\`\``;
}

export function split(document: string): { spec: string; plan?: unknown; error?: string } {
  const at = document.lastIndexOf(`\n${HEADING}`);
  if (at < 0) return { spec: document.trim(), error: `the "${HEADING}" section is missing` };
  const spec = document.slice(0, at).trim();
  const json = /```json[ \t]*\n([\s\S]*?)\n```/.exec(document.slice(at))?.[1];
  if (json === undefined) return { spec, error: 'the run plan needs a ```json block' };
  try { return { spec, plan: JSON.parse(json) }; } catch (e) { return { spec, error: `the run plan is not valid JSON: ${(e as Error).message}` }; }
}

/** The document as shown: a readable summary above the editable JSON. */
export function display(document: string): string {
  const { plan } = split(document);
  const p = plan as RunPlan | undefined;
  if (!p?.implementer || !p.reviewer) return document;
  const lines = [
    `- **Implementer:** ${p.implementer.model} (${p.implementer.family})`,
    `- **Reviewer:** ${p.reviewer.model} (${p.reviewer.family})${p.allowSameFamily ? ' — same family, reduced independence' : ''}`,
    `- **Rounds:** while progressing, ceiling ${p.rounds?.ceiling}, patience ${p.rounds?.patience ?? 1}`,
    p.rationale ? `- **Why:** ${p.rationale}` : '',
    p.unrecognized?.length ? `- **Judged from metadata only:** ${p.unrecognized.join(', ')}` : '',
    p.userOverrides?.length ? `- **User asked:** ${p.userOverrides.join('; ')}` : '',
  ].filter(Boolean);
  return document.replace(`\n${HEADING}\n`, `\n${HEADING}\n\n${lines.join('\n')}\n`);
}
