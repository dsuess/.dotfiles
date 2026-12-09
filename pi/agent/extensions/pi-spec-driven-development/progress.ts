import type { ExtensionContext } from '@earendil-works/pi-coding-agent';

export const PROGRESS_KEY = 'spec-driven-development:progress';

type ChildEvent = { type: string; toolName?: string; assistantMessageEvent?: { type: string } };

export function createSpecProgress(ui: Pick<ExtensionContext['ui'], 'setWidget'>, log: (label: string, timestamp: string) => void) {
  let timer: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  let label = '', activity = '', lastRow = '';
  let started = 0, lastEvent = 0;
  const elapsed = (ms: number) => {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  };
  const render = () => {
    const now = Date.now();
    const silence = now - lastEvent;
    const detail = [activity, silence >= 30_000 ? `no activity reported for ${elapsed(silence)}` : ''].filter(Boolean).join(' · ');
    const row = `Spec: ${label} · ${elapsed(now - started)}${detail ? ` · ${detail}` : ''}`;
    if (row !== lastRow) ui.setWidget(PROGRESS_KEY, [row], { placement: 'belowEditor' });
    lastRow = row;
  };
  return {
    phase(next: string, heartbeat = true) {
      if (closed) return;
      clearInterval(timer);
      timer = undefined;
      label = next;
      activity = '';
      started = lastEvent = Date.now();
      log(label, new Date(started).toISOString());
      render();
      if (heartbeat) {
        timer = setInterval(render, 5_000);
        timer.unref?.();
      }
    },
    event(event: ChildEvent) {
      if (closed || !timer) return;
      // Only fixed labels cross from the private child into the UI.
      lastEvent = Date.now();
      switch (event.type) {
        case 'agent_start': activity = 'waiting for model'; break;
        case 'tool_execution_start': activity = event.toolName === 'bash' ? 'running shell' : 'using tools'; break;
        case 'tool_execution_end': activity = 'tool finished'; break;
        case 'auto_retry_start': activity = 'retrying model request'; break;
        case 'message_update': {
          const kind = event.assistantMessageEvent?.type;
          if (kind?.startsWith('thinking_')) activity = 'thinking';
          else if (kind?.startsWith('text_')) activity = 'receiving model response';
          break;
        }
      }
    },
    close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      if (lastRow) ui.setWidget(PROGRESS_KEY, undefined);
    },
  };
}
