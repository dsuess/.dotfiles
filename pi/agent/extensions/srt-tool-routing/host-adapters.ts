import fs from "node:fs";
import { realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { SRT_ROUTING_BUILTIN_NAMES } from "./tools.ts";

export interface ToolSourceInfo {
  path: string;
  source: string;
  scope: "user" | "project" | "temporary";
  origin: "package" | "top-level";
  baseDir?: string;
}

export interface ConfiguredToolInfo {
  name: string;
  parameters: unknown;
  sourceInfo: ToolSourceInfo;
}

export interface AdapterSpec {
  name: string;
  hostEffects: readonly string[];
}

const EXTENSION_DIR = path.dirname(fileURLToPath(import.meta.url));
export const SRT_ROUTING_EXTENSION_PATH = path.join(EXTENSION_DIR, "index.ts");

export const HOST_ADAPTER_NAMES = Object.freeze([
  "Agent",
  "SubagentWorkflow",
  "get_subagent_result",
  "steer_subagent",
  "ketch_search",
  "ketch_scrape",
  "ketch_code",
  "ketch_docs",
  "ketch_crawl",
  "ask_user_question",
  "review_spec",
  "mcp_list",
  "session_history",
  "get_goal",
  "create_goal",
  "propose_goal",
  "update_goal",
] as const);

export interface ProvenanceCache {
  canonicalPaths: Map<string, string | null>;
  cacheOnly?: boolean;
}

function createProvenanceCache(): ProvenanceCache {
  return { canonicalPaths: new Map() };
}

function canonical(candidate: string, cache?: ProvenanceCache): string | null {
  if (cache?.canonicalPaths.has(candidate)) return cache.canonicalPaths.get(candidate) ?? null;
  if (cache?.cacheOnly) return null;
  let resolved: string | null;
  try {
    resolved = fs.realpathSync(candidate);
  } catch {
    resolved = null;
  }
  cache?.canonicalPaths.set(candidate, resolved);
  return resolved;
}

function canonicalMatches(actual: string, expected: string, cache?: ProvenanceCache): boolean {
  const expectedPath = canonical(expected, cache);
  return expectedPath !== null && canonical(actual, cache) === expectedPath;
}

function agentDirectory(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.PI_CODING_AGENT_DIR ?? path.join(os.homedir(), ".pi", "agent"));
}

export function createHostAdapterManifest(): ReadonlyMap<string, AdapterSpec> {
  const specs: AdapterSpec[] = [];
  specs.push({
    name: "session_history",
    hostEffects: Object.freeze(["bounded read-only private archive retrieval authorized by current-branch compaction references; no arbitrary paths or parent-history inheritance"]),
  });
  specs.push({
    name: "mcp_list",
    hostEffects: Object.freeze([
      "bounded read-only user MCP configuration metadata",
      "bounded read-only project MCP configuration metadata only with current session trust",
      "extension-registered metadata inventory; no server execution or connections",
    ]),
  });

  specs.push(
    { name: "Agent", hostEffects: Object.freeze(["orchestrate an in-process child Pi session", "record child progress and output"]) },
    { name: "SubagentWorkflow", hostEffects: Object.freeze(["orchestrate a scripted sequence of child Pi sessions", "journal workflow progress and results"]) },
    { name: "get_subagent_result", hostEffects: Object.freeze(["read the conversation's subagent status and results"]) },
    { name: "steer_subagent", hostEffects: Object.freeze(["send a message to one of the conversation's running subagents"]) },
  );
  for (const name of ["ketch_search", "ketch_scrape", "ketch_code", "ketch_docs", "ketch_crawl"]) {
    specs.push({
      name,
      hostEffects: Object.freeze(["bounded public network research through the trusted Ketch executable"]),
    });
  }
  specs.push({
    name: "ask_user_question",
    hostEffects: Object.freeze(["structured user interaction", "optional persisted discussion child Pi process"]),
  });
  specs.push({
    name: "review_spec",
    hostEffects: Object.freeze(["interactive spec review and optional external editor"]),
  });

  specs.push(
    { name: "get_goal", hostEffects: Object.freeze(["read current session goal metadata"]) },
    { name: "create_goal", hostEffects: Object.freeze(["persist a text-only session goal from a corroborated request; enable continuation"]) },
    { name: "propose_goal", hostEffects: Object.freeze(["show confirmation editor and persist confirmed goal; materialize explicitly requested local or remote attachments on the host"]) },
    { name: "update_goal", hostEffects: Object.freeze(["persist completion, blocker, or pause state for the current session goal"]) },
  );

  return new Map(specs.map((spec) => [spec.name, Object.freeze(spec)]));
}

