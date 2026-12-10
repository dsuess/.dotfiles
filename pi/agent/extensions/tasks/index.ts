import { Type } from 'typebox';
import { createLocalBashOperations, type ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { activityFor } from './activity.ts';
import { Jobs } from './jobs.ts';
import { installRuntime, removeRuntime } from './routing.ts';

export default function (pi: ExtensionAPI) {
  if (process.env.PI_SUBAGENT_CHILD === '1') return;
  let jobs: Jobs | undefined;
  let runtime: object | undefined;
  const shells = new Map<string, () => void>();
  let ordinal = 0, retired = false;
  const beginShell = (ctx: any, id: string) => {
    if (retired || ctx.mode !== 'tui') return () => {};
    const rows = activityFor(ctx.sessionManager, ctx.ui), key = `foreground:${id}`;
    rows.start(key, '💻 Shell', 'running');
    return () => rows.remove(key);
  };
  pi.on('session_start', (_event, ctx) => {
    retired = false; runtime = ctx.sessionManager;
    if (ctx.mode === 'tui') { jobs = new Jobs(ctx); installRuntime(ctx.sessionManager, jobs); }
    pi.setActiveTools(pi.getActiveTools());
  });
  pi.on('tool_call', event => {
    if (event.parentToolCallId && (event.toolName === 'shell_bg_start' || event.toolName === 'shell_bg_query')) return { block: true, reason: 'Background jobs are available only to the top-level assistant' };
  });
  pi.on('tool_execution_start', (event, ctx) => {
    if (event.toolName === 'bash') shells.set(event.toolCallId, beginShell(ctx, `tool:${event.toolCallId}`));
  });
  pi.on('tool_execution_end', event => { shells.get(event.toolCallId)?.(); shells.delete(event.toolCallId); });
  pi.on('user_bash', (_event, ctx) => {
    if (process.env.PI_SRT_ROUTING === '1' || process.env.PI_SRT_ROUTING_SANDBOX === '1') return;
    const operations = createLocalBashOperations();
    return { operations: { exec(command, cwd, options) {
      const clear = beginShell(ctx, `user:${++ordinal}`);
      return operations.exec(command, cwd, options).finally(clear);
    } } };
  });
  pi.on('session_shutdown', async () => {
    retired = true;
    for (const clear of shells.values()) clear(); shells.clear();
    const old = jobs; jobs = undefined;
    if (old) { await old.close(); if (runtime) removeRuntime(runtime, old); }
    runtime = undefined;
  });
  const current = (ctx: any) => {
    if (ctx.mode !== 'tui' || !jobs) throw new Error('Background shell jobs require an interactive terminal');
    return jobs;
  };
  pi.registerCommand('shell-bg', { description: 'Start a background shell job', handler: async (args, ctx) => {
    try { const id = current(ctx).start(args); ctx.ui.notify(`Shell #${id} started`, 'info'); }
    catch (error) { ctx.ui.notify(error instanceof Error ? error.message : String(error), 'error'); }
  } });
  pi.registerCommand('tasks', { description: 'Inspect or stop background shell jobs', handler: async (args, ctx) => {
    try {
      const manager = current(ctx), [action, id] = args.trim().split(/\s+/);
      if (action === 'stop' && id) { await manager.stop(id); return; }
      if (action && action !== 'list') { ctx.ui.notify(JSON.stringify(manager.query(action, true), null, 2), 'info'); return; }
      const list = manager.list();
      if (!list.length) { ctx.ui.notify('No background shell jobs', 'info'); return; }
      const choice = await ctx.ui.select('Background shell jobs', list.map(job => `#${job.id} · ${job.state}`));
      if (!choice) return;
      const selected = /^#(\d+)/.exec(choice)?.[1]; if (!selected) return;
      const details = manager.query(selected, true);
      const next = await ctx.ui.select(`Shell #${selected} · ${details.state}\n${details.tail || '(no output)'}`, ['Close', 'Stop job']);
      if (next === 'Stop job') await manager.stop(selected);
    } catch (error) { ctx.ui.notify(error instanceof Error ? error.message : String(error), 'error'); }
  } });
  const prepareLoadout = () => jobs ? {} : { hiddenDeclarations: ['shell_bg_start', 'shell_bg_query'] };
  pi.registerTool({
    name: 'shell_bg_start', label: 'Start background shell', description: 'Explicitly start a background shell job. Output is available only by explicit query.',
    parameters: Type.Object({ command: Type.String({ minLength: 1 }) }, { additionalProperties: false }),
    prepareLoadout,
    async execute(_id, params, _signal, _update, ctx) {
      const id = current(ctx).start(params.command);
      return { content: [{ type: 'text', text: `Shell #${id} started` }], details: { id } };
    },
  });
  pi.registerTool({
    name: 'shell_bg_query', label: 'Query background shell', description: 'Query a background shell job. Request tail=true to read its bounded output.',
    parameters: Type.Object({ id: Type.String(), tail: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
    prepareLoadout,
    async execute(_id, params, _signal, _update, ctx) {
      const result = current(ctx).query(params.id, params.tail);
      return { content: [{ type: 'text', text: JSON.stringify(result) }], details: result };
    },
  });
}
