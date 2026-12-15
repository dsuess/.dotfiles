import { SettingsManager, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import path from 'node:path';
import os from 'node:os';
import { diagramErrors, review } from './viewer.ts';

type Draft = { spec: string } | { error: string };

export function findDraft(text: string): Draft | undefined {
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

// The accepted spec is handed back to the parent, which runs the saved
// approved-outcome workflow through pi-subagents and owns any follow-up with the user.
export function handoff(spec: string, agentDir: string) {
  const script = path.join(agentDir, 'workflows/approved-outcome.js');
  return `The user accepted the following spec in the viewer. Call SubagentWorkflow now with scriptPath "${script}" and args {"outcome": <the exact spec text below, unchanged>}. Do not run it as an ordinary task yourself.

When the workflow returns:
- verified: report the achieved outcome, the verifier's per-scenario evidence, and any proof corrections.
- needs-decision: batch the returned questions to the user in one ask_user_question call, amend the spec with the answers, present it again in a pi-outcome-spec block, and require fresh verification after acceptance.
- stalled, unverified or incomplete: report the findings and what remains unverified; do not claim success.
- Any proof corrections are suggestions for amending the spec with the user, not agreed changes.

\`\`\`\`spec
${spec}
\`\`\`\``;
}

export default function (pi: ExtensionAPI) {
  if (process.env.PI_SUBAGENT_CHILD === '1' || process.env.PI_SRT_ROUTING_HOST_TOOLS !== undefined) return;
  const agentDir = () => process.env.PI_CODING_AGENT_DIR ?? path.join(os.homedir(), '.pi/agent');
  const editorCommand = (ctx: ExtensionContext) => SettingsManager.create(ctx.cwd).getExternalEditorCommand();
  const tui = (ctx: ExtensionContext) => ctx.mode === 'tui';
  const note = (content: string) => pi.sendMessage({ customType: 'spec-viewer', content, display: true });

  async function present(spec: string, ctx: ExtensionContext) {
    if (!ctx.hasUI) throw new Error('Spec acceptance requires an interactive session');
    let accepted: string | undefined;
    if (tui(ctx)) accepted = await review(ctx, { title: 'Accept this outcome and proof?', text: spec, editorCommand: editorCommand(ctx) });
    else if (await ctx.ui.confirm('Accept this outcome and proof?', spec)) accepted = spec;
    if (!accepted?.trim()) { note('Spec not accepted; nothing was started.'); return; }
    pi.sendUserMessage(handoff(accepted.trim(), agentDir()));
  }

  pi.registerCommand('drive-with-spec', {
    description: 'Review a spec (argument or editor) and run it through the approved-outcome workflow',
    handler: async (args, ctx) => {
      const spec = args.trim() || (await ctx.ui.editor('Paste the spec', ''))?.trim();
      if (spec) await present(spec, ctx);
    },
  });

  // Only the final reply of a completed turn may open review; a draft whose
  // diagrams would not render goes back to the model, never to the user.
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
    if ('error' in candidate) { note(`Spec draft not shown: ${candidate.error} Use /drive-with-spec to review it manually.`); return; }
    if (ctx.hasPendingMessages()) { note('Spec draft not shown: a queued message is pending. Use /drive-with-spec to review it manually.'); return; }
    const errors = tui(ctx) ? diagramErrors(candidate.spec, (process.stdout.columns || 100) - 2) : [];
    if (errors.length && rewrites < 2) {
      rewrites++;
      pi.sendUserMessage(`The spec draft was not shown to the user because its Mermaid diagrams do not render in the terminal viewer:\n${errors.map(e => `- ${e}`).join('\n')}\nFix the diagrams and return the whole spec again in one pi-outcome-spec block.`);
      return;
    }
    rewrites = 0;
    if (errors.length) { note(`Spec draft not shown: diagrams still fail after 2 rewrites.\n${errors.join('\n')}`); return; }
    try { await present(candidate.spec, ctx); }
    catch (error) { note(`Spec review failed: ${error instanceof Error ? error.message : String(error)}`); }
  });
}
