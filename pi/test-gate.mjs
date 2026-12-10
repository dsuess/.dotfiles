import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { piPackageRoot } from "./test-helpers.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));
const jitiRegister = path.join(piPackageRoot, "node_modules", "jiti", "lib", "jiti-register.mjs");
const jitiCli = path.join(piPackageRoot, "node_modules", "jiti", "lib", "jiti-cli.mjs");
const environment = { ...process.env, PI_PACKAGE_ROOT: piPackageRoot };

function run(label, command, args, cwd = root) {
  return new Promise((resolve, reject) => {
    console.log(`\n==> ${label}`);
    const child = spawn(command, args, { cwd, env: environment, stdio: "inherit" });
    child.once("error", (error) => reject(new Error(`${label} could not start: ${error.message}`)));
    child.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${label} failed${signal ? ` (${signal})` : ` (exit ${code})`}`));
    });
  });
}

const deterministic = [
  ["spec graph dependencies", "npm", ["ci", "--ignore-scripts"], path.join(root, "agent/extensions/pi-spec-driven-development")],
  ["spec workflow", "node", ["--test", "spec-driven-development/graph.test.mjs", "spec-driven-development/recovery.test.mjs", "spec-driven-development/candidate.test.mjs", "spec-driven-development/worktree-lock.test.mjs", "spec-driven-development/herdr.test.mjs", "spec-driven-development/viewer.test.mjs", "spec-driven-development/shared-activity.test.mjs", "agent/extensions/tasks/admission.test.mjs"]],
  ["Herdr Shift+Enter", "node", ["--test", "agent/extensions/herdr-shift-enter/input.test.mjs"]],
  ["session archives", "node", ["--test", "agent/extensions/session-archive/archive.test.mjs", "agent/extensions/session-archive/adversarial.test.mjs", "agent/extensions/session-archive/compact.test.mjs", "agent/extensions/session-archive/runtime.test.mjs"]],
  ["MCP configuration inventory", "node", ["--test", "agent/extensions/mcp-inventory/inventory.test.mjs"]],
  ["fzf-file-picker", "npm", ["--prefix", "agent/extensions/fzf-file-picker", "run", "check"]],
  ["git-tree-checkpoints", "npm", ["--prefix", "agent/extensions/git-tree-checkpoints", "run", "check"]],
  ["RTK stale prompt guard", "node", ["--test", "agent/extensions/pi-rtk-optimizer/stale-status.test.mjs"]],
  ["subagent", "node", ["--test", "agent/extensions/tasks/activity.test.mjs", "agent/extensions/subagent/test/extension.test.mjs", "agent/extensions/subagent/test/runtime.test.mjs", "agent/extensions/subagent/test/native-tools.test.mjs", "agent/extensions/subagent/test/tui-smoke.mjs", "agent/extensions/subagent/test/smoke-load.mjs"]],
  ["statusbar context", "node", ["--import", jitiRegister, "--test", "agent/extensions/statusbar-context.test.ts"]],
  ["usage", "node", ["--import", jitiRegister, "--test", "agent/extensions/usage/test/usage.test.ts"]],
  ["Herdr feedback composition", "node", [jitiCli, "agent/extensions/herdr-feedback-state/test.mjs"]],
  ["command palette", "node", ["--test", "agent/extensions/command-palette-models.test.mjs", "agent/extensions/command-palette/gesture.test.mjs", "agent/extensions/command-palette/input.test.mjs", "agent/extensions/command-palette/order.test.mjs", "agent/extensions/command-palette/runtime.test.mjs"]],
  ["ask-user-question dependencies", "npm", ["ci", "--ignore-scripts"], path.join(root, "agent/packages/ask-user-question")],
  ["ask-user-question", "npm", ["--prefix", "agent/packages/ask-user-question", "test"]],
  ["ask-user-question typecheck", "npm", ["--prefix", "agent/packages/ask-user-question", "run", "typecheck"]],
  ["SRT deterministic routing", "npm", ["--prefix", "sandbox", "test"]],
];

async function main() {
  const mode = process.argv[2] ?? "all";
  if (mode !== "deterministic" && mode !== "all") throw new Error(`Unknown test-gate mode: ${mode}`);
  await run("UI performance", "npm", ["run", "check:ui"]);
  for (const [label, command, args, cwd] of deterministic) await run(label, command, args, cwd);
  if (mode === "all") {
    await run("session archive native isolation", "node", ["--test", "agent/extensions/session-archive/native.test.mjs"]);
    await run("SRT native routing", "npm", ["--prefix", "sandbox", "run", "test:native"]);
  }
}

main().catch((error) => {
  console.error(`\nPi test gate stopped: ${error.message}`);
  process.exitCode = 1;
});
