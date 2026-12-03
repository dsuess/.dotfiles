import { readFile, lstat } from 'node:fs/promises';
import path from 'node:path';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { analyzeBashMutation } from './bash-policy.js';

// Ownership is defense against accidents, not a replacement for the SRT sandbox.
// Arbitrary shell programs cannot be proven read-only by command inspection.
export default function childPolicy(pi: ExtensionAPI) {
 const source = process.env.PI_WORKFLOW_CHILD_POLICY;
 if (!source) return;
 let policy: { role: string; files: string[]; cwd: string } | undefined;
 pi.on('session_start', async () => {
  const stat = await lstat(source);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Unsafe workflow child policy');
  policy = JSON.parse(await readFile(source, 'utf8'));
 });
 pi.on('tool_result', event => ({ content: [{ type: 'text' as const, text: `Captured evidence ID: ${event.toolCallId}` }, ...event.content] }));
 pi.on('tool_call', async event => {
  if (!policy) return { block: true, reason: 'Workflow child policy is not ready' };
  if (['subagent', 'ask_user_question', 'show_spec', 'run_workflow'].includes(event.toolName)) return { block: true, reason: 'Report blockers to the coordinator' };
  if (['edit', 'write'].includes(event.toolName)) {
   if (policy.role !== 'worker') return { block: true, reason: 'This role may inspect and verify, not edit' };
   const file = path.resolve(policy.cwd, String((event.input as any).path).replace(/^@/, ''));
   const owned = policy.files.map(name => path.resolve(policy!.cwd, name));
   if (!owned.includes(file)) return { block: true, reason: 'File is outside assigned ownership' };
   let cursor = path.dirname(file);
   while (cursor !== policy.cwd && cursor !== path.dirname(cursor)) {
    if ((await lstat(cursor).catch(() => null))?.isSymbolicLink()) return { block: true, reason: 'Ownership cannot cross symlinks' };
    cursor = path.dirname(cursor);
   }
   if ((await lstat(file).catch(() => null))?.isSymbolicLink()) return { block: true, reason: 'Ownership cannot target symlinks' };
  }
  if (event.toolName === 'bash') {
   const command = String((event.input as any).command ?? '');
   if (/\bgit\b[\s\S]*\b(add|commit|reset|checkout|switch|restore|stash|merge|rebase|cherry-pick|push|clean|update-ref)\b/.test(command)) return { block: true, reason: 'Only the coordinator may mutate Git state' };
   // A single explicit owned deletion is the only shell source-mutation exception.
   // Exact comparison avoids shell parsing, interpolation, wrappers and chaining.
   if (policy.role === 'worker') {
    for (const file of policy.files) {
     const absolute = path.resolve(policy.cwd, file);
     const quoted = `'${absolute.replaceAll("'", "'\\''")}'`;
     if (command === `rm -- ${quoted}`) {
      let parent = path.dirname(absolute);
      while (parent !== policy.cwd && parent !== path.dirname(parent)) {
       if ((await lstat(parent).catch(() => null))?.isSymbolicLink()) return { block: true, reason: 'Deletion cannot cross symlinks' };
       parent = path.dirname(parent);
      }
      return;
     }
    }
   }
   const mutation = analyzeBashMutation(command);
   if (mutation.blocked) return { block: true, reason: 'Use owned edit/write tools for source mutations; report required shell mutations to coordinator' };
  }
 });
}
