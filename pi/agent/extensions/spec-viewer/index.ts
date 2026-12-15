import { SettingsManager, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import path from 'node:path';
import os from 'node:os';
import { diagramErrors, review } from './viewer.ts';

export default function (pi: ExtensionAPI) {
  if (process.env.PI_SUBAGENT_CHILD === '1' || process.env.PI_SRT_ROUTING_HOST_TOOLS !== undefined) return;
  const agentDir = () => process.env.PI_CODING_AGENT_DIR ?? path.join(os.homedir(), '.pi/agent');
  const script = () => path.join(agentDir(), 'workflows/approved-outcome.js');
  let enabled = false;
  let accepted: string | undefined;
  let workflowId: string | undefined;
  // Kept across needs-decision re-reviews so earlier candidate changes stay in the reviewed diff.
  let baseline: string | undefined;
  let reviewing = false;
  let generation = 0;

  // Snapshot the whole working tree, untracked files included, through a temporary
  // index so no ref or the real index changes. The tree id scopes later review diffs.
  const SNAPSHOT = 'D=$(mktemp -d) && { cp "$(git rev-parse --git-path index)" "$D/index" 2>/dev/null || true; } && GIT_INDEX_FILE="$D/index" git add -A && GIT_INDEX_FILE="$D/index" git write-tree; s=$?; rm -rf "$D"; exit $s';
  const inGitRepo = async (cwd: string) => {
    const r = await pi.exec('git', ['rev-parse', '--is-inside-work-tree'], { cwd, timeout: 10000 });
    return r.code === 0 && r.stdout.trim() === 'true';
  };
  const snapshot = async (cwd: string) => {
    const r = await pi.exec('sh', ['-c', SNAPSHOT], { cwd, timeout: 60000 });
    const tree = r.stdout.trim();
    if (r.code !== 0 || !/^[0-9a-f]{40,64}$/.test(tree)) throw new Error(r.stderr.trim() || `git snapshot exited ${r.code}`);
    return tree;
  };

  const activate = (on: boolean) => {
    enabled = on;
    const active = pi.getActiveTools().filter(name => name !== 'review_spec');
    pi.setActiveTools(on ? [...active, 'review_spec'] : active);
  };

  pi.registerTool({
    name: 'review_spec',
    label: 'Review Spec',
    description: 'Show a proposed spec for explicit user review. Only an accepted result authorizes the approved outcome workflow.',
    defaultActive: false,
    parameters: Type.Object({ spec: Type.String({ minLength: 1, maxLength: 16000, description: 'Complete Markdown spec, without an outer fence.' }) }),
    async execute(_id, { spec }, signal, _update, ctx) {
      const result = (text: string) => ({ content: [{ type: 'text' as const, text }], details: {} });
      if (!enabled) return result('Spec review is not active. The user must invoke /spec.');
      if (reviewing) return result('A spec review is already in progress.');
      if (!ctx.hasUI) { activate(false); return result('Spec review requires an interactive session; nothing was accepted.'); }
      if (signal?.aborted) { activate(false); return result('Spec review cancelled; nothing was accepted.'); }
      const text = spec.trim();
      if (!text || text.length > 16000) return result('The spec must contain 1–16000 non-whitespace characters. Correct it and call review_spec again.');
      if (ctx.mode === 'tui') {
        const errors = diagramErrors(text, (process.stdout.columns || 100) - 2);
        if (errors.length) return result(`Spec not shown; fix the diagrams and call review_spec again:\n${errors.map(e => `- ${e}`).join('\n')}`);
      }
      let reviewed: string | undefined;
      const reviewGeneration = generation;
      reviewing = true;
      try {
        if (ctx.mode === 'tui') reviewed = await review(ctx, { title: 'Accept this outcome and proof?', text, editorCommand: SettingsManager.create(ctx.cwd).getExternalEditorCommand() });
        else if (await ctx.ui.confirm('Accept this outcome and proof?', text)) reviewed = text;
      } catch (error) {
        activate(false);
        return result(`Spec review failed; nothing was accepted: ${error instanceof Error ? error.message : String(error)}`);
      } finally { reviewing = false; }
      if (reviewGeneration !== generation) return result('Spec review cancelled; nothing was accepted.');
      if (signal?.aborted || !reviewed?.trim()) {
        activate(false);
        return result('Spec rejected or cancelled; nothing was accepted. Do not start implementation.');
      }
      try { baseline ??= await snapshot(ctx.cwd); } catch (error) {
        activate(false);
        return result(`Could not record the baseline; nothing was accepted: ${error instanceof Error ? error.message : String(error)}`);
      }
      accepted = reviewed;
      activate(false);
      return result(`The user accepted the spec. Call SubagentWorkflow now with scriptPath ${JSON.stringify(script())}, args.baseline ${JSON.stringify(baseline)} and args.outcome set to the exact value of the JSON string below. Do not implement it yourself.\n\n${JSON.stringify(accepted)}\n\nWhen the workflow returns: if verified, report evidence and proof corrections, and show the user the returned diffstat and scope trace (each change and the spec item it serves); if needs-decision, batch its questions, amend the spec, and call review_spec again after it is reactivated; otherwise report what remains unverified. Proof corrections are suggestions, not agreed changes.`);
    },
  });

  pi.registerCommand('spec', {
    description: 'Start spec-driven development',
    handler: async (args, ctx) => {
      if (!ctx.isIdle()) { ctx.ui.notify('Wait for the current operation to finish before starting /spec.', 'warning'); return; }
      if (!await inGitRepo(ctx.cwd)) { ctx.ui.notify('/spec requires a git working tree: review is scoped to the diff since acceptance.', 'error'); return; }
      generation++;
      accepted = undefined;
      workflowId = undefined;
      baseline = undefined;
      activate(true);
      pi.sendUserMessage(`Start spec-driven development for the request below, or use the current conversation if it is empty. Read and follow ~/.agents/skills/spec-driven-development/SKILL.md and use grill-with-docs for substantial spec interviews. Do not start implementation before the spec is accepted.\n\nRequest: ${args}`);
    },
  });

  // SRT may finish startup after the command activates the tool. Reproject after
  // input readiness, without making the tool active in ordinary conversations.
  pi.on('before_agent_start', () => { if (enabled) activate(true); });
  pi.events.on('subagents:workflow_started', (event: any) => {
    if (accepted && event.name === 'approved-outcome' && event.args?.outcome === accepted) workflowId = event.id;
  });
  pi.events.on('subagents:workflow_settled', (event: any) => {
    if (!workflowId || event.id !== workflowId) return;
    workflowId = undefined;
    accepted = undefined;
    if (event.status === 'completed' && event.result?.disposition === 'needs-decision') activate(true);
    else { baseline = undefined; activate(false); }
  });
  pi.on('agent_settled', event => { if (event.aborted) { generation++; accepted = undefined; workflowId = undefined; baseline = undefined; activate(false); } });
  pi.on('session_shutdown', () => { generation++; enabled = false; accepted = undefined; workflowId = undefined; baseline = undefined; });
}
