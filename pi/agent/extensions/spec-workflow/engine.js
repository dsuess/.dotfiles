import { readFile } from 'node:fs/promises';
import { runSubagent } from '../subagent/runtime.js';
import { hash, parseReport, validateGraph, validateReview, runGraph } from './scheduler.js';
import { saveArtifact } from './store.js';
import { changedFiles } from './repository-cli.mjs';
import { loadRoleGuidance } from './guidance.js';

const inspection = ['read', 'grep', 'find', 'ls', 'bash', 'ketch_search', 'ketch_scrape', 'ketch_code', 'ketch_docs', 'ketch_crawl'];
const graphContract = `Return only JSON: {"summary":"high-level approach", "tasks":[{"id":"A", "title":"...", "instructions":"bounded task with concrete checks", "files":["exact/relative/file"], "dependsOn":[], "resources":[], "criteria":["AC-1"]}]}. Cover every criterion. Dependencies must name actual prerequisite outputs. Shared ports, databases and generated files need resource locks. No globs or directories in files. Independent ownership should run concurrently. Do not implement or ask the user.`;
const reviewContract = `Return only JSON: {"criteria":[{"id":"AC-1","verdict":"pass|fail|unverified","evidence":["E1"],"explanation":"..."}], "minimality":{"verdict":"pass|fail|unverified","explanation":"..."}, "findings":["actionable blocking issue"]}. Use the exact Captured evidence ID printed in each tool result.`;

