import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getMarkdownTheme, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Markdown, truncateToWidth, type TUI } from '@earendil-works/pi-tui';

export function renderDocument(markdown: string, width: number): string[] {
  return markdown.trim() ? new Markdown(markdown, 0, 0, getMarkdownTheme()).render(width) : [];
}

export async function editExternally(tui: Pick<TUI, 'stop' | 'start' | 'requestRender'>, command: string, text: string): Promise<string | undefined> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pi-spec-'));
  const file = path.join(dir, 'spec.md');
  tui.stop();
  try {
    await writeFile(file, text);
    const [cmd, ...args] = command.split(' ');
    const code = await new Promise(resolve => {
      const child = spawn(cmd, [...args, file], { stdio: 'inherit' });
      child.on('error', () => resolve(null));
      child.on('close', resolve);
    });
    return code === 0 ? (await readFile(file, 'utf8')).replace(/\n$/, '') : undefined;
  } finally {
    tui.start(); tui.requestRender(true);
    await rm(dir, { recursive: true, force: true });
  }
}

type Result = { action: 'accept' | 'reject' | 'edit'; text: string };
/**
 * `validate` returns blocking errors for the current text; Enter is refused while any exist.
 * `present` maps the text to what is shown; editing and the result always use the raw text.
 */
type View = { title: string; text: string; editable: boolean; editorCommand: string; validate?: (text: string) => string[]; present?: (text: string) => string };

export function createView(tui: TUI, theme: any, keybindings: any, done: (r: Result) => void, view: View) {
  let text = view.text, top = 0, busy = false, notice = '';
  let cache: { width: number; text: string; body: string[]; errors: string[] } | undefined;
  const layout = (width: number) => {
    const inner = Math.max(10, width - 2);
    if (cache?.width !== width || cache.text !== text) cache = { width, text, body: renderDocument(view.present?.(text) ?? text, inner).map(l => ` ${l}`), errors: view.validate?.(text) ?? [] };
    return cache;
  };
  const viewport = () => Math.max(3, tui.terminal.rows - 4);
  const scroll = (by: number) => { top = Math.max(0, Math.min(top + by, (cache?.body.length ?? 0) - viewport())); };
  return {
    render(width: number): string[] {
      const { body, errors } = layout(width);
      const height = viewport();
      scroll(0);
      const hints = view.editable ? 'enter accept · ctrl+g $EDITOR · e edit · esc reject · ↑↓ pgup/pgdn scroll' : 'enter/esc close · ↑↓ pgup/pgdn scroll';
      const footer = errors.length ? theme.fg('error', `Cannot accept: ${errors[0]}${errors.length > 1 ? ` (+${errors.length - 1} more)` : ''}`) : theme.fg('dim', notice || hints);
      const page = body.slice(top, top + height);
      const position = body.length > height ? theme.fg('dim', ` ${top + 1}-${top + page.length}/${body.length}`) : '';
      return [theme.fg('accent', theme.bold(` ${view.title}`)) + position, theme.fg('border', '─'.repeat(width)),
        ...page, ...Array(height - page.length).fill(''), theme.fg('border', '─'.repeat(width)), ` ${footer}`].map(l => truncateToWidth(l, width));
    },
    handleInput(data: string) {
      if (busy) return;
      notice = '';
      const has = (key: string) => keybindings.matches(data, key);
      if (has('tui.select.confirm')) {
        if (!view.editable) return done({ action: 'reject', text });
        if (!layout(tui.terminal.columns).errors.length) return done({ action: 'accept', text });
      } else if (has('tui.select.cancel') || data === 'q') return done({ action: 'reject', text });
      else if (view.editable && data === 'e') return done({ action: 'edit', text });
      else if (view.editable && has('app.editor.external')) {
        busy = true;
        void editExternally(tui, view.editorCommand, text).then(edited => {
          if (edited === undefined) notice = 'Editor exited with an error; spec unchanged';
          else text = edited;
        }, e => { notice = `Editor failed: ${e.message}`; }).finally(() => { busy = false; tui.requestRender(); });
        return;
      }
      else if (has('tui.select.up')) scroll(-1);
      else if (has('tui.select.down')) scroll(1);
      else if (has('tui.select.pageUp')) scroll(-viewport());
      else if (has('tui.select.pageDown')) scroll(viewport());
      else return;
      tui.requestRender();
    },
    handleMouse(event: { type: string; wheelDelta?: number }) {
      if (event.type !== 'wheel' || !event.wheelDelta) return undefined;
      scroll(event.wheelDelta); return { handled: true };
    },
    invalidate() { cache = undefined; },
  };
}

// Fullscreen review. Returns the accepted (possibly edited) text, or undefined.
export async function review(ctx: ExtensionContext, view: Omit<View, 'editable'>, editable = true): Promise<string | undefined> {
  let text = view.text;
  while (true) {
    const r = await ctx.ui.custom<Result>((tui, theme, keybindings, done) => createView(tui, theme, keybindings, done, { ...view, text, editable }),
      { overlay: true, overlayOptions: { anchor: 'center', width: '100%', maxHeight: '100%' }, blocked: { kind: 'question', message: view.title } });
    if (r?.action !== 'edit') return r?.action === 'accept' ? r.text : undefined;
    text = (await ctx.ui.editor(view.title, r.text)) ?? r.text;
  }
}
