import { SettingsManager, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { lockWorktree } from './worktree-lock.mjs';
import { inspectCandidate, loadBaseline, saveBaseline } from './candidate.mjs';
import { runSubagent } from '../subagent/runtime.js';
import { diagramErrors, review } from './viewer.ts';
import { Text } from '@earendil-works/pi-tui';
import { PROGRESS_KEY } from './progress.ts';
import { createSpecTasks } from './tasks.ts';
import { reserveSpec } from '../tasks/admission.ts';
import type { Role } from './graph.ts';

type Draft = { spec: string } | { error: string };

function findDraft(text: string): Draft | undefined {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let fence: { marker: string; start: number; spec: boolean } | undefined;
  for (const [i, line] of lines.entries()) {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!match) continue;
    const [, marker, info] = match;
    if (fence) {
      if (marker[0] !== fence.marker[0] || marker.length < fence.marker.length || info.trim()) continue;
      if (fence.spec) {
        if (marker !== fence.marker) return { error: 'The pi-outcome-spec fences must match.' };
        if (lines.slice(i + 1).some(line => line.trim())) return { error: 'Put one pi-outcome-spec block at the end of the reply.' };
        const spec = lines.slice(fence.start + 1, i).join('\n').trim();
        if (!spec || spec.length > 16000) return { error: 'The draft must contain 1–16000 characters.' };
        return { spec };
      }
      fence = undefined;
    } else {
      fence = { marker, start: i, spec: marker[0] === '`' && info.trim() === 'pi-outcome-spec' };
    }
  }
  return fence?.spec ? { error: 'The pi-outcome-spec block is missing its closing fence.' } : undefined;
}