export async function executeWorkflow(run, options) {
 const { directory, cwd, signal, save, repository, activeTools, systemPrompt, onActivity = () => {}, spawn = runSubagent } = options;
 const persist = async () => { await save(run); };
 const invoke = async (role, prompt, files = [], model = run.models[role]) => {
  signal.throwIfAborted();
  const attempt = { id: run.attempts.length + 1, role, model, status: 'running', startedAt: new Date().toISOString() };
  run.attempts.push(attempt); await persist();
  const evidence = [];
  let writes = Promise.resolve();
  try {
   const guidance = await loadRoleGuidance(role);
   attempt.guidance = { name: guidance.name, file: guidance.file, revision: guidance.revision };
   await saveArtifact(directory, `attempt-${attempt.id}-guidance.md`, guidance.content);
   await persist(); // Record the exact guidance revision before starting this child.
   const result = await spawn({ cwd,
    prompt: `${prompt}\n\nRole guidance: ${guidance.name} (${guidance.revision}). Resolve supporting links relative to ${guidance.directory}.\n${guidance.content}`,
    model, thinkingLevel: 'high', signal,
    systemPrompt: `${systemPrompt}\n\nYou are a delegated ${role}, not the parent coordinator. Coordinator-only approval, interviewing, orchestration, and committing instructions do not apply to this assignment. The task-specific approved spec is authoritative. Follow the supplied role guidance within assigned ownership; report blockers to the coordinator. Do not invoke parent workflow actions, ask users, commit, publish or deploy. Return only the requested JSON report.`,
    activeTools: activeTools.filter(name => inspection.includes(name) || (role === 'worker' && ['edit', 'write'].includes(name))),
    childPolicy: { role, files, cwd },
    onActivity: activity => onActivity({ role, model, attempt: attempt.id, ...activity }),
    onEvent: event => {
     if (event.type !== 'tool_execution_end') return;
     const item = { id: event.toolCallId, tool: event.toolName, arguments: event.args, isError: event.isError === true || event.result?.isError === true,
      result: event.result, durationMs: event.durationMs };
     evidence.push(item);
     // Persist observed results independently from model-reported evidence.
     const snapshot = structuredClone(evidence);
     writes = writes.then(() => saveArtifact(directory, `attempt-${attempt.id}-evidence.json`, snapshot));
    },
   });
   await writes;
   const output = result.details?.fullOutputPath ? await readFile(result.details.fullOutputPath, 'utf8') : result.output;
   await saveArtifact(directory, `attempt-${attempt.id}-report.txt`, output);
   attempt.status = 'completed'; attempt.actualModel = result.details?.model ?? model; attempt.usage = result.usage;
   await persist();
   return { report: parseReport(output), evidence, model: attempt.actualModel, attempt: attempt.id };
  } catch (error) {
   await writes;
   attempt.status = signal.aborted ? 'interrupted' : 'failed'; attempt.error = String(error.message ?? error);
   await persist(); throw error;
  }
 };
 const assertSnapshot = async expected => {
  const actual = await repository('snapshot');
  if (actual.hash !== expected.hash) throw new Error('Checkout changed outside the recorded operation; reconcile before continuing');
  return actual;
 };
 const specContext = JSON.stringify({ spec: run.spec, baseline: { head: run.baseline.head, dirty: run.baseline.dirty } });
 try {
  if (run.reconcileRequested) {
   const actual = await repository('snapshot');
   const expected = run.checkpoint ?? run.baseline;
   const owned = new Set(run.graph?.tasks.flatMap(t => t.files) ?? []);
   if (actual.head !== run.baseline.head || actual.index !== run.baseline.index || changedFiles(expected, actual).some(file => !owned.has(file))) throw new Error('Recovery found unowned changes or Git drift; reconcile these explicitly before resuming');
   if (actual.hash !== expected.hash) {
    const assessment = await invoke('planner', `${specContext}\nInterrupted graph: ${JSON.stringify(run.graph)}\nChanged since checkpoint: ${JSON.stringify(changedFiles(expected, actual))}\nInspect partial work without editing. Return only JSON {"safeToResume":true,"reason":"evidence explaining why continuing assigned tasks preserves user changes"}. Return false for uncertain ownership or destructive replay.`);
    await assertSnapshot(actual);
    if (assessment.report.safeToResume !== true || !assessment.report.reason) throw new Error('Recovery could not establish safe continuation');
   }
   run.checkpoint = actual; run.reconcileRequested = false; await persist();
  }
  await assertSnapshot(run.checkpoint ?? run.baseline);
  while (!signal.aborted) {
   if (!run.graph) {
    run.status = 'planning'; await persist();
    const before = await repository('snapshot');
    const plan = await invoke('planner', `${specContext}\n${graphContract}\n${run.feedback ? `Repair these findings without changing the spec: ${JSON.stringify(run.feedback)}` : ''}`);
    await assertSnapshot(before);
    run.graph = validateGraph(plan.report, run.spec);
    await repository('ownership', [...new Set(run.graph.tasks.flatMap(t => t.files))]);
    await saveArtifact(directory, `plan-${run.repairRound}.json`, run.graph);
    await persist();
   }
   run.status = 'running'; await persist();
   const before = await repository('snapshot');
   const owned = new Set(run.graph.tasks.filter(t => t.status !== 'completed').flatMap(t => t.files));
   await runGraph(run.graph, async task => {
    const result = await invoke('worker', `${specContext}\nTask: ${JSON.stringify(task)}\nPredecessor results: ${JSON.stringify(run.graph.tasks.filter(t => task.dependsOn.includes(t.id)).map(t => ({ id: t.id, result: t.result })))}\n${run.feedback ? `Repair findings: ${JSON.stringify(run.feedback)}` : ''}\nWrite only your assigned exact files. Use edit/write for source mutations. To delete an owned file, the only allowed shell form is rm -- followed by its single-quoted absolute path (no chaining). No Git mutations. Return only JSON {"summary":"changes and checks", "blockers":[]}. If ownership is insufficient, report a blocker instead of editing elsewhere.`, task.files, run.repairRound > 2 ? run.models.escalation : run.models.worker);
    if (result.report.blockers?.length) throw new Error(result.report.blockers.join('; '));
    if (typeof result.report.summary !== 'string' || !Array.isArray(result.report.blockers)) throw new Error('Malformed worker report');
    return { ...result.report, model: result.model, attempt: result.attempt };
   }, persist, signal);
   const after = await repository('snapshot');
   if (after.head !== before.head || after.index !== before.index || changedFiles(before, after).some(file => !owned.has(file))) throw new Error('Worker ownership or Git-state violation; changes retained for reconciliation');
   run.checkpoint = after; await persist();
   const blockers = run.graph.tasks.filter(t => t.status !== 'completed');
   if (blockers.length) {
    run.status = 'blocked'; run.reason = blockers.map(t => `${t.id}: ${t.error ?? 'dependency blocked'}`).join('\n'); await persist(); return run;
   }
   run.status = 'verifying'; await persist();
   const candidate = await repository('snapshot');
   const reviewed = await invoke('verifier', `${specContext}\nCandidate hash: ${candidate.hash}\nChanged paths: ${JSON.stringify(changedFiles(run.baseline, candidate))}\n${reviewContract}`);
   await assertSnapshot(candidate);
   const writers = run.attempts.filter(a => a.role === 'worker').map(a => a.actualModel ?? a.model);
   if (writers.includes(reviewed.model)) throw new Error('Resolved verifier model matches a writer; choose a different verifier');
   const review = validateReview(reviewed.report, run.spec, reviewed.evidence);
   run.reviews.push({ ...review, candidateHash: candidate.hash, specHash: run.specHash, attempt: reviewed.attempt, model: reviewed.model });
   await saveArtifact(directory, `review-${run.reviews.length}.json`, run.reviews.at(-1));
   await persist();
   if (review.passed) {
    run.candidate = candidate;
    run.status = 'committing'; await persist(); // Durable intent before Git mutation.
    const committed = await repository('commit', { id: run.id, title: run.spec.title, baseline: run.baseline, candidate });
    run.commit = committed.commit; run.checkpoint = committed.snapshot;
    run.status = 'completed'; run.reason = null; await persist(); return run;
   }
   const signature = hash({ criteria: review.criteria.filter(c => c.verdict !== 'pass').map(c => c.id), findings: review.findings, minimality: review.minimality });
   if (run.repairRound >= 3 || (run.lastFindingSignature === signature && run.lastFailedCandidate === candidate.hash)) {
    run.status = 'blocked'; run.reason = 'Repair did not converge. Review the grouped findings; the spec and checks were not weakened.'; await persist(); return run;
   }
   run.lastFindingSignature = signature; run.lastFailedCandidate = candidate.hash;
   run.feedback = { criteria: review.criteria.filter(c => c.verdict !== 'pass'), minimality: review.minimality, findings: review.findings };
   run.repairRound++; run.graph = null; await persist();
  }
  signal.throwIfAborted();
 } catch (error) {
  run.status = signal.aborted ? 'paused' : 'blocked'; run.reason = String(error.message ?? error);
  // Do not bless an uncertain checkout as the next baseline.
  await persist();
  if (signal.aborted) throw error;
  return run;
 }
}