// Host extensions already run with host permissions. Admit known adapter names
// without duplicating Pi's package loading rules in a provenance manifest.
export function isHostAdapter(
  tool: ConfiguredToolInfo,
  manifest: ReadonlyMap<string, AdapterSpec> = createHostAdapterManifest(),
): boolean {
  return manifest.has(tool.name);
}

export function isSrtToolRoutingReplacement(
  tool: ConfiguredToolInfo,
  options: { extensionPath?: string; agentDir?: string; provenance?: ProvenanceCache } = {},
  cache?: ProvenanceCache,
): boolean {
  if (!SRT_ROUTING_BUILTIN_NAMES.includes(tool.name as (typeof SRT_ROUTING_BUILTIN_NAMES)[number])) {
    return false;
  }
  return isRoutingExtensionSource(tool.sourceInfo, options, cache);
}

/** Provenance only: routed MCP still requires separate live-session authority. */
export function isRoutingExtensionSource(
  sourceInfo: ToolSourceInfo,
  options: { extensionPath?: string; agentDir?: string; provenance?: ProvenanceCache } = {},
  cache?: ProvenanceCache,
): boolean {
  cache ??= options.provenance;
  const expectedPath = options.extensionPath ?? SRT_ROUTING_EXTENSION_PATH;
  const expectedAgentDir = path.resolve(options.agentDir ?? agentDirectory());
  return (
    sourceInfo.source === "auto" &&
    sourceInfo.scope === "user" &&
    sourceInfo.origin === "top-level" &&
    canonicalMatches(sourceInfo.path, expectedPath, cache) &&
    canonicalMatches(sourceInfo.baseDir ?? "", expectedAgentDir, cache)
  );
}

export interface InventoryVerification {
  allowedNames: Set<string>;
  untrusted: ConfiguredToolInfo[];
  replacementErrors: string[];
}

export function verifyToolInventory(
  tools: ConfiguredToolInfo[],
  options: {
    manifest?: ReadonlyMap<string, AdapterSpec>;
    isRoutedMcp?: (tool: ConfiguredToolInfo) => boolean;
    extensionPath?: string;
    agentDir?: string;
    provenance?: ProvenanceCache;
  } = {},
): InventoryVerification {
  const manifest = options.manifest ?? createHostAdapterManifest();
  const cache = options.provenance ?? createProvenanceCache();
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const allowedNames = new Set<string>();
  const replacementErrors: string[] = [];

  for (const name of SRT_ROUTING_BUILTIN_NAMES) {
    const tool = byName.get(name);
    if (!tool) {
      replacementErrors.push(`required SRT replacement for built-in slot '${name}' is missing`);
    } else if (!isSrtToolRoutingReplacement(tool, options, cache)) {
      replacementErrors.push(
        `built-in slot '${name}' is not registered from the trusted SRT tool-routing extension provenance`,
      );
    } else {
      allowedNames.add(name);
    }
  }
  for (const tool of tools) {
    if (isHostAdapter(tool, manifest) || options.isRoutedMcp?.(tool)) allowedNames.add(tool.name);
  }
  return {
    allowedNames,
    untrusted: tools.filter((tool) => !allowedNames.has(tool.name)),
    replacementErrors,
  };
}

export function adapterEffects(
  manifest: ReadonlyMap<string, AdapterSpec> = createHostAdapterManifest(),
): Readonly<Record<string, readonly string[]>> {
  return Object.freeze(
    Object.fromEntries([...manifest].map(([name, spec]) => [name, spec.hostEffects])),
  );
}

export const hostAdapterInternals = Object.freeze({
  canonical,
  canonicalMatches,
});

/** Resolve filesystem provenance outside synchronous declaration callbacks. */
export async function prepareToolProvenance(tools: ConfiguredToolInfo[], options: { extensionPath?: string; agentDir?: string } = {}): Promise<ProvenanceCache> {
  const paths = new Set([options.extensionPath ?? SRT_ROUTING_EXTENSION_PATH, path.resolve(options.agentDir ?? agentDirectory())]);
  for (const tool of tools) {
    if (!SRT_ROUTING_BUILTIN_NAMES.includes(tool.name as (typeof SRT_ROUTING_BUILTIN_NAMES)[number]) && !tool.name.startsWith("mcp__")) continue;
    paths.add(tool.sourceInfo.path); paths.add(tool.sourceInfo.baseDir ?? "");
  }
  const canonicalPaths = new Map<string, string | null>();
  await Promise.all([...paths].map(async candidate => { try { canonicalPaths.set(candidate, await realpath(candidate)); } catch { canonicalPaths.set(candidate, null); } }));
  return { canonicalPaths, cacheOnly: true };
}