export default function (pi: ExtensionAPI) {
  if (process.env.PI_SUBAGENT_CHILD === '1') return;
  let running: AbortController | undefined;
  let cancelProgress: (() => void) | undefined;
  pi.registerEntryRenderer<{ label: string; timestamp: string }>(PROGRESS_KEY, (entry, _options, theme) =>
    new Text(entry.data ? `${theme.fg('dim', entry.data.timestamp.slice(11, 19) + 'Z')}  Spec: ${entry.data.label}` : '', 0, 0));
  const editorCommand = (ctx: ExtensionContext) => SettingsManager.create(ctx.cwd).getExternalEditorCommand();
  const tui = (ctx: ExtensionContext) => ctx.mode === 'tui';
  pi.on('session_shutdown', () => { running?.abort(); cancelProgress?.(); });
  async function drive(args: string, ctx: ExtensionContext) {
    if (running || !ctx.hasUI || !ctx.isIdle()) throw new Error('Workflow requires an idle interactive session');
    const releaseSpec = reserveSpec(ctx.sessionManager);
    try { return await driveReserved(args, ctx); }
    finally { releaseSpec(); }
  }
  async function driveReserved(args: string, ctx: ExtensionContext) {
    if (process.env.PI_SRT_ROUTING === '1' && (!process.env.PI_SRT_ROUTING_LEASE || process.env.PI_SRT_ROUTING_WORKSPACE_ROOT !== ctx.cwd)) throw new Error('A ready routed workspace is required');
    const models = JSON.parse(await readFile(path.join(process.env.PI_CODING_AGENT_DIR ?? path.join(os.homedir(), '.pi/agent'), 'settings.json'), 'utf8')).workflowModels ?? {};
    for (const role of ['planner','worker','verifier']) {
      const id = models[role] ?? '', slash = id.indexOf('/');
      if (slash < 1 || !ctx.modelRegistry.find(id.slice(0, slash), id.slice(slash + 1))) throw new Error(`Missing ${role} model: ${id}`);
    }
    const sessionFile = ctx.sessionManager.getSessionFile();
    if (!sessionFile || !await access(sessionFile).then(() => true, () => false)) throw new Error('Start the spec conversation in a saved Pi session before running the workflow; temporary or empty sessions cannot recover.');
    const marker = 'spec-driven-development:run';
    const previous = ctx.sessionManager.getBranch().findLast(entry => entry.type === 'custom' && entry.customType === marker);
    const runId = previous?.type === 'custom' ? (previous.data as any)?.runId : undefined;
    if (runId && args.trim()) throw new Error('This session has a pending run. Use /drive-with-spec without arguments to recover it.');
    if (running) throw new Error('A workflow is already running');
    running = new AbortController();
    // Subagents run while the parent agent is idle; keep Herdr from reporting idle.
    pi.events.emit('herdr:working', { active: true });
    // RPC keeps its existing progress widget. TUI uses the shared Tasks widget.
    const tasks = createSpecTasks(ctx, (label, timestamp) => pi.appendEntry(PROGRESS_KEY, { label, timestamp }));
    const phase = tasks.phase;
    cancelProgress = () => tasks.close(true);
    let previousRole: Role | undefined;
    let lock;
    try {
      if (runId) phase('Recovering saved run');
      lock = await lockWorktree(path.join(os.homedir(), '.pi/private-spec-runs/locks'), ctx.cwd);
      const { RecoveryStore } = await import('./recovery.ts');
      const { runAgreedSpec } = await import('./graph.ts');
      const binding = JSON.stringify([ctx.sessionManager.getSessionId(), ctx.cwd, models.planner, models.worker, models.verifier]);
      const fingerprint = async () => (await inspectCandidate(ctx.cwd)).fingerprint;
      const store = new RecoveryStore(path.join(os.homedir(), '.pi/private-spec-runs/runs'), binding, fingerprint);
      const saved = runId ? (await store.load(runId)).snapshot.state.input as any : undefined;
      if (saved && saved.binding !== binding) throw new Error('Pending run is not owned by this session, checkout and model configuration');
      let spec = saved?.spec ?? (args.trim() || await ctx.ui.editor('Outcome, exclusions, and proof', ''));
      if (!spec?.trim()) return;
      if (!saved) {
        const accepted = tui(ctx) ? await review(ctx, { title: 'Accept this spec and start local implementation?', text: spec, editorCommand: editorCommand(ctx) })
          : await ctx.ui.confirm('Accept this spec and start local implementation?', spec) ? spec : undefined;
        if (!accepted?.trim()) return;
        spec = accepted;
      }
      phase(saved ? 'Loading checkout baseline' : 'Preparing checkout baseline');
      const baselines = path.join(os.homedir(), '.pi/private-spec-runs/baselines');
      const { summary: baseline, paths: baselinePaths } = saved ? await loadBaseline(baselines, saved.baseline) : await saveBaseline(baselines, ctx.cwd);
      const result = await runAgreedSpec(spec, async (role, prompt, session, signal) => {
        if (running?.signal.aborted) throw new Error('Spec workflow cancelled');
        ctx.ui.setStatus('spec-driven-development', `Spec: ${role}`);
        phase(role === 'planner' ? (previousRole === 'worker' ? 'Planner — revising plan' : 'Planner — planning')
          : role === 'worker' ? (previousRole === 'verifier' ? 'Worker — repairing findings' : 'Worker — implementing')
            : 'Verifier — checking candidate', true, models[role]);
        previousRole = role;
        const allowed = role === 'planner' ? ['read','grep','find','ls'] : role === 'worker' ? ['read','grep','find','ls','write','edit','bash'] : ['read','grep','find','ls','bash'];
        const before = role === 'verifier' ? await inspectCandidate(ctx.cwd) : undefined;
        if (before) {
          if (before.index !== baseline.index || before.head !== baseline.head) throw new Error('Staging or HEAD changed: cannot verify candidate');
          const changed = [...new Set([...Object.keys(baselinePaths), ...Object.keys(before.paths)])].filter(p => baselinePaths[p] !== before.paths[p]);
          prompt += `\nPaths changed since agreement (not necessarily owned by this run): ${JSON.stringify(changed)}`;
        }
        const evidence: { command:string; output:string; failed:boolean }[] = []; const commands = new Map<string,string>();
        const r = await runSubagent({ prompt, model: models[role], thinkingLevel: 'high', cwd: ctx.cwd,
          systemPrompt: `${ctx.getSystemPrompt()}\nYou are the private ${role} in an accepted spec workflow, not the user-facing assistant. ${role === 'planner' ? 'Return your private plan.' : 'After using tools, your entire final response MUST be exactly the requested JSON object, starting with { and ending with }. Do not preface or explain it.'}`, activeTools: allowed.filter(x => pi.getActiveTools().includes(x)), signal,
          onEvent(e) {
            tasks.event(e, signal?.aborted);
            if (role !== 'verifier' || e.toolName !== 'bash') return;
            if (e.type === 'tool_execution_start') commands.set(e.toolCallId, e.args.command);
            if (e.type === 'tool_execution_end' && commands.has(e.toolCallId)) evidence.push({ command: commands.get(e.toolCallId)!, output: JSON.stringify(e.result).slice(0, 1500), failed: !!e.isError });
          },
        }, { workflowSessionId: session });
        if (r.details.model !== models[role] || r.details.outputTruncated) throw new Error(`Unexpected model or incomplete ${role} report`);
        if (before && before.fingerprint !== (await inspectCandidate(ctx.cwd)).fingerprint) throw new Error('Candidate changed during verification: proof discarded');
        return { output: r.output, evidence, fingerprint: before?.fingerprint };
      }, async ({spec: currentSpec, questions, summary}) => {
        const candidate = (await inspectCandidate(ctx.cwd)).fingerprint;
        phase('Waiting for your refinement', false);
        previousRole = undefined;
        const asked = `${summary}\n\n${questions.map((q,i) => `${i+1}. ${q}`).join('\n')}`;
        if (tui(ctx)) await review(ctx, { title: 'Open questions — press enter, then answer them all as one amendment', text: asked, editorCommand: '' }, false);
        let delta = await ctx.ui.editor(tui(ctx) ? 'Enter all decisions as one amendment (Esc leaves the result provisional)' : `Refine the spec together\n${asked}\nEnter all decisions as one amendment (Esc leaves the result provisional)`, '');
        if (!delta?.trim() || running?.signal.aborted) return;
        if (tui(ctx)) delta = await review(ctx, { title: 'Agree to the amended outcome and proof?', context: `${currentSpec}\n\n## Clarification`, text: delta.trim(), editorCommand: editorCommand(ctx) });
        else if (!await ctx.ui.confirm('Agree to the amended outcome and proof?', `${currentSpec}\n\nClarification:\n${delta.trim()}`)) return;
        if (!delta?.trim()) return;
        if (candidate !== (await inspectCandidate(ctx.cwd)).fingerprint) throw new Error('Workspace changed during refinement; stopped before resuming the writer');
        return delta;
      }, running.signal, { store, runId, binding, baseline, fingerprint, onStart: id => {
        if (id !== runId) pi.appendEntry(marker, { runId: id });
      } });
      phase(`Finished — ${result.disposition}`, false);
      tasks.close();
      pi.sendMessage({ customType: 'spec-driven-development', content: `Spec run: ${result.disposition}\n${result.summary}\n${[...(result.questions ?? []), ...(result.observations ?? []).map(o => `${o.criterion}: ${o.observed}`), ...(result.evidence ?? []).map(e => `${e.command}: ${e.output}`)].join('\n')}`, display: true });
      pi.appendEntry(marker, {runId: null});
      if (tui(ctx)) await review(ctx, { title: `Spec run: ${result.disposition}`, editorCommand: '', text: [String(result.summary),
        ...(result.questions?.length ? ['## Open questions', ...result.questions.map((q: string) => `- ${q}`)] : []),
        ...(result.observations?.length ? ['## Observations', ...result.observations.map((o: any) => `- **${o.criterion}**: ${o.observed}`)] : []),
        ...(result.evidence?.length ? ['## Evidence', ...result.evidence.map((e: any) => `\`${e.command}\`${e.failed ? ' (failed)' : ''}\n\n\`\`\`\n${e.output}\n\`\`\``)] : [])].join('\n\n') }, false);
    } catch (error) {
      tasks.fail(running.signal.aborted);
      throw error;
    } finally {
      tasks.close();
      cancelProgress = undefined;
      try { await lock?.close(); }
      finally { running = undefined; pi.events.emit('herdr:working', { active: false }); ctx.ui.setStatus('spec-driven-development', undefined); }
    }
  }
  pi.registerCommand('drive-with-spec', { description: 'Review the spec or resume a pending run', handler: drive });
  // A completed assistant draft may open review, never authorize a writer. Only
  // inspect the final response of this turn, not repository text or chat history.
  // A draft whose diagrams would not render goes back to the model, never to the user.
  let draft: Draft | undefined, rewrites = 0;
  pi.on('input', event => { if (event.source !== 'extension') rewrites = 0; });
  pi.on('agent_start', () => { draft = undefined; });
  pi.on('message_end', event => {
    if (event.message.role !== 'assistant') return;
    draft = undefined;
    if (event.message.stopReason !== 'stop') return;
    draft = findDraft(event.message.content.filter(c => c.type === 'text').map(c => c.text).join('\n'));
  });
  pi.on('agent_settled', async (event, ctx) => {
    const candidate = draft; draft = undefined;
    if (!candidate || event.aborted || !ctx.hasUI) return;
    const notShown = (reason: string) => pi.sendMessage({ customType: 'spec-driven-development', content: `Spec draft not shown: ${reason} Use /drive-with-spec to review it manually.`, display: true });
    if ('error' in candidate) { notShown(candidate.error); return; }
    if (running || ctx.hasPendingMessages()) { notShown('A workflow or queued message is pending.'); return; }
    const { spec } = candidate;
    const errors = tui(ctx) ? diagramErrors(spec, (process.stdout.columns || 100) - 2) : [];
    if (errors.length && rewrites < 2) {
      rewrites++;
      pi.sendUserMessage(`The spec draft was not shown to the user because its Mermaid diagrams do not render in the terminal viewer:\n${errors.map(e => `- ${e}`).join('\n')}\nFix the diagrams and return the whole spec again in one pi-outcome-spec block.`);
      return;
    }
    if (errors.length) {
      rewrites = 0;
      pi.sendMessage({ customType: 'spec-driven-development', content: `Spec draft not shown: diagrams still fail after 2 rewrites.\n${errors.join('\n')}`, display: true });
      return;
    }
    rewrites = 0;
    try { await drive(spec, ctx); }
    catch (error) { pi.sendMessage({ customType: 'spec-driven-development', content: `Spec run failed: ${error instanceof Error ? error.message : String(error)}`, display: true }); }
  });
}
