import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getMarkdownTheme, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Markdown, truncateToWidth, visibleWidth, type TUI } from '@earendil-works/pi-tui';
import { parseMermaid, renderMermaidASCII } from 'beautiful-mermaid';

const MERMAID = /^```mermaid[ \t]*\n([\s\S]*?)\n```[ \t]*$/gm;
const DIRECTION = /^direction\s+(TB|TD|BT|RL|LR)$/i;
const FLOW_LINE = /^(subgraph\b.+|end|classDef\s+\w+\s+.+|class\s+[\w,-]+\s+\w+|style\s+[\w,-]+\s+.+|linkStyle\s+.+|[\w-]+(\s*[[({>].*[\])}])?(:::\w+)?)$/;
const STATE_LINE = /^(state\s+("[^"]+"\s+as\s+)?[\w-]+(\s*\{)?|\}|[\w-]+\s*:\s*.+|classDef\s+\w+\s+.+|class\s+[\w,-]+\s+\w+)$/;
const renderOptions = { colorMode: 'none', paddingX: 2, paddingY: 1 } as const;

function balanced(line: string) {
  const count = (c: string) => line.split(c).length - 1;
  return count('[') === count(']') && count('(') === count(')') && count('{') === count('}') && count('"') % 2 === 0 && count('|') % 2 === 0;
}

// The renderer silently drops lines it does not understand, so a diagram that
// renders is not necessarily the diagram that was written. Check every line.
function lineErrors(source: string): string[] {
  const lines = source.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('%%'));
  if (!lines.length) return ['is empty'];
  const header = lines[0];
  const state = /^stateDiagram(-v2)?$/i.test(header);
  if (!state && !/^(graph|flowchart)\s+(TB|TD|BT|RL|LR)$/i.test(header)) return [`uses unsupported header "${header}"; use "flowchart TD", "flowchart LR" or "stateDiagram-v2"`];
  const errors: string[] = [];
  for (const line of lines.slice(1)) {
    let ok = balanced(line) && !/(--|==|-\.)[->]?\s*$/.test(line);
    if (ok && line.includes('--')) ok = parseMermaid(`${header}\n${line}`).edges.length > 0;
    else if (ok) ok = DIRECTION.test(line) || (state ? STATE_LINE : FLOW_LINE).test(line);
    if (/^note\b/i.test(line)) errors.push(`line "${line}": notes are not rendered; put the text in a node or edge label`);
    else if (!ok) errors.push(`line "${line}" is not valid Mermaid for the terminal renderer`);
  }
  return errors;
}

export function diagramErrors(markdown: string, width: number): string[] {
  const errors: string[] = [];
  let n = 0;
  for (const [, source] of markdown.matchAll(MERMAID)) {
    n++;
    const problems = lineErrors(source);
    if (!problems.length) {
      try {
        const wide = Math.max(...renderMermaidASCII(source, renderOptions).split('\n').map(l => visibleWidth(l)));
        if (wide > width) problems.push(`is ${wide} columns wide but only ${width} fit; use "flowchart TD", shorter labels, or split it`);
      } catch (e) { problems.push(`cannot be rendered: ${(e as Error).message}`); }
    }
    errors.push(...problems.map(p => `Diagram ${n} ${p}`));
  }
  return errors;
}

// Markdown with Mermaid blocks replaced by their terminal rendering.
export function renderDocument(markdown: string, width: number, theme: { fg(color: string, text: string): string }): string[] {
  const lines: string[] = [];
  let last = 0;
  const prose = (text: string) => { if (text.trim()) lines.push(...new Markdown(text, 0, 0, getMarkdownTheme()).render(width)); };
  for (const match of markdown.matchAll(MERMAID)) {
    prose(markdown.slice(last, match.index));
    last = match.index! + match[0].length;
    let art: string[];
    try { art = lineErrors(match[1]).length ? [] : renderMermaidASCII(match[1], renderOptions).split('\n'); } catch { art = []; }
    if (art.length) lines.push('', ...art.map(l => theme.fg('accent', truncateToWidth(l, width))), '');
    else lines.push(...match[1].split('\n').map(l => theme.fg('warning', truncateToWidth(l, width))));
  }
  prose(markdown.slice(last));
  return lines;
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
type View = { title: string; context?: string; text: string; editable: boolean; editorCommand: string };

export function createView(tui: TUI, theme: any, keybindings: any, done: (r: Result) => void, view: View) {
  let text = view.text, top = 0, busy = false, notice = '';
  let cache: { width: number; text: string; body: string[]; errors: string[] } | undefined;
  const doc = () => (view.context ? `${view.context}\n\n` : '') + text;
  const layout = (width: number) => {
    const inner = Math.max(10, width - 2);
    if (cache?.width !== width || cache.text !== text) cache = { width, text, body: renderDocument(doc(), inner, theme).map(l => ` ${l}`), errors: diagramErrors(doc(), inner) };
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
