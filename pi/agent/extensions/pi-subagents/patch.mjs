import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = new URL('./node_modules/@tintinweb/pi-subagents/', import.meta.url);
const files = {
  'src/agent-runner.ts': ['ac33f63ae7f7978365ff17d96de2b9b9d328c9625a58c2b60529cd50ad37505f', 'b421242cd4715ee95340d895533c232f792f283a115317ee754cb03944182192'],
  'src/custom-agents.ts': ['46894569f3e2884ea97bbe305c80b37d2ace9acd7ef17bc6a680bfebf9d75cd9', '983d0084e10ad0f11791e080921a1801ed300ddff9c93cc4866abc56e142e10b'],
  'src/agent-manager.ts': ['8be90e7995b7f6ee873c9b57313c6847085148df59d070f6f9e4b0a096b69d6a', '7d92dd8e81964df23ff8ddf89f822e9f5a6dcbafba546c50ff9af0c72de7e694'],
  'src/workflow/host.ts': ['b944f052d561e515bf6897b6e84d567f10e66beb931f519cdfb2a6272e243649', 'acb70fe7c70b091e88a322d6ab9069a29bf969c1a0b8ea6851cfa3943edbd2f8'],
};

function matches(column) {
  return Object.entries(files).every(([file, digests]) =>
    createHash('sha256').update(readFileSync(new URL(file, root))).digest('hex') === digests[column]);
}

export function assertPatched() {
  if (!matches(1)) throw new Error('pi-subagents routing patch is missing or has drifted; refusing to load');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!matches(1)) {
    if (!matches(0)) throw new Error('pi-subagents preimage does not match the pinned release');
    execFileSync('git', ['apply', '--check', fileURLToPath(new URL('./patches/0.26.3.patch', import.meta.url))], { cwd: root, stdio: 'inherit' });
    execFileSync('git', ['apply', fileURLToPath(new URL('./patches/0.26.3.patch', import.meta.url))], { cwd: root, stdio: 'inherit' });
  }
  assertPatched();
}
