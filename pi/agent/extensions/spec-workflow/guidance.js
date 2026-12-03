import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash } from './scheduler.js';

const skills = { planner: 'spec-plan', worker: 'tdd', verifier: 'spec-verify' };

export async function loadRoleGuidance(role, skillsRoot) {
 const name = skills[role];
 if (!name) throw new Error(`Unknown workflow guidance role: ${role}`);
 // Resolve the Stow source, not a project-controlled skill override or CWD.
 // Both this extension and shared skills are deployed from the dotfiles tree.
 const root = skillsRoot ?? path.resolve(path.dirname(await realpath(fileURLToPath(import.meta.url))), '../../../../agents/skills');
 const file = await realpath(path.join(root, name, 'SKILL.md'));
 const content = await readFile(file, 'utf8');
 const frontmatter = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
 if (!frontmatter || !new RegExp(`^name: ${name}$`, 'm').test(frontmatter) || !/^description: .+/m.test(frontmatter)) {
  throw new Error(`Workflow guidance identity mismatch: ${name}`);
 }
 return { name, file, directory: path.dirname(file), revision: hash(content), content };
}
