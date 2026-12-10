import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { truncateToWidth } from '@earendil-works/pi-tui';

type Ui = Pick<ExtensionContext['ui'], 'setWidget'>;
type Row = { label: string; model?: string; phase: string; started: number; lastEvent?: number };
const KEY = 'shared-tasks';
const LIMIT = 8;

// A SessionManager survives a same-conversation reload. Runtime shutdown removes
// its own rows; never reconstruct active tasks from the session transcript.
// Pi loads each extension with an independent jiti instance and disables its
// module cache. Share the map in process memory, keyed by the session object.
const STORE = Symbol.for('dotfiles.pi.shared-tasks.activity.v1');
const memory = globalThis as typeof globalThis & { [STORE]?: WeakMap<object, Activity> };
const managers = memory[STORE] ??= new WeakMap<object, Activity>();
const safe = (value: string) => value.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').slice(0, 160);
const elapsed = (started: number) => {
  const seconds = Math.max(0, Math.floor((Date.now() - started) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};

export class Activity {
  private rows = new Map<string, Row>();
  private timer?: ReturnType<typeof setInterval>;
  constructor(private ui: Ui) {}
  bind(ui: Ui) { this.ui = ui; }

  private render() {
    if (!this.rows.size) {
      clearInterval(this.timer);
      this.timer = undefined;
      this.ui.setWidget(KEY, undefined);
      return;
    }
    const rows = [...this.rows.values()];
    this.ui.setWidget(KEY, (_tui, theme) => ({
      render: (width: number) => [
        truncateToWidth(theme.fg('muted', 'Tasks'), Math.max(0, width)),
        ...rows.slice(0, LIMIT).map(row => truncateToWidth([
          theme.fg('accent', row.label),
          ...(row.model ? [theme.fg('dim', row.model)] : []),
          theme.fg('muted', row.phase),
          theme.fg('dim', elapsed(row.started)),
          ...(row.lastEvent !== undefined && Date.now() - row.lastEvent >= 30_000
            ? [theme.fg('dim', `no activity reported for ${elapsed(row.lastEvent)}`)] : []),
        ].join(' · '), Math.max(0, width))),
        ...(rows.length > LIMIT ? [truncateToWidth(theme.fg('dim', `+${rows.length - LIMIT} more tasks`), Math.max(0, width))] : []),
        '',
      ],
      invalidate() {},
    }), { placement: 'belowEditor' });
    if (!this.timer) {
      this.timer = setInterval(() => this.render(), 5000);
      this.timer.unref?.();
    }
  }

  start(id: string, label: string, phase: string, model?: string, monitorSilence = false) {
    const started = Date.now();
    this.rows.set(id, { label: safe(label), phase: safe(phase), model: model ? safe(model) : undefined, started, lastEvent: monitorSilence ? started : undefined });
    this.render();
  }
  touch(id: string) {
    const row = this.rows.get(id);
    if (row?.lastEvent !== undefined) row.lastEvent = Date.now();
  }
  remove(id: string) {
    if (this.rows.delete(id)) this.render();
  }
}

export function activityFor(owner: object, ui: Ui): Activity {
  let manager = managers.get(owner);
  if (!manager) { manager = new Activity(ui); managers.set(owner, manager); }
  else manager.bind(ui);
  return manager;
}
