import { activityFor } from '../tasks/activity.ts';
import { createSpecProgress } from './progress.ts';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';

/** Private role events never put prompts, arguments or output into the Tasks surface. */
export function createSpecTasks(ctx: ExtensionContext, log: (label: string, timestamp: string) => void) {
  const tui = ctx.mode === 'tui';
  const tasks = tui ? activityFor(ctx.sessionManager, ctx.ui) : undefined;
  const row = 'spec:phase';
  const shells = new Set<string>();
  const progress = createSpecProgress(tui ? { setWidget() {} } : ctx.ui, log);
  let retired = false, announced = false;
  const clear = () => {
    tasks?.remove(row);
    for (const id of shells) tasks?.remove(id);
    shells.clear();
  };
  const phase = (label: string, heartbeat = true, model?: string) => {
    if (retired) return;
    announced = true;
    progress.phase(label, tui ? false : heartbeat);
    clear();
    if (tasks && !label.startsWith('Finished') && label !== 'Cancelled' && !label.startsWith('Failed')) {
      const [role, detail] = label.split(' — ');
      tasks.start(row, detail ? `Spec ${role}` : 'Spec', label === 'Waiting for your refinement' ? 'Needs your input' : detail ?? label, model, Boolean(model));
    }
  };
  return {
    phase,
    event(e: { type: string; toolName?: string; toolCallId?: string; assistantMessageEvent?: { type: string } }, aborted = false) {
      if (retired || aborted) return;
      progress.event(e);
      tasks?.touch(row);
      if (!tasks || e.toolName !== 'bash' || !e.toolCallId) return;
      const id = `spec:shell:${e.toolCallId}`;
      if (e.type === 'tool_execution_start') { shells.add(id); tasks.start(id, '💻 Shell', 'running'); }
      else if (e.type === 'tool_execution_end') { shells.delete(id); tasks.remove(id); }
    },
    fail(cancelled: boolean) {
      if (announced) phase(cancelled ? 'Cancelled' : 'Failed — see error', false);
    },
    close(cancelled = false) {
      if (retired) return;
      if (cancelled && announced) phase('Cancelled', false);
      retired = true;
      progress.close();
      clear();
    },
  };
}
