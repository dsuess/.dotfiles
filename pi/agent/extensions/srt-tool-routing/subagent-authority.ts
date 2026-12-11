import type { ExtensionAPI, ExtensionContext, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { registerSandboxTools, type GetSandboxClient } from './tools.ts';

type Authority = { cwd: string; getClient: GetSandboxClient; builtins: readonly string[] };

export function routedLaunch(): boolean {
  return process.env.PI_SRT_ROUTING === '1' || process.env.PI_SRT_ROUTING_SANDBOX === '1';
}
const key = Symbol.for('dotfiles.pi.srt.subagent-authority.v1');
const memory = globalThis as typeof globalThis & { [key]?: WeakMap<object, Authority> };
const authorities = memory[key] ??= new WeakMap<object, Authority>();

export function installSubagentAuthority(owner: object, authority: Authority): () => void {
  authorities.set(owner, authority);
  return () => { if (authorities.get(owner) === authority) authorities.delete(owner); };
}

/** Child tool definitions never consult the parent's conversation mode. */
export function routedSubagentTools(ctx: Pick<ExtensionContext, 'sessionManager'>, cwd: string, allowed: Iterable<string>): ToolDefinition[] {
  const owner = ctx.sessionManager;
  const authority = authorities.get(owner);
  if (!authority || authority.cwd !== cwd) throw new Error('Subagents require an active SRT route for the parent workspace');
  const getClient: GetSandboxClient = () => {
    if (authorities.get(owner) !== authority) throw new Error('Subagent SRT authority has retired');
    return authority.getClient();
  };
  getClient(); // Fail before constructing the child if the controller is unavailable.
  const names = new Set(allowed);
  const tools: ToolDefinition[] = [];
  registerSandboxTools({ registerTool(tool: ToolDefinition) {
    if (names.has(tool.name) && authority.builtins.includes(tool.name)) tools.push(tool);
  } } as ExtensionAPI, { cwd, getClient });
  return tools;
}
