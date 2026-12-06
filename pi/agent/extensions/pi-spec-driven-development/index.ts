import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { inspectCandidate } from './candidate.mjs';
import { runSubagent } from '../subagent/runtime.js';

// Qualification build only. Never activate this candidate in a deployed profile.
export default function (pi: ExtensionAPI) {
  if (process.env.PI_SDD_TEST_PROFILE !== '1' || process.env.PI_SUBAGENT_CHILD === '1') return;
  let running: AbortController | undefined;
  pi.on('session_shutdown', () => running?.abort());
  pi.registerCommand('drive-with-spec', {
    description: 'Run an accepted spec in the disposable qualification checkout',
    async handler(args, ctx) {
      if (running || !ctx.hasUI || !ctx.isIdle()) throw new Error('Workflow requires an idle interactive test session');
      if (process.env.PI_SRT_ROUTING !== '1' || !process.env.PI_SRT_ROUTING_LEASE || process.env.PI_SRT_ROUTING_WORKSPACE_ROOT !== ctx.cwd) throw new Error('A ready routed fixture workspace is required');
      const spec = args.trim() || await ctx.ui.editor('Outcome, exclusions, and proof', '');
      if (!spec?.trim()) return;
      const models = JSON.parse(await readFile(path.join(process.env.PI_CODING_AGENT_DIR!, 'workflow-models.json'), 'utf8'));
      for (const role of ['planner','worker','verifier']) {
        const id = models[role] ?? '', slash = id.indexOf('/');
        if (slash < 1 || !ctx.modelRegistry.find(id.slice(0, slash), id.slice(slash + 1))) throw new Error(`Missing ${role} model: ${id}`);
      }
      if (!await ctx.ui.confirm('Accept this exact spec for the test checkout?', spec)) return;
      const { runAgreedSpec } = await import('./graph.ts');
      running = new AbortController();
      try {
        const baseline = await inspectCandidate(ctx.cwd);
        const result = await runAgreedSpec(spec, async (role, prompt, session, signal) => {
          ctx.ui.setStatus('spec-driven-development', `Spec: ${role}`);
          const allowed = role === 'planner' ? ['read','grep','find','ls'] : role === 'worker' ? ['read','grep','find','ls','write','edit','bash'] : ['read','grep','find','ls','bash'];
          const before = role === 'verifier' ? await inspectCandidate(ctx.cwd) : undefined;
          if (before) {
            if (before.index !== baseline.index || before.head !== baseline.head) throw new Error('Staging or HEAD changed: cannot verify candidate');
            const changed = [...new Set([...Object.keys(baseline.paths), ...Object.keys(before.paths)])].filter(p => baseline.paths[p] !== before.paths[p]);
            prompt += `\nPaths changed since agreement (not necessarily owned by this run): ${JSON.stringify(changed)}`;
          }
          const evidence: string[] = []; const commands = new Map<string,string>();
          const r = await runSubagent({ prompt, model: models[role], thinkingLevel: 'high', cwd: ctx.cwd,
            systemPrompt: ctx.getSystemPrompt(), activeTools: allowed.filter(x => pi.getActiveTools().includes(x)), signal,
            onEvent(e) {
              if (role !== 'verifier' || e.toolName !== 'bash') return;
              if (e.type === 'tool_execution_start') commands.set(e.toolCallId, e.args.command);
              if (e.type === 'tool_execution_end' && !e.isError && commands.has(e.toolCallId)) evidence.push(`${commands.get(e.toolCallId)}: ${JSON.stringify(e.result).slice(0, 1500)}`);
            },
          }, { workflowSessionId: session });
          if (r.details.model !== models[role] || r.details.outputTruncated) throw new Error(`Unexpected model or incomplete ${role} report`);
          if (before && before.fingerprint !== (await inspectCandidate(ctx.cwd)).fingerprint) throw new Error('Candidate changed during verification: proof discarded');
          return { output: r.output, evidence };
        }, async ({spec: currentSpec, questions, summary}) => {
          const candidate = (await inspectCandidate(ctx.cwd)).fingerprint;
          const delta = await ctx.ui.editor(`Refine the spec together\n${summary}\n${questions.map((q,i) => `${i+1}. ${q}`).join('\n')}\nEnter all decisions as one amendment (Esc leaves the result provisional)`, '');
          if (!delta?.trim() || running?.signal.aborted) return;
          if (!await ctx.ui.confirm('Agree to the amended outcome and proof?', `${currentSpec}\n\nClarification:\n${delta.trim()}`)) return;
          if (candidate !== (await inspectCandidate(ctx.cwd)).fingerprint) throw new Error('Workspace changed during refinement; stopped before resuming the writer');
          return delta;
        }, running.signal);
        pi.sendMessage({ customType: 'spec-driven-development', content: `Test run: ${result.disposition}\n${result.summary}\n${[...(result.questions ?? []), ...(result.evidence ?? [])].join('\n')}`, display: true });
      } finally { running = undefined; ctx.ui.setStatus('spec-driven-development', undefined); }
    },
  });
}
