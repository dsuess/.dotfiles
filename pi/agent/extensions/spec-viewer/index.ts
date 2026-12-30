import { SettingsManager, type ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import path from 'node:path';
import os from 'node:os';
import { review } from './viewer.ts';
import { catalog, compose, display, launcherPins, planErrors, split, type RunPlan } from './plan.ts';

const role = Type.Object({
  model: Type.String({ description: 'Exact provider/id from the catalog.' }),
  family: Type.String({ description: 'Model family judged from the name, e.g. anthropic, openai, google, moonshot, zhipu.' }),
});
const planSchema = Type.Object({
  implementer: role,
  reviewer: role,
  rounds: Type.Object({
    ceiling: Type.Integer({ minimum: 1, maximum: 10, description: 'Hard cap on review rounds.' }),
    patience: Type.Optional(Type.Integer({ minimum: 1, description: 'Rounds without progress before stopping. Default 1.' })),
  }),
  rationale: Type.String({ description: 'Why these models and this ceiling, naming any risk that justified a stronger model.' }),
  unrecognized: Type.Optional(Type.Array(Type.String(), { description: 'Chosen models you do not recognize and judged from metadata only.' })),
  userOverrides: Type.Optional(Type.Array(Type.String(), { description: 'What the user asked for.' })),
  allowSameFamily: Type.Optional(Type.Boolean({ description: 'Only when the user explicitly asked for same-family review.' })),
});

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
    description: 'Show a proposed spec and run plan for explicit user review. Only an accepted result authorizes the approved-outcome workflow.',
    defaultActive: false,
    parameters: Type.Object({
      spec: Type.String({ minLength: 1, maxLength: 16000, description: 'Complete Markdown spec, without an outer fence and without the run plan.' }),
      plan: planSchema,
    }),
    async execute(_id, { spec, plan }, signal, _update, ctx) {
      const result = (text: string) => ({ content: [{ type: 'text' as const, text }], details: {} });
      if (!enabled) return result('Spec review is not active. The user must invoke /spec.');
      if (reviewing) return result('A spec review is already in progress.');
      if (!ctx.hasUI) { activate(false); return result('Spec review requires an interactive session; nothing was accepted.'); }
      if (signal?.aborted) { activate(false); return result('Spec review cancelled; nothing was accepted.'); }
      const text = spec.trim();
      if (!text || text.length > 16000) return result('The spec must contain 1–16000 non-whitespace characters. Correct it and call review_spec again.');
      const errors = planErrors(plan, ctx.modelRegistry);
      if (errors.length) return result(`Spec not shown; fix the run plan and call review_spec again:\n${errors.map(e => `- ${e}`).join('\n')}\n\nAvailable models:\n${catalog(ctx.modelRegistry)}`);

      const document = compose(text, plan as RunPlan);
      const validate = (doc: string) => { const s = split(doc); return s.error ? [s.error] : !s.spec ? ['the spec is empty'] : planErrors(s.plan, ctx.modelRegistry); };
      let reviewed: string | undefined;
      const reviewGeneration = generation;
      reviewing = true;
      try {
        if (ctx.mode === 'tui') reviewed = await review(ctx, { title: 'Accept this outcome, proof and run plan?', text: document, validate, present: display, editorCommand: SettingsManager.create(ctx.cwd).getExternalEditorCommand() });
        else if (await ctx.ui.confirm('Accept this outcome, proof and run plan?', display(document))) reviewed = document;
      } catch (error) {
        activate(false);
        return result(`Spec review failed; nothing was accepted: ${error instanceof Error ? error.message : String(error)}`);
      } finally { reviewing = false; }
      if (reviewGeneration !== generation) return result('Spec review cancelled; nothing was accepted.');
      if (signal?.aborted || !reviewed?.trim()) {
        activate(false);
        return result('Spec rejected or cancelled; nothing was accepted. Do not start implementation.');
      }
      // Inline edits bypass the viewer's Enter check, so validate the final text again.
      const final = split(reviewed);
      const finalErrors = final.error ? [final.error] : planErrors(final.plan, ctx.modelRegistry);
      if (finalErrors.length || !final.spec) {
        activate(false);
        return result(`The edited spec or run plan is invalid; nothing was accepted:\n${[...finalErrors, ...(final.spec ? [] : ['the spec is empty'])].map(e => `- ${e}`).join('\n')}`);
      }
      try { baseline ??= await snapshot(ctx.cwd); } catch (error) {
        activate(false);
        return result(`Could not record the baseline; nothing was accepted: ${error instanceof Error ? error.message : String(error)}`);
      }
      accepted = final.spec;
      activate(false);
      return result(`The user accepted the spec and run plan. Call SubagentWorkflow now with scriptPath ${JSON.stringify(script())} and args ${JSON.stringify({ outcome: accepted, plan: final.plan, baseline })}. Pass these args exactly. Do not implement it yourself.

When the workflow returns: if verified, report the evidence, diffstat and models used. If needs-decision, batch its questions, amend the spec or plan, and call review_spec again after it is reactivated. Otherwise report the stop reason, what remains unverified, and any bestTree (the user may restore it with \`git read-tree <id> && git checkout-index -a -f\`; never restore it yourself).`);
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
      const pins = Object.entries(launcherPins()).map(([r, m]) => `- the launcher pins the ${r} to ${m}`).join('\n');
      pi.sendUserMessage(`Start spec-driven development for the request below, or use the current conversation if it is empty. Read and follow ~/.agents/skills/spec-driven-development/SKILL.md and use grill-with-docs for substantial spec interviews. Do not start implementation before the spec is accepted.

Available models for the run plan:
${catalog(ctx.modelRegistry) || '(none reported)'}${pins ? `\n\nLauncher pins (must be used):\n${pins}` : ''}

Request: ${args}`);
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
