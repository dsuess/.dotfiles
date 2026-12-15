import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createPiJiti, piPackageRoot } from '../../../test-helpers.mjs';

const jiti = await createPiJiti(import.meta.url, {'typebox/value': path.join(piPackageRoot,'node_modules/typebox/build/value/index.mjs')});
const pi = await jiti.import('@earendil-works/pi-coding-agent');
pi.initTheme('dark');
const ext = new URL('./', import.meta.url).pathname;
const { createView, diagramErrors } = await jiti.import(path.join(ext, 'viewer.ts'));
const { default: register } = await jiti.import(path.join(ext, 'index.ts'));
const strip = s => s.replace(/\x1b\[[0-9;]*m/g, '');
const spec = (diagram = 'flowchart LR\n  A[Draft] --> B{Valid?}\n  B -->|yes| C[Viewer]') => `## Goal\nShow specs.\n\n\`\`\`mermaid\n${diagram}\n\`\`\`\n\n## Scenarios\n1. Given x, When y, Then z.`;
const keys = { matches: (data, key) => ({ 'tui.select.confirm': '\r', 'tui.select.cancel': '\x1b', 'app.editor.external': '\x07', 'tui.select.down': 'j', 'tui.select.up': 'k', 'tui.select.pageUp': 'U', 'tui.select.pageDown': 'D' })[key] === data };
const theme = { fg: (_c, t) => t, bold: t => t };
const fakeTui = (columns = 100, rows = 40) => ({ terminal: { columns, rows }, renders: 0, stopped: 0, requestRender() { this.renders++; }, stop() { this.stopped++; }, start() {} });
const view = (text, opts = {}) => { let result; const tui = fakeTui(opts.columns); const v = createView(tui, theme, keys, r => { result = r; }, { title: 'Accept?', text, editable: true, editorCommand: opts.editor ?? 'false' }); return { tui, v, result: () => result }; };

test('a valid diagram renders as box art inside the terminal width and Enter/Esc accept/reject', () => {
  const { v, result } = view(spec());
  const lines = v.render(100).map(strip);
  assert.ok(lines.some(l => l.includes('┌')) && lines.some(l => l.includes('│ Draft ├')), lines.join('\n'));
  assert.ok(!lines.some(l => l.includes('```mermaid') || l.includes('-->')));
  assert.ok(lines.every(l => l.length <= 100));
  assert.ok(lines.some(l => l.includes('Scenarios')) && lines.some(l => l.includes('ctrl+g')));
  v.handleInput('\r'); assert.deepEqual(result(), { action: 'accept', text: spec() });
  const other = view(spec()); other.v.render(100); other.v.handleInput('\x1b'); assert.equal(other.result().action, 'reject');
});

test('ctrl+g edits in the external editor and only the edited text can be accepted; e opens the inline editor', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pi-spec-editor-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const editor = path.join(dir, 'edit.sh');
  await writeFile(editor, '#!/bin/sh\nprintf "## Goal\\nEdited by vim.\\n" > "$1"\n'); await chmod(editor, 0o755);
  const { tui, v, result } = view(spec(), { editor });
  v.render(100); v.handleInput('\x07');
  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 5000;
    const check = () => {
      if (v.render(100).map(strip).some(l => l.includes('Edited by vim.'))) return resolve();
      if (Date.now() >= deadline) return reject(new Error('external editor result was not applied'));
      setTimeout(check, 10);
    };
    check();
  });
  assert.equal(tui.stopped, 1);
  assert.ok(v.render(100).map(strip).some(l => l.includes('Edited by vim.')));
  v.handleInput('\r'); assert.deepEqual(result(), { action: 'accept', text: '## Goal\nEdited by vim.' });
  const inline = view(spec()); inline.v.handleInput('e'); assert.equal(inline.result().action, 'edit');
});

test('an invalid or too-wide diagram blocks acceptance and shows the error', () => {
  for (const [diagram, columns, message] of [['flowchart LR\n  A[Draft] --> B[Next', 100, /not valid/], ['pie\n  "a": 1', 100, /unsupported header/],
    ['flowchart LR\n  A[A very long label] --> B[Another long label] --> C[Third long label] --> D[Fourth]', 60, /columns wide/]]) {
    assert.match(diagramErrors(spec(diagram), columns - 2).join('\n'), message);
    const { v, result } = view(spec(diagram), { columns });
    assert.match(strip(v.render(columns).at(-1)), /Cannot accept/);
    v.handleInput('\r'); assert.equal(result(), undefined);
  }
  assert.deepEqual(diagramErrors(spec('stateDiagram-v2\n  [*] --> Draft\n  Draft --> Accepted : agree\n  state "Running run" as R\n  Accepted --> R'), 98), []);
  assert.match(diagramErrors(spec('stateDiagram-v2\n  A --> B\n  note right of A : x'), 98).join(), /notes are not rendered/);
});
