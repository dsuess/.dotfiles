import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { assertPatched } from './patch.mjs';

// Check before evaluating the upstream package or registering any of its tools.
assertPatched();
const { default: upstream } = await import('./node_modules/@tintinweb/pi-subagents/src/index.ts');

export default function (pi: ExtensionAPI) {
  // Routed subprocess children (e.g. questionnaire discussion) have no
  // orchestration capability and must not start agents through slash commands.
  if (process.env.PI_SRT_ROUTING_HOST_TOOLS !== undefined) return;
  upstream(pi);
}
