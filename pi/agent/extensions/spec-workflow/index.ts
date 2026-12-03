import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Type } from 'typebox';
import { getAgentDir, type ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { validateSpec, resolveModels, createRun, recoverRun, ROLES } from './scheduler.js';
import { workflowDirectory, saveArtifact, loadRun, acquireLease } from './store.js';
import { executeWorkflow } from './engine.js';
import { analyzeBashMutation } from './bash-policy.js';
import { runTuicrSpecReview } from './tuicr-spec-review.ts';

import { WORKFLOW_STATE_EVENT } from './events.ts';
const ENTRY = 'spec-workflow-reference';
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const instruction = `For development requests, investigate and iterate with the user on a testable spec before implementation. Batch unresolved user-owned decisions after exhausting useful investigation. Grill on success, examples/counterexamples, edge cases, non-goals, compatibility, testing and autonomy. Questions/read-only research need no workflow. Use show_spec only with a complete candidate; the user approves the exact spec, never the implementation plan. Use run_workflow after agreement; the scheduler owns planning, parallel implementation, independent verification, repair and local commits. No modes or mode switches. Do not implement through parent tools or ordinary subagents. Prompt role-model overrides beat saved defaults; collect missing assignments together. Do not claim completion without the scheduler's verified outcome. Never push or deploy without separate authorization.`;
const modelSchema = Type.Object(Object.fromEntries(ROLES.map(role => [role, Type.Optional(Type.String())])));
const result = (text: string, details: any = {}) => ({ content: [{ type: 'text' as const, text }], details });

export function createWorkflowExtension(dependencies: any = {}) {
 return function workflow(pi: ExtensionAPI) {
  if (process.env.PI_SUBAGENT_CHILD === '1' || process.env.PI_ASK_USER_QUESTION_DISCUSSION_CHILD === '1') return;
  let current: any = null;
  let directory: string | undefined;
  let busy = false;
  let operation: Promise<any> | undefined;
  let controller: AbortController | undefined;
  let authorizedTool: string | undefined;
  let saveQueue = Promise.resolve();
  const publish = (ctx: any) => {
   pi.events.emit(WORKFLOW_STATE_EVENT, { status: current?.status, feedbackPending: current?.status === 'draft' || current?.status === 'blocked' });
   ctx.ui.setStatus('spec-workflow', current ? `workflow: ${current.status}` : undefined);
  };
  const save = async (ctx: any) => {
   const snapshot = structuredClone(current);
   const target = directory!;
   saveQueue = saveQueue.then(() => saveArtifact(target, 'run.json', snapshot)).then(() => {});
   await saveQueue;
   publish(ctx);
  };
  const restore = async (_event: any, ctx: any) => {
   current = null; directory = undefined;
   const reference: any = [...ctx.sessionManager.getBranch()].reverse().find((entry: any) => entry.type === 'custom' && entry.customType === ENTRY);
   if (reference && reference.data.id !== 'none') {
    try {
     const saved = await loadRun(ctx.cwd, reference.data.id);
     directory = saved.directory;
     if (saved.run.specHash !== reference.data.specHash) throw new Error('Branch reference does not match the saved spec revision');
     current = recoverRun(saved.run);
     if (current.status === 'paused') current.reconcileRequested = true;
     if (current.ownerSession !== ctx.sessionManager.getSessionId()) {
      current.status = 'blocked'; current.reason = 'This run belongs to another session; resume its owning session rather than replaying a fork.';
     }
    } catch (error) { ctx.ui.notify(`Workflow restore failed: ${String(error)}`, 'error'); }
   }
   publish(ctx);
  };
  pi.on('session_start', restore);
  pi.on('session_tree', restore);
  const stop = async () => { controller?.abort(); await operation?.catch(() => {}); await saveQueue; };
  pi.on('session_shutdown', stop);
  pi.on('session_before_switch', stop);
  pi.on('session_before_fork', stop);
  pi.on('session_before_tree', stop);
  pi.on('input', async (event: any) => {
   if (busy && event.source !== 'extension' && event.streamingBehavior !== 'followUp') await stop();
  });
  pi.on('before_agent_start', (event: any) => ({ systemPrompt: `${event.systemPrompt}\n\n${instruction}` }));
  pi.on('context', (event: any) => {
   if (!current) return;
   return { messages: [...event.messages, { role: 'user', content: `Workflow ${current.id}: ${current.status}. ${current.reason ?? ''}\nApproved specification: ${JSON.stringify(current.spec)}\nModels: ${JSON.stringify(current.models)}\nUse run_workflow to continue an agreed run.`, timestamp: Date.now() }] };
  });
  pi.on('tool_call', (event: any) => {
   if (authorizedTool && event.parentToolCallId === authorizedTool && event.toolName === 'bash') return;
   if (['show_spec', 'run_workflow', 'read', 'grep', 'find', 'ls', 'ask_user_question', 'mcp_list', 'session_history'].includes(event.toolName) || event.toolName.startsWith('ketch_')) return;
   if (event.toolName === 'bash' && !busy && !analyzeBashMutation(event.input.command).blocked) return;
   if (event.toolName === 'subagent' && !busy) return; // ordinary scouts inherit inspection policy below
   return { block: true, reason: 'Development mutations belong to an explicitly agreed spec and its scheduler. Use show_spec/run_workflow; inspection remains available.' };
  });
  // No user-Bash interception: removing planning mode does not redefine explicit user commands.

  const defaults = async () => {
   try { return JSON.parse(await readFile(path.join(getAgentDir(), 'workflow-models.json'), 'utf8')); }
   catch (error: any) { if (error.code === 'ENOENT') return {}; throw error; }
  };
  const validateModels = async (models: any, ctx: any) => {
   const available = new Set(ctx.modelRegistry.getAvailable().map((model: any) => `${model.provider}/${model.id}`));
   const missing = ROLES.filter(role => !available.has(models[role]));
   if (missing.length) throw new Error(`Unavailable or unauthenticated role models: ${missing.map(role => `${role}=${models[role]}`).join(', ')}. Configure them together; no silent fallback.`);
  };
  const specDocument = (spec: any) => `${spec.markdown}\n\n## Acceptance Criteria\n\n${spec.criteria.map((c: any) => `### ${c.id}\n\n${c.outcome}\n\nVerification: ${c.verification}`).join('\n\n')}\n`;
  const agreement = async (ctx: any) => {
   if (!current || current.status !== 'draft') throw new Error('No pending spec');
   if (!ctx.hasUI) return result('Spec saved. Explicit interactive or RPC agreement is required; no work started.');
   const expected = current.specHash;
   const document = specDocument(current.spec);
   const file = path.join(directory!, 'spec.md');
   if (await readFile(file, 'utf8') !== document) throw new Error('Spec document drifted; submit a new revision');
   const choices = ['Agree and start', 'Discuss', ...(ctx.mode === 'tui' ? ['Review spec', ...(current.previousSpec ? ['Review changes'] : [])] : []), 'Not now'];
   const choice = await ctx.ui.select(`${current.spec.title}\n${document}\nModels: ${JSON.stringify(current.models)}`, choices, { blockedKind: 'permission' });
   if (choice === 'Review spec' || choice === 'Review changes') {
    const review = await runTuicrSpecReview(ctx, file, document, {}, choice === 'Review changes' ? { mode: 'revision', baselineSpec: specDocument(current.previousSpec) } : {});
    if (!review.ok) return result(review.error);
    const feedback = review.comments.map(comment => ({ content: comment.content, location: comment.location, historical: comment.historical, sourceContext: comment.sourceContext }));
    pi.sendMessage({ customType: 'spec-feedback', content: `Resolve every comment explicitly, batch unresolved user-owned decisions, then submit a revised spec:\n${JSON.stringify(feedback)}`, display: true });
    return result('Spec feedback returned; approval remains pending.', { feedback });
   }
   if (choice !== 'Agree and start') return result('Spec remains pending. Discuss and revise, or reopen /spec.');
   if (current.specHash !== expected || await readFile(file, 'utf8') !== document) throw new Error('Spec changed during agreement');
   await validateModels(current.models, ctx);
   current.status = 'agreed'; current.agreedAt = new Date().toISOString(); await save(ctx);
   return result('Spec agreed. Call run_workflow now; no plan approval is needed.', { id: current.id });
  };
  pi.registerTool({
   name: 'show_spec', label: 'Agree specification', exposure: 'model-only', executionMode: 'sequential',
   description: 'Persist a complete testable specification and request explicit user agreement. Role model overrides use provider/model IDs. No implementation-plan review.',
   promptSnippet: 'Present the complete spec for agreement before autonomous development',
   parameters: Type.Object({ title: Type.String({ minLength: 1 }), markdown: Type.String({ minLength: 1, maxLength: 262144 }),
    criteria: Type.Array(Type.Object({ id: Type.String(), outcome: Type.String(), verification: Type.String() }), { minItems: 1 }), models: Type.Optional(modelSchema) }),
   async execute(_id: string, params: any, _signal: any, _update: any, ctx: any) {
    if (busy) throw new Error('Stop the active run before amending the spec');
    if (current && !['draft', 'completed'].includes(current.status)) throw new Error('Resolve or abandon the current run with /workflow before replacing its agreement');
    const spec = validateSpec({ title: params.title, markdown: params.markdown, criteria: params.criteria });
    const models = resolveModels(await defaults(), params.models);
    await validateModels(models, ctx);
    const previousSpec = current?.status === 'draft' ? current.spec : undefined;
    // Immutable revisions have distinct identities; a branch never approves changed bytes.
    current = { ...createRun(spec, models, null), status: 'draft', ownerSession: ctx.sessionManager.getSessionId(), previousSpec };
    directory = await workflowDirectory(ctx.cwd, current.id);
    await saveArtifact(directory, 'spec.md', specDocument(spec));
    await save(ctx);
    pi.appendEntry(ENTRY, { id: current.id, specHash: current.specHash });
    return agreement(ctx);
   },
  });
  pi.registerTool({
   name: 'run_workflow', label: 'Autonomous workflow', exposure: 'model-only', executionMode: 'sequential',
   description: 'Run or safely resume the agreed spec through durable planning, owned parallel workers, independent verification, bounded repair and verified local commits. Captures evidence; no cost/time/concurrency cap.',
   promptSnippet: 'Execute the agreed spec autonomously and return verified outcomes or grouped blockers',
   parameters: Type.Object({}),
   async execute(id: string, _params: any, signal: AbortSignal, update: any, ctx: any) {
    if (busy) throw new Error('A workflow is already running');
    if (!current || !['agreed', 'paused'].includes(current.status)) throw new Error('Explicit spec agreement or user-authorized recovery required');
    if (current.ownerSession !== ctx.sessionManager.getSessionId()) throw new Error('Resume the owning session');
    await validateModels(current.models, ctx);
    if (await readFile(path.join(directory!, 'spec.md'), 'utf8') !== specDocument(current.spec)) throw new Error('Agreed spec artifact changed; submit and agree a new revision');
    busy = true; authorizedTool = id; controller = new AbortController();
    const abort = () => controller?.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) controller.abort();
    const repository = async (action: string, request?: any) => {
     const helper = new URL('./repository-cli.mjs', import.meta.url).pathname;
     const requestPath = await saveArtifact(directory!, `request-${randomUUID()}.json`, request ?? null);
     const outputPath = path.join(directory!, `result-${randomUUID()}.json`);
     const command = `node ${quote(helper)} ${quote(action)} ${quote('@' + requestPath)} ${quote(outputPath)}`;
     const response = await ctx.executeTool('bash', { command }, { signal: controller!.signal });
     const output = response.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
     if (response.isError) throw new Error(output);
     if (!output.split('\n').includes(`PI_WORKFLOW_ARTIFACT:${outputPath}`)) throw new Error(`Repository operation failed: ${output.slice(-4000)}`);
     return JSON.parse(await readFile(outputPath, 'utf8'));
    };
    operation = (async () => {
     const release = await acquireLease(ctx.cwd, current.id);
     try {
      if (!current.baseline) { current.baseline = await repository('snapshot'); current.checkpoint = current.baseline; await save(ctx); }
      if (current.candidate && current.status === 'paused') {
       const reconciled = await repository('reconcile-commit', current);
       if (reconciled.matched) { current.status = 'completed'; current.commit = reconciled.commit; current.checkpoint = reconciled.snapshot; await save(ctx); return current; }
      }
      return await executeWorkflow(current, { directory, cwd: ctx.cwd, signal: controller!.signal, save: () => save(ctx), repository,
       activeTools: pi.getActiveTools(), systemPrompt: ctx.getSystemPrompt(), spawn: dependencies.spawn,
       onActivity: (activity: any) => update?.(result(`${activity.role}: ${activity.label ?? activity.kind}`, { activity })),
      });
     } finally { await release(); }
    })();
    try {
     const completed = await operation;
     return result(JSON.stringify({ status: completed.status, commit: completed.commit, reason: completed.reason, review: completed.reviews.at(-1), artifacts: directory }, null, 2), { runId: completed.id });
    } catch (error: any) {
     current.status = controller?.signal.aborted ? 'paused' : 'blocked'; current.reason = String(error.message ?? error);
     await save(ctx);
     throw error;
    } finally {
     signal?.removeEventListener('abort', abort); busy = false; authorizedTool = undefined; operation = undefined; controller = undefined;
    }
   },
  });
  pi.registerCommand('spec', { description: 'Review or agree the pending specification', handler: async (_args: string, ctx: any) => {
   const response = await agreement(ctx);
   pi.sendMessage({ customType: 'spec-agreement', content: response.content, display: true }, { triggerTurn: current?.status === 'agreed' });
  } });
  pi.registerCommand('workflow', { description: 'Inspect, resume, or abandon the current autonomous run', handler: async (args: string, ctx: any) => {
   if (args.trim() === 'stop') { await stop(); return; }
   if (!current) { ctx.ui.notify('No workflow on this branch', 'info'); return; }
   if (busy) { ctx.ui.notify('Workflow is running; use Escape or /workflow stop', 'info'); return; }
   const choice = await ctx.ui.select(`${current.spec.title}: ${current.status}\n${current.reason ?? ''}`, ['Resume after reconciliation', 'Abandon run', 'Keep paused']);
   if (choice === 'Abandon run') {
    current.status = 'abandoned'; await save(ctx); current = null;
    pi.appendEntry(ENTRY, { id: 'none', specHash: '' }); publish(ctx); return;
   }
   if (choice !== 'Resume after reconciliation') return;
   if (current.status === 'draft' || current.status === 'completed') { ctx.ui.notify('Use /spec for agreement; completed runs cannot be replayed', 'warning'); return; }
   if (current.ownerSession !== ctx.sessionManager.getSessionId()) throw new Error('Resume the owning session');
   // Retry only after an explicit user recovery action. Preserve completed nodes,
   // but interrupted/blocked tasks must inspect partial work before proceeding.
   for (const task of current.graph?.tasks ?? []) if (['blocked', 'interrupted', 'running'].includes(task.status)) {
    task.status = 'pending'; task.instructions = `Reconcile existing partial changes before continuing; do not replay blindly.\n${task.instructions}`;
   }
   current.status = 'paused'; current.reconcileRequested = true; await save(ctx);
   pi.sendMessage({ customType: 'workflow-resume', content: 'Resume the approved run with run_workflow. If checkout drift is reported, investigate and group the recovery decisions; do not overwrite it.', display: true }, { triggerTurn: true });
  } });
 };
}
export default createWorkflowExtension();
