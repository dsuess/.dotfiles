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
const { createView } = await jiti.import(path.join(ext, 'viewer.ts'));
const strip = s => s.replace(/\x1b\[[0-9;]*m/g, '');
const spec = '## Outcome\nShow specs.\n\n## Checks\n1. It works. `true`\n\n## Constraints\nNone.';
const keys = { matches: (data, key) => ({ 'tui.select.confirm': '\r', 'tui.select.cancel': '\x1b', 'app.editor.external': '\x07', 'tui.select.down': 'j', 'tui.select.up': 'k', 'tui.select.pageUp': 'U', 'tui.select.pageDown': 'D' })[key] === data };
const theme = { fg: (_c, t) => t, bold: t => t };
const fakeTui = (columns = 100, rows = 40) => ({ terminal: { columns, rows }, renders: 0, stopped: 0, requestRender() { this.renders++; }, stop() { this.stopped++; }, start() {} });
const view = (text, opts = {}) => { let result; const tui = fakeTui(opts.columns); const v = createView(tui, theme, keys, r => { result = r; }, { title: 'Accept?', text, editable: true, editorCommand: opts.editor ?? 'false', validate: opts.validate, present: opts.present }); return { tui, v, result: () => result }; };

test('renders Markdown within the terminal width; Enter accepts and Esc rejects', () => {
  const { v, result } = view(spec);
  const lines = v.render(100).map(strip);
  assert.ok(lines.some(l => l.includes('Outcome')) && lines.some(l => l.includes('ctrl+g')));
  assert.ok(lines.every(l => l.length <= 100));
  v.handleInput('\r'); assert.deepEqual(result(), { action: 'accept', text: spec });
  const other = view(spec); other.v.render(100); other.v.handleInput('\x1b'); assert.equal(other.result().action, 'reject');
});

test('ctrl+g edits in the external editor and only the edited text can be accepted; e opens the inline editor', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pi-spec-editor-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const editor = path.join(dir, 'edit.sh');
  await writeFile(editor, '#!/bin/sh\nprintf "## Outcome\\nEdited by vim.\\n" > "$1"\n'); await chmod(editor, 0o755);
  const { tui, v, result } = view(spec, { editor });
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
  v.handleInput('\r'); assert.deepEqual(result(), { action: 'accept', text: '## Outcome\nEdited by vim.' });
  const inline = view(spec); inline.v.handleInput('e'); assert.equal(inline.result().action, 'edit');
});

test('validation errors block Enter and are shown; presentation never changes the accepted text', () => {
  const blocked = view(spec, { validate: () => ['reviewer model x is not available'] });
  assert.match(strip(blocked.v.render(100).at(-1)), /Cannot accept: reviewer model x/);
  blocked.v.handleInput('\r'); assert.equal(blocked.result(), undefined);
  const shown = view(spec, { present: t => `${t}\n\nSUMMARY LINE` });
  assert.ok(shown.v.render(100).map(strip).some(l => l.includes('SUMMARY LINE')));
  shown.v.handleInput('\r'); assert.equal(shown.result().text, spec);
});
