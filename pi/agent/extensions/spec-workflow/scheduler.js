import { createHash, randomUUID } from 'node:crypto';

export const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const text = value => typeof value === 'string' && value.trim().length > 0;
const requireThat = (condition, message) => { if (!condition) throw new Error(message); };
export const ROLES = ['planner', 'worker', 'verifier', 'escalation'];

export function validateSpec(spec) {
 requireThat(text(spec?.title) && text(spec?.markdown), 'Spec title and Markdown are required');
 requireThat(Array.isArray(spec.criteria) && spec.criteria.length > 0, 'Spec requires acceptance criteria');
 const ids = new Set();
 for (const criterion of spec.criteria) {
  requireThat(text(criterion.id) && text(criterion.outcome) && text(criterion.verification) && !ids.has(criterion.id), 'Criteria require unique IDs, outcomes and verification strategies');
  ids.add(criterion.id);
 }
 return structuredClone(spec);
}

export function resolveModels(defaults, overrides = {}) {
 const models = Object.fromEntries(ROLES.map(role => [role, overrides[role] ?? defaults?.[role]]));
 const missing = ROLES.filter(role => !text(models[role]) || !/^[^/\s]+\/\S+$/.test(models[role]));
 requireThat(!missing.length, `Configure provider/model IDs for: ${missing.join(', ')}`);
 requireThat(models.verifier !== models.worker && models.verifier !== models.escalation, 'Verifier must differ from both implementation and escalation models');
 return models;
}

export function safeFile(file) {
 return text(file) && !file.startsWith('/') && !file.includes('\\') && !file.includes('\0') &&
  file.split('/').every(part => part && part !== '.' && part !== '..' && part !== '.git') &&
  !file.startsWith('.pi/workflows/') && !/[?*\[\]]/.test(file);
}

export function validateGraph(graph, spec) {
 requireThat(text(graph?.summary) && Array.isArray(graph.tasks) && graph.tasks.length, 'Planner must return summary and nonempty tasks');
 const ids = new Set();
 const criteria = new Set(spec.criteria.map(c => c.id));
 const coverage = new Set();
 for (const task of graph.tasks) {
  requireThat(text(task.id) && /^[A-Za-z0-9_-]+$/.test(task.id) && !ids.has(task.id), 'Task IDs must be unique safe identifiers');
  ids.add(task.id);
  requireThat(text(task.title) && text(task.instructions), 'Tasks require title and instructions');
  requireThat(Array.isArray(task.files) && task.files.every(safeFile), `Task ${task.id} requires exact repository-relative ownership paths`);
  requireThat(Array.isArray(task.dependsOn) && Array.isArray(task.resources) && task.resources.every(text), 'Tasks require dependencies and resource locks');
  requireThat(Array.isArray(task.criteria) && task.criteria.length && task.criteria.every(id => criteria.has(id)), 'Task criteria must reference the spec');
  task.criteria.forEach(id => coverage.add(id));
 }
 requireThat([...criteria].every(id => coverage.has(id)), 'Graph must cover every acceptance criterion');
 const visited = new Set(), active = new Set();
 const visit = task => {
  requireThat(!active.has(task.id), 'Graph contains a cycle');
  if (visited.has(task.id)) return;
  active.add(task.id);
  for (const id of task.dependsOn) {
   requireThat(ids.has(id), `Unknown dependency ${id}`);
   visit(graph.tasks.find(t => t.id === id));
  }
  active.delete(task.id); visited.add(task.id);
 };
 graph.tasks.forEach(visit);
 return { summary: graph.summary, tasks: graph.tasks.map(t => ({ ...structuredClone(t), status: 'pending' })) };
}

function overlaps(a, b) {
 return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}
export function readyTasks(graph) {
 const reserved = graph.tasks.filter(t => t.status === 'running');
 const result = [];
 for (const task of graph.tasks) {
  if (task.status !== 'pending' || !task.dependsOn.every(id => graph.tasks.find(t => t.id === id)?.status === 'completed')) continue;
  if (reserved.some(other => task.files.some(a => other.files.some(b => overlaps(a, b))) || task.resources.some(r => other.resources.includes(r)))) continue;
  reserved.push(task); result.push(task);
 }
 return result;
}

export async function runGraph(graph, execute, save, signal) {
 const active = new Map();
 try {
  while (!signal.aborted) {
   for (const task of readyTasks(graph)) {
    task.status = 'running';
    await save(); // Persist intent before spawning a writer.
    const promise = Promise.resolve().then(() => execute(task)).then(result => {
     task.result = result; task.status = 'completed';
    }, error => {
     task.status = signal.aborted ? 'interrupted' : 'blocked'; task.error = String(error.message ?? error);
    }).then(() => save()).finally(() => active.delete(task.id));
    active.set(task.id, promise);
   }
   if (!active.size) break;
   await Promise.race(active.values());
  }
 } finally {
  await Promise.allSettled(active.values());
 }
 signal.throwIfAborted();
}

export function validateReview(review, spec, evidence) {
 requireThat(Array.isArray(review?.criteria) && Array.isArray(review.findings), 'Reviewer must return criteria and findings');
 const expected = new Set(spec.criteria.map(c => c.id)), seen = new Set();
 let passed = true;
 for (const row of review.criteria) {
  requireThat(expected.has(row.id) && !seen.has(row.id), 'Review criterion IDs must exactly match the spec');
  seen.add(row.id);
  requireThat(['pass', 'fail', 'unverified'].includes(row.verdict) && text(row.explanation), 'Review rows require verdict and explanation');
  requireThat(Array.isArray(row.evidence) && (row.verdict !== 'pass' || row.evidence.length > 0), 'Passing criteria require captured evidence references');
  for (const id of row.evidence) {
   const item = evidence.find(e => e.id === id);
   requireThat(item, `Unknown captured evidence ${id}`);
   if (item.isError) passed = false;
  }
  if (row.verdict !== 'pass') passed = false;
 }
 requireThat(seen.size === expected.size, 'Review must cover every acceptance criterion');
 requireThat(['pass', 'fail', 'unverified'].includes(review.minimality?.verdict) && text(review.minimality?.explanation), 'Independent minimality assessment required');
 requireThat(review.findings.every(text), 'Findings must be actionable strings');
 return { ...review, passed: passed && review.minimality.verdict === 'pass' && review.findings.length === 0 };
}

export function createRun(spec, models, baseline) {
 return { version: 1, id: randomUUID(), spec: validateSpec(spec), specHash: hash(spec), models, baseline,
  status: 'agreed', graph: null, attempts: [], reviews: [], repairRound: 0, reason: null, createdAt: new Date().toISOString() };
}
export function recoverRun(saved) {
 requireThat(saved?.version === 1, 'Unsupported workflow record');
 const run = structuredClone(saved);
 if (!['completed', 'draft'].includes(run.status)) {
  run.status = 'paused'; run.reason = 'Reconcile interrupted work and checkout before resuming; never replay mutations blindly.';
  for (const task of run.graph?.tasks ?? []) if (task.status === 'running') task.status = 'interrupted';
 }
 return run;
}

export function parseReport(output) {
 const text = output.trim().replace(/^```(?:json)?\s*\n/, '').replace(/\n```\s*$/, '');
 return JSON.parse(text);
}
