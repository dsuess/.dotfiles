# Pi SRT tool routing

Pi, its UI, provider authentication, and known non-core adapters run on the host. Normal launches start with sandboxing on. The seven core file and shell tools and user Bash use one SRT process per operation.

`/sandbox off` selects host execution for core tools and user Bash in the current conversation. Routed MCP tools remain under SRT. `pi --yolo` remains the explicit host-native launch path. Normal launches never silently fall back to host execution.

## Asynchronous startup preparation

Session startup schedules sandbox readiness, MCP preparation, and Git repository
discovery after yielding to the interactive UI. Startup handlers do not await
these services. The foreground launcher still performs no controller preflight;
expensive bootstrap work stays in the asynchronous trusted helper process.
Native core tools remain disabled until validated readiness. Typed, RPC, headless,
and programmatic submissions and user Bash join the same single-flight readiness.
Children attach using inherited capabilities, never cold-root PID authority.
Immediate quit cancels scheduled work; replacement retires late results.
Print-mode leading `!` still executes routed Bash without a model. Informational,
`--yolo`, and leading MCP CLI behavior is unchanged. Read-only status does not
start additional work, but startup preparation may already be running.

MCP preparation reads metadata and project approval state only. No MCP process,
HTTP connection, handshake, or tool enumeration starts until the agent calls
`mcp_connect({"server":"<exact configured name>"})` or the user runs
`/mcp connect <server>`. Ordinary prompts and status queries do not connect servers.
The loader selects only that eligible server, waits for protocol/tool discovery,
and declares its non-hidden tools for the next model request without `/reload`.
Repeated loads reuse the session connection. Loads are serialized; cancellation
retires an in-progress attempt, and connection setup is bounded to at most 60s
(or a smaller configured timeout). An established HTTP event stream has no idle
expiry; setup and individual requests retain their deadlines. If a connected
transport drops, the next call to a previously loaded tool rechecks current
authority and reconnects on demand. Concurrent calls share that recovery. The
fresh offering must still match the original tool identity and schema. A call
already sent when the connection drops is never replayed; if a proxy does not
report a disconnect, its first failing call is not retried. No prompt or
background task reconnects a server. Revocation, configuration or policy changes,
controller loss, reload and shutdown retire the old authority instead.

Interactive project approval may appear after the UI is usable; cancellation
grants nothing and does not hold core execution or independent user loading.
Approval alone never connects servers. Non-interactive clients use saved approvals
only. `mcp_list` stays metadata-only, including for servers without dedicated skills.
Fibery and Slack skills under `agents/skills` load their matching server on demand.
Loading a skill grants no permission and does not enable a disabled entry.

Only repository discovery is prewarmed. Each prompt captures current code before
provider execution, including edits made after discovery. Tree navigation retains
its safety capture and restore ordering. Outside Git or on capture failure,
existing warnings apply and preparation settles rather than spinning forever.

Sandbox color represents sandbox mode/health only. A separate cached footer row
shows sandbox startup, MCP connection/approval/unavailability, Git discovery, and
submission waiting/checkpoint/model-handoff phases. The red off-mode warning stays
visible independently. MCP completion uses transport protocol evidence, including
empty tool sets, not manager startup or UI text. Rendering does no service polling. Filesystem-backed MCP authority and saved-grant
validation run in session workers, not on the TUI thread. Declaration hooks use
cached snapshots; execution awaits fresh asynchronous validation. Scheduling a
callback alone does not make synchronous work non-blocking.

Background preparation overlaps typing; it cannot eliminate checkpoint or provider
latency. See `../ui-performance/README.md` for deterministic phase measurements and
outstanding host-terminal verification. Extension startup is not first-render
proof, and sandbox green is not whole-session readiness.

## Security contract

Sandbox filesystem, environment, and Docker restrictions apply while sandboxing is on. Core routing provenance and runtime integrity checks remain mandatory in both modes. The trusted controller remains sandbox-only, even when one client selects host execution.

- Every routed built-in slot must come from the canonical user-scoped SRT routing extension. Known host adapters use name-based admission without manual package provenance checks. Missing host adapters do not block startup. Host extensions already run with host permissions. Routed MCP tools require eligible user configuration or saved project approval and a policy-bound transport; after a disconnect their declarations retain only revalidated, on-demand recovery authority. Unknown tools and source-spoofed core tools remain denied.
- Tool parameter schemas and host-adapter package versions can change without an admission-list update. The `sbx` release number and commit can also change. Runtime behavior establishes compatibility. The canary verifies routing ownership, daemon health, authentication, diagnostics, SSH-agent settings, policy, MCP, templates, sidecar fields, and the Docker Engine dial. Incompatible Docker behavior blocks sidecar use. Core SRT file and shell routing remains active.
- Artifact and integrity pins remain. The Docker shell template digest identifies the reviewed sidecar image. Capability protocol versions and controller source digests protect host/guest coherence. The SRT lockfile and verified patch preimages and postimages protect dependency and patch integrity.
- The controller uses a private, versioned capability descriptor and mode-0600 manifest. The manifest stores only a token digest.
- Tool processes receive a generated HOME, temp directory, cache, and empty immutable `DOCKER_CONFIG`. npm-backed tools use the launcher-provided `NPM_CONFIG_CACHE`, which defaults to `/Users/dsuess/.npm`; callers can override it per Pi launch or Bash request. They do not receive controller descriptors, routing tokens, SSH/GPG agents, host Docker contexts, control sockets, or SBX controls. The optional Git SSH identity, explicitly granted SSH paths, and Buzz bot key below are credential exceptions.
- Routed `PATH` starts with the generated Docker client directory, then the read-only `mktemp` compatibility directory, then the controller startup `PATH`. PATH is not a security boundary: SRT filesystem permissions decide whether a discovered program can read, execute, or mutate its target. A command may set its own PATH, but cannot bypass those permissions.
- Routed adapters invoke optional host-installed tools by validated bare executable name through that inherited PATH (for example, `rg` and `fd`). They must use direct argument vectors and must not hard-code an installation prefix, inspect the filesystem, resolve through a shell, or reconstruct PATH. Fixed controller or platform dependencies may retain reviewed absolute paths when their identity is part of the controller protocol. In both cases, SRT filesystem policy remains the authority boundary.
- The generated Docker client directory exposes the reviewed Docker CLI and only Buildx and Compose. Other Docker Desktop plugins are not available. Buildx configuration, state, and logs use a separate writable generated `BUILDX_CONFIG` directory.
- Ordinary tool environment values, including secrets, are forwarded directly. Do not mask credentials: failures and retained diagnostics must redact values instead.
- The optional `git.sshIdentityFile` (`git` itself is optional too; an empty `git` object configures no identity) permits sandboxed tools to read one Git authentication key directly inside `~/.ssh/agent/`. It must be a regular file with no group or other permissions and its name must not start with `s.`. The controller checks lexical and canonical locations. Hard-link handling is path-based. This account key can push or delete branches wherever the account permits. Git uses a controller-owned SSH command with strict host-key checking, no SSH configuration, and no agent. Other SSH keys remain inaccessible unless explicitly granted read-only; SSH agent sockets are not forwarded.
- IP egress is unrestricted. Unix-socket access is limited to the exact private Docker broker socket and reviewed system exceptions. SRT's `enableWeakerNetworkIsolation` also allows all sandboxed commands to look up the macOS `com.apple.trustd.agent` Mach service for system TLS certificate verification. This broadens IPC authority and presents a potential data exfiltration path through trustd. It does not disable certificate verification.
- Workspace writes are allow-only. A workspace below the real home directory remains writable; controller and broker state are never granted. Installed tool roots, including `/opt/homebrew`, `/usr/local`, `~/.local/bin`, `~/.local/share/uv/tools`, and `~/.local/share/uv/python`, are read-only. The uv credentials directory remains denied.
- `config.json` stores versioned saved grants for explicitly shared tool-plane files or directories. Its initial grant is read-only `~/.agents`. `readWrite` is empty. Each client has its own effective policy snapshot. Saved grants do not replace derived workspace or tool access. Grants never create Docker sidecar mounts, PATH entries, generated-HOME files, or environment forwarding.

## Buzz bot

The controller optionally permits reads of the fixed skill directory at `~/src/slack-bridge/buzz/skills/buzz-bot`, the Buzz CLI at `/Applications/Buzz.app/Contents/MacOS/buzz`, and only `~/.config/buzz-bot/keys/daniel-suess-local.hex`. The key and its directory must be owned by the current user, private from group and other users, and resolve without symlinks. Missing or unsafe paths are not granted. If a granted key becomes unsafe before policy construction, policy construction fails. Other keys are not explicitly granted. Existing workspace and saved grants still apply independently; do not grant the key directory or use it as a workspace.

Any sandboxed command can read or disclose this key and act as `daniel-suess-local`, including sending messages. Network egress is unrestricted. This is not a bot-only capability. It grants no writes to the key directory and does not support key creation or Pi wake/listener integration. The skill directory and CLI are executable code: changes to them run with the bot's authority.

The Stow-managed `~/bin/buzz-bot` launcher uses Python 3.14 at `/opt/homebrew/bin/python3.14`, the fixed skill path, and the host key directory even when HOME is generated. Ensure `~/bin` precedes `~/.local/bin` on PATH, because an older launcher there can depend on HOME. The installed Buzz CLI must also be on PATH. This configuration is specific to these installation paths.

Deploy from an ordinary host terminal with `./install.sh config`, then start a new Pi session so a controller loads the changes and discovers the `buzz-bot-pi` companion skill. In sandboxed Bash, `command -v buzz-bot` should resolve to the host's `~/bin/buzz-bot`, not `~/.local/bin/buzz-bot`. HOME is generated, so listing `$HOME` does not verify the host installation or key. Run `buzz-bot whoami daniel-suess-local` to check local launcher and key access without printing the private key. Then try a read-only operation such as `buzz-bot as daniel-suess-local channels list` (check `buzz channels --help` for the installed CLI). A relay, TLS, or membership failure after `whoami` succeeds is separate from a missing key. Independently verify that another key cannot be read and the key directory cannot be written; other workspace or saved grants may affect those checks.

## Agent MCP configuration inventory

The agent uses `mcp_list` to inspect MCP configuration. This no-argument tool runs through a canonical, read-only host adapter.
It does not copy trust records or grant filesystem access to routed Bash. It does not start servers, connect to URLs, or evaluate configuration commands.

Each call reads the user `mcp.json` from Pi's public agent directory. It reads project `.pi/mcp.json` only when the current session trusts the project.
Session-only trust applies. Missing or unavailable trust skips project configuration without reading it. Each child uses its own session trust.
The inventory also includes extension-registered servers. File entries override registrations; project entries override same-name user entries. Disabled entries remain visible.

The result contains:

- `inventoryOnly: true` and an explicit statement that metadata does not establish upstream validity, connectivity, or callable capabilities.
- `projectConfiguration`: `included` or `skipped-untrusted`. `included` means trust permitted the read, not that the file exists.
- `servers`: sorted entries with `name`, `source.scope` (`user`, `project`, or `extension`), `source.path`, `enabled`, and `transport` (`stdio` or `http`).
- `diagnostics`: categorical `scope` and `code` fields, without raw errors or configuration excerpts.

The reader accepts only the metadata needed for these fields. Unsupported metadata and ambiguous transports produce diagnostics, not upstream validation results.
The limits are 128 KiB per file, 32 entries per source and total, 128 characters per name, and 512 characters per source path.
Serialized output stays within 32 KiB. A limit diagnostic means the inventory can be incomplete.
Missing files are normal. Diagnostics identify malformed JSON, oversized or unreadable files, unsupported shapes or metadata, ambiguous names, unavailable registrations, and exceeded limits.
Commands, arguments, URLs, descriptions, headers, environment values, working directories, and OAuth configuration never appear in the result.

Interactive `/mcp` inspects connections in the current Pi session. Nested `pi mcp list` starts separate connection attempts with the sandbox's generated HOME.
Neither connection workflow is equivalent to `mcp_list`. The inventory does not test Serena or make Serena tools callable.
Routed MCP approval is separate from this inventory, project trust, and filesystem grants.

## Routed MCP authority and project approval

Normal sessions replace built-in MCP integration with the exported `createMcpExtension` with controller-owned stdio transports and approval-aware local HTTP transports.
The deployed `-builtin:mcp` exclusion leaves `/mcp` with one owner: the routing extension.
No host stdio fallback is available through this replacement. Local HTTP has separate host endpoint authority. Shell-level MCP commands retain upstream behavior.
Session launches with `--yolo` explicitly select upstream MCP despite the global exclusion, unless the caller disables extensions.

Enabled, valid definitions in the user `mcp.json` are automatically eligible, without a project-trust or approval dialog, including print, JSON, RPC, and untrusted-project sessions. The path comes from Pi's public `getAgentDir()` (normally `~/.pi/agent`), honoring agent-directory overrides. This user-configured authority is not host stdio permission. Extension registrations remain excluded.

Current-session project trust permits the host to read the current folder's `.pi/mcp.json`; untrusted project files are not opened.
A trusted project launch entry replaces a same-name user definition. An entry containing only `enabled`, `exposure`, or `toolExposure` overlays the user definition. Enabled replacements and overlays are project-controlled and require workspace approval. Disabled overrides suppress user servers; invalid or unapproved overrides never fall back to user authority. Names that normalize identically within a file are rejected.
Neither scope adds filesystem grants or changes sandbox mode.

During asynchronous interactive startup or an explicit approval action, a built-in dialog offers approval for eligible project-controlled servers without matching saved approval.
The dialog shows the canonical folder, server names, executables, argument counts, working directories, and environment variable names. For HTTP, it shows the endpoint and host authority boundary.
It omits argument and environment values because these values can contain secrets.
Rejection or cancellation saves nothing and starts no unapproved server. Matching approved servers can still be loaded on demand.
Empty or untrusted projects need no approval dialog. Each session offers the dialog once unless the user explicitly retries.
Print, JSON, and RPC sessions can use matching saved approvals but cannot create approvals.

Approval state lives at `~/.pi/routed-mcp/approvals.json`, outside this repository and its Stow packages.
The store uses private directories, mode-0600 files, serialized atomic updates, and strict schema checks.
Malformed approval state and unsafe approval-store symlink targets block project admission, not independent user authority or core tools. Configuration problems are reported without disabling core tools; unreadable or malformed trusted project files fail closed rather than guessing whether a user entry was overridden.
SRT denies reads and writes to the store, even from a broad workspace and server descendants.
The store contains canonical folder paths, revision tokens, and launch or endpoint fingerprints. It contains no credentials or full server configuration.

A stdio fingerprint binds the server name, configuration source, executable, arguments, canonical working directory, and literal environment.
An HTTP fingerprint binds the server name, configuration source, canonical endpoint, and HTTP transport.
Formatting and object-key order do not change approval. Canonical folder aliases match, but child and sibling folders receive no inherited approval.
New or newly enabled servers without matching approval require confirmation. Changed launch definitions or HTTP endpoints require approval again.
Ordinary source edits do not require approval again. Approved launchers and dependencies can change without another dialog, but still run inside SRT.
The host reads the configuration again after the dialog and before it saves approval.

User and project stdio and literal loopback HTTP use the same restricted subset. Remote HTTP, OAuth, command substitution, environment expansion, and unsupported fields fail closed.
The configuration reader accepts `command`, `args`, `cwd`, literal `env`, `type: "stdio"`, `enabled`, `exposure`, `toolExposure`, `description`, and `timeout`.
Each configuration read is bounded to 64 KiB and rejects special files. Project configuration files and parents must not be symlinked. User Stow-managed aliases are supported with canonical source identity and live revalidation. Relative stdio working directories resolve against the session workspace, not the user configuration directory.
Disabled servers do not connect. Non-hidden tools use direct exposure, including configured codemode and deferred tools.
Hidden tools stay hidden. The loader adds no codemode, tool-search, or resource plumbing.

| Command | Effect |
| --- | --- |
| `/mcp` | Show scoped authority information and the upstream manager for selected servers; dormant servers are not connected. |
| `/mcp approval` or `/mcp status` | Show the canonical folder and each server's source scope and user-configured eligibility or project approval status. |
| `/mcp approve` | Retry the interactive approval dialog and refresh metadata without connecting servers. |
| `/mcp revoke` | Remove this folder's saved project approval and retire project transports only; unchanged user connections remain usable. |
| `/mcp connect <server>` | Load one currently eligible user or approved project server, reusing a live connection. |
| `/mcp reconnect <server>` | Explicitly retire and reconnect only the named eligible server using fresh configuration. Calls are never replayed. |

Approval and revocation commands require an interactive terminal session.
The manager's configuration controls are read-only here. Disable or remove user servers in the user configuration; use `/reload` or `/mcp reconnect <server>` to refresh. Project approval and revocation never write user entries into the approval store. After project edits, use `/mcp approve` or `/reload`.
Other clients detect revocation before further calls, queued messages, or reconnects.
Revocation cannot undo an operation that already ran.

Each private channel binds its process to a client connection and effective policy generation.
Lease siblings cannot write to or close that process. One server's refresh does not reset another server or the core tools.
The controller allows two live stdio processes total. Capacity errors never select a host transport.
Other limits include 64 KiB channel chunks, 1 MiB input/output buffers, 1 MiB MCP messages, and 64 KiB retained stderr.
Startup and cleanup have deadlines. Idle servers do not occupy core operation slots.

Routed stdio servers use generated HOME and cache paths with the existing filesystem policy.
Their npm-backed subprocesses use generated `cache/npm`, not host `~/.npm`.
Core Bash retains its existing npm-cache behavior. Server descendants inherit SRT restrictions. IP egress remains unrestricted.

Policy activation retires old-policy processes before the new policy becomes effective.
Ordinary prompts do not reconnect retired channels. Load the server again with
`mcp_connect` or `/mcp connect <server>` when needed; current policy and authority
are revalidated. Unrelated live servers remain connected.
`/reload`, `/new`, `/resume`, `/fork`, and quit retire server authority and process groups.
Transport loss never replays a tool request. Failed cleanup blocks further execution.
`/sandbox off` does not move routed MCP onto the host. Routed MCP still requires a healthy controller.
`mcp_list` remains metadata-only and grants no connection or tool authority.
`mcp_connect` is bound to the routing extension provenance, not a name-only host
adapter. Restricted child allowlists do not include it or general MCP authority.

### MCP and autonomous workflows

MCP admission depends on configured user authority or explicit project approval, not
planning modes. No server-name-based inspection exception remains. Workflow children
receive their explicit core/host tool allowlist and no general MCP offerings. The
Serena profile fixture remains available for the standalone host verification script;
it does not grant runtime tool authority.

## Approved local HTTP MCP

Routed HTTP uses Pi's streamable HTTP transport in the host extension. It does not launch a bridge or disable SRT.
Approval authorizes one endpoint, not filesystem access or process launches. Proxy-side Fibery and Slack operations run outside SRT.
Stdio servers and core tools retain their existing SRT boundary. HTTP consumes no stdio process slot.

In the consuming folder, add this configuration to `.pi/mcp.json`:

```json
{
  "mcpServers": {
    "Fibery": { "url": "http://127.0.0.1:8788/mcp/Fibery" },
    "Slack": { "url": "http://127.0.0.1:8788/mcp/Slack" }
  }
}
```

Then approve the endpoints with `/mcp approve` in an interactive trusted session. Use `/mcp status` to inspect approval.
These definitions belong only in that folder, not the global configuration or this dotfiles workspace.

Only literal `http://127.0.0.1` and `http://[::1]` URLs are supported. A port and path are optional.
DNS aliases, remote hosts, HTTPS, URL credentials, query strings, and fragments are rejected.
`type` can be omitted, `http`, or `streamable-http`. Shared exposure, description, enabled, and timeout fields remain supported.
Stdio fields, headers, authentication, OAuth, expansions, and unsupported fields are rejected.
Pi's automatically supplied OAuth provider is discarded. The transport never refreshes credentials or follows redirects.

HTTP requires a ready controller and the current client policy, even after `/sandbox off`.
Approval changes, revocation, policy retirement, controller loss, reload, replacement, and shutdown retire HTTP authority.
The transport checks authority before dispatch and message receipt. A 50 ms check also retires idle streams.
Requests and streams have a finite deadline: the smaller of the configured timeout and 60 seconds.
JSON bodies and SSE events have a 1 MiB limit. Cleanup has a 1.1-second bound and reaches only the original approved endpoint.
Tool POSTs are never replayed.

Local fixture tests do not call production Fibery or Slack. Endpoint reachability alone does not prove MCP initialization or tool execution.
The historical hang remains unresolved; stalled requests and unresolved readiness have separate reproducible regression tests.

### Real-launcher fixture acceptance

From an ordinary host terminal, run `node pi/sandbox/verify-local-http.mjs`.
The script creates one test endpoint before two. It uses the real `bin/pi` launcher and the deployed routing extension.
Grant project trust and approve only the displayed test endpoints. Follow the interactive instructions for reload, replacement, revocation, and stalled-request cleanup.
The print runs check actual MCP result bytes, a core read, and a child Bash result. They do not prove native denial alone.
Run `npm --prefix pi/sandbox run test:native` to check the native SRT boundary.
The script requires an interactive terminal, provider credentials for print runs, and controller access. It never adds global definitions.

Implementation-session checks: the actual extension and upstream manager pass local one-then-two fixture tests, including replacement and revocation.
Before asynchronous bootstrap, the real launcher stopped before startup with `EPERM` on controller runtime-directory `chmod` under the inherited OS sandbox.
The sandbox suite also stops on missing local Pi dependencies, denied native sockets, and unavailable Docker Sandbox checks.
The full gate stops at the RTK test's missing local Pi dependency before native checks. These are not successful native acceptance runs.

## MCP CLI commands

The launcher forwards a leading `mcp` command to installed Pi before session controller checks. It does not add `--no-builtin-tools`. Upstream MCP CLI commands do not load extensions. Ordinary session execution still requires validated controller readiness and fails closed before provider or tool execution.

This dispatch preserves the caller's HOME, working directory, arguments, and exit status. It does not remove existing OS sandbox restrictions or grant host access. Explicit `--yolo` behavior remains unchanged.

Inside routed Bash, `pi mcp` retains the generated HOME. It does not receive host credentials, trust records, or controller capabilities. User configuration comes from that HOME, not the host's `~/.pi/agent/mcp.json`. Upstream can skip project `.pi/mcp.json` because the generated HOME lacks project trust. A skipped configuration does not prove a server connection.

Interactive `/mcp` inspects connections in the existing host Pi session. A new `pi mcp list` process inside routed Bash does not inspect those connections. `pi mcp list` connects to enabled servers and can start subprocesses. It is not a side-effect-free inspection command.

Run these commands through routed Bash to inspect CLI dispatch:

```sh
pi mcp --help
pi mcp list --json
```

## Temporary files

The controller supplies a private `TMPDIR` for each workspace/controller generation. Operations within that generation share temporary files. Temporary files are not durable storage. Controller exit does not delete this directory. A controller restart can reuse the directory for the same workspace and generation.

On macOS, native `mktemp` can ignore `TMPDIR` and select the shared user temp directory. Ordinary PATH-resolved `mktemp` uses a read-only compatibility command. Default files, directories (`-d`), and prefixes (`-t`) use the private directory. The system `mktemp` creates the random names. Explicit templates and directory arguments (`-p`) retain native behavior and require filesystem permission. Quiet (`-q`) and dry-run (`-u`) options retain native behavior.

Node and other TMPDIR-aware runtimes use the same private directory. Controller and request environment overrides cannot change that default directory. The policy does not grant the shared macOS temp directory or all of `/tmp`.

Absolute `/usr/bin/mktemp` calls, commands that replace PATH, and APIs that ignore TMPDIR can still fail. Host execution remains unchanged.

Run this smoke command from an ordinary host terminal:

```sh
pi -p --no-session '!set -e; f=$(mktemp); d=$(mktemp -d); printf "%s\n%s\n%s\n" "$TMPDIR" "$f" "$d"; rm "$f"; rmdir "$d"'
```

## Docker sidecar

While sandboxing is on, commands use only the private workspace Docker broker. While sandboxing is off, commands use ordinary host Docker configuration and contexts. There is no separate host-socket grant while sandboxing is on.

Controller readiness starts only the private broker. The sidecar is created on its first Docker connection, is owned by canonical workspace metadata, and survives normal Pi/controller exit. It has its own Docker daemon, filesystem, and network; it cannot see host Docker containers. Build mounts may use paths in the sidecar, including the same-path workspace mount. Published ports are rejected.

A print-mode whole prompt beginning with `!` or `!!` executes Bash through the same SRT controller without calling a model:

```sh
pi -p --no-session "!docker ps"
pi -p --no-session "!!docker compose ps"
```

Normal prompts and interactive Bash retain their normal Pi behavior. Inline exclamation marks, JSON/RPC input, and print prompts without a leading bang do not use this path.

The private sidecar has no host credentials. Use public registries or authenticate inside the private sidecar. Sandboxed commands do not inherit host `~/.docker` credentials or contexts.

## Persistent-sidecar management

Use `pi-sbx`, never model tools, to inspect persistent disk state:

```sh
pi-sbx list
pi-sbx status                 # current repository/worktree
pi-sbx status /path/to/repo
pi-sbx stop --force           # preserves images, containers, volumes, and cache
pi-sbx reset --force          # deletes this workspace's sidecar and Docker state
pi-sbx prune --force          # removes validated stopped Pi sidecars only
```

`reset` and `prune` require an interactive confirmation or `--force`. The command accepts a validated sidecar name for status, stop, and reset. It refuses missing, foreign, ambiguous, or capability-drifted sidecars. `/sandbox` reports Docker health but does not manage sidecar lifecycle, mounts, or published ports. Use `pi-sbx` for Docker disk management.

## Sandbox controls

**Shift+Tab** toggles sandbox mode for the current conversation without opening a menu, using the same idle-only controls as `/sandbox on` and `/sandbox off`. Successful toggles update only the statusbar, including the red host-access indicator when off; errors remain visible and re-enabling requires validated readiness. Thinking-level cycling remains on **Ctrl+,**.

`/sandbox` opens a status-and-actions menu with built-in selection and path-input dialogs. The menu and subcommands use the same trusted services. The menu offers only the opposite-mode action: `Turn sandbox off — host access` when on, or `Turn sandbox on` when off.

| Command | Effect |
| --- | --- |
| `/sandbox status` | Display mode, workspace, configuration location, grants, revisions, refresh state, and controller/Docker health. |
| `/sandbox on` | Restore sandboxed execution after controller and effective-policy readiness checks. |
| `/sandbox off` | Select host execution immediately for this conversation, without a confirmation dialog. |
| `/sandbox grants list` | Display saved and effective grants, separate from derived access. |
| `/sandbox grants add ro <path>` | Save a read-only file or directory grant and apply the result to this client. |
| `/sandbox grants add rw <path>` | Save a read-write file or directory grant and apply the result to this client. |
| `/sandbox grants remove <path>` | Remove a saved grant and apply the result to this client. |
| `/sandbox reload` | Reload saved grants into this client's effective policy snapshot. |
| `/sandbox help` | Display command syntax. |

Paths must be absolute or home-relative, such as `/path/to/shared` or `~/shared`. The remainder of a path-bearing command is the literal path, including spaces. Do not add shell quotes:

```text
/sandbox grants add ro ~/Reference Documents
/sandbox grants add rw /path/to/shared work
/sandbox grants add ro ~/.phab-helper.json
/sandbox grants add rw ~/config/state.json
/sandbox grants remove /path/to/shared work
```

Mode and grant changes require an idle operation boundary. An active tool batch or user Bash blocks a change with a retry-after-idle message. Cancellation does not change state. Unknown syntax and invalid input produce errors rather than implicit status requests.

Without UI, `/sandbox` displays status. Only status, grants list, and help are available without interactive or RPC UI. Unsupported non-interactive mutations fail explicitly. RPC clients can use the supported built-in dialogs. The controls are explicit user commands, not model-callable tools or shell endpoints.

## Saved grants and effective policy

The saved configuration is `~/.pi/sandbox/config.json`, deployed through Stow from this repository's `pi/sandbox/config.json`. The schema contains `version`, `filesystem.readOnly`, `filesystem.readWrite`, and optional `git` with optional `sshIdentityFile` (an empty `git` object configures no identity). A configured identity must exist and pass validation before a client policy can load. Grant edits preserve it. Command edits write atomically through the resolved Stow target without replacing the symlink. The edits remain visible in git. Concurrent edits use a configuration lock and revision checks.

Each new client loads the current saved grants and Git identity, even if it shares an existing controller. Each active client retains its own effective policy snapshot. A successful grant edit updates the saved configuration and the current client's snapshot. Repeating `grants add` replaces all entries for the same canonical target with one entry at the requested access level. The command retains the first saved spelling. `grants remove` removes all entries for that canonical target. Other active clients retain their snapshots until `/sandbox reload`. A saved grant edit does not restart the shared controller.

`/sandbox reload` refreshes this client's saved grants and Git identity. It is not Pi's `/reload`, a controller restart, or a Docker reset. Pi's `/reload` preserves the current effective snapshot. A new, resumed, or forked conversation loads current saved defaults, as does a process restart.

Status distinguishes the saved revision from the effective revision and reports whether a refresh is needed. Operations use the snapshot selected before they start. An operation already in progress retains its original policy.

Grant limits:

- Targets must be safe existing regular files or directories; missing paths, sockets, FIFOs, devices, and other special files are rejected. Grants do not create targets or change OS file permissions.
- File grants cover only the configured path and its validated canonical alias, not their parent or siblings. Authority is path-based: replacement by another regular file at the same canonical path is permitted.
- `*`, `?`, `[` and `]` are rejected in both configured and canonical paths because SRT treats them as patterns.
- Read-write access includes read access. Grants do not elevate OS privileges.
- Validation bounds both the configured lexical path and its canonical target, including Stow and other symlink aliases.
- Identity uses the canonical target path, including symlink aliases. Identical saved targets combine their effective access. Read-write includes read access.
- Safe saved grants may equal, contain, or lie inside the workspace. Workspace access remains read-write, including through validated aliases of saved children, even when their saved access is read-only. A read-only parent remains read-only outside the workspace.
- Non-identical parent/child overlaps between saved grants remain invalid; workspace composition does not permit nested saved grants.
- Every saved alias must pass lexical and canonical safety validation before policy composition. A changed symlink target or target type blocks the snapshot before further operations, even with another valid duplicate.
- Protected credential and runtime roots remain ungrantable, including paths inside those roots and folders identical to the workspace, except that `~/.ssh` and its descendants can be explicitly granted read-only. Read-write grants there remain rejected.
- Removing a grant removes only configured access. It does not revoke independently derived workspace or tool access.
- Grants do not expose host Docker sockets, SSH agent sockets, controller state, or additional environment values. An explicit SSH read grant does expose private keys within its scope.

Any sandboxed command able to read a granted credential can use or disclose it; network egress is unrestricted. A directory grant exposes every readable key within it, not just a signing key. Prefer the narrowest file grant. Grants do not populate the generated HOME: helpers must use the actual granted path.

For Git signing, explicitly grant the signing key or its directory, for example `/sandbox grants add ro ~/.ssh/git`. The controller creates a generated global Git configuration including the host's global configuration files and expands a global `~/` signing-key path against the host home. This does not grant the key automatically. Repository configuration still takes precedence. The generated signing-key path is captured when the controller starts; changes require a controller restart. The common `~/.gitconfig.local` include is projected too; other host configuration includes using `~/` still resolve against the generated HOME and may need explicit configuration or grants.

A read-write file grant permits in-place writes subject to SRT and OS restrictions. Atomic replacement, deletion, and renames may require parent-directory authority and are not guaranteed across platforms; a file grant never adds that authority.

Startup and configuration reads preserve saved bytes and all aliases. Policy composition deduplicates effective paths without rewriting saved entries. A shared grant retains its saved access level in other workspaces. Only derived workspace and common Git roots receive complete-workspace-write exceptions.

Invalid grants and conflicting edits leave saved and effective grants unchanged. If disk save succeeds but activation fails, the command reports the saved/effective mismatch. Further sandboxed operations remain blocked for that client until a successful refresh. A failed revocation must not appear as effective.

Denied filesystem access does not trigger automatic once/session permission prompts. The current controls provide explicit saved grants and conversation-local host execution only.

## Conversation-local host execution

CAUTION: If you do not accept host-user access, keep sandboxing on. Core tools and user Bash can access host files, credentials, environment values, and Docker while sandboxing is off. Off mode grants no additional OS privileges.

The explicit command authorizes the switch without another dialog. Successful switches emit no conversation notices or notification popups. Pi displays one persistent red `● sandbox: off — host access` indicator in the sandbox footer segment. At narrow widths, the footer preserves the off state before decorative content.

Controller health remains separate from execution mode. Healthy or failed controller polling must not replace the red off indicator. When on, the indicator is green `● sandbox: on` only if the controller is healthy and execution is not blocked. Blocked or failed states show red `◌ sandbox: on — blocked` or `◌ sandbox: on — failed`. Starting, restarting, and stopped states use warning colors. Sidecar identifiers and detailed diagnostics remain in `/sandbox status`.

Only this client bypasses SRT. Other clients remain sandboxed, and child agents start sandboxed by default. Pi does not save off authority in conversation history, persistent configuration, inherited environment, or controller leases.

| Boundary | Execution mode |
| --- | --- |
| Pi `/reload` in the same process and conversation | Preserve the current mode. |
| `/new`, `/resume`, or `/fork` | Reset to sandbox on. |
| Process restart | Start sandbox on, except an explicit `pi --yolo` launch. |
| `/sandbox on` | Enable sandboxing only after readiness checks succeed. |

If re-enabling fails, Pi blocks core execution rather than continuing silently on the host. The spec scheduler does not change sandbox authority.

CAUTION: Re-enabling sandboxing affects future operations only. It cannot undo host changes or stop background processes that escaped the sandbox.

## Operations and troubleshooting

The detached routing controller owns the workspace socket, base policy, client snapshots, leases, Docker broker, and lazy sidecar. Each routed core file, shell, or Docker request starts its own short-lived SRT operation. Each approved stdio MCP server uses a separate persistent SRT process. Local HTTP uses no server process.

A root Pi runtime refreshes its opaque controller lease while it runs. After a long host pause, such as machine sleep or synchronous plan review, its next routed request transparently proves the original private startup capability to the same controller, reactivates the same lease token, and retries that rejected request once. This does not restart the controller, recreate the policy, or replace the sidecar. Inherited child runtimes have only the opaque lease and cannot renew it. If the root cannot prove that original authority, routing fails closed: Pi disables routed tools and shuts down rather than falling back to host tools.

A parallel tool batch completes only after every sibling settles. One disconnected or unresponsive routed request could therefore previously leave completed siblings visible while the turn remained `Working...`. Controller socket close, socket write failure, invalid response frame, and response deadline now reject every pending routed request, disable routed tools, publish `sandbox:failed`, notify the UI, and request graceful shutdown. The in-flight tool reports `controller transport unavailable: <reason>`; this redacted reason distinguishes peer close, socket error, protocol failure, and response timeout without exposing request data or capabilities. Intentional session replacement retires its old connection without failing the replacement runtime.

Run `npm --prefix pi/sandbox test` for deterministic controller, policy, host-configuration, and sidecar checks. Run `npm --prefix pi run check:deterministic`, then `./install.sh config`, then `npm --prefix pi run check` for the full repository gate. `./install.sh config` is non-destructive: it must not create a disposable sidecar.

To verify npm-backed hooks in a routed workspace, run this without manually setting `NPM_CONFIG_CACHE`:

```sh
cd /Users/dsuess/src/polez/data-scout
prek run pyright --files digitization/datascout/datascout/strategies/base.py
```

Pyright should pass without an npm-cache permission or `/root/.npm` error. This grants no host Docker credentials or other host credentials.

If Docker creation fails, inspect the required capabilities instead of matching an `sbx` release number:

```sh
sbx --app-name pi-srt daemon status
sbx --app-name pi-srt diagnose --json
sbx --app-name pi-srt policy ls --json
sbx --app-name pi-srt mcp ls --json
sbx --app-name pi-srt template ls --json
```

Authenticate only with `sbx --app-name pi-srt login`. If `sbx` reports a credential-refresh cooldown, wait for the cooldown to expire. Then run the dedicated-app login again. Do not use an unscoped `sbx login`. Make sure that the dedicated app has an allow-all policy and an empty MCP registry. Make sure that the reviewed shell template digest is available. The native canary verifies SSH-agent forwarding, sidecar fields, and the private Docker dial. If template or capability data changes, review the change before you reset the sidecar. Never use `chown` or `chmod` on Homebrew or user tool installations as a sandbox workaround. Do not manually create links. Deploy only through `./install.sh config`.

### Private session history adapter

`session_history` is a known optional host adapter. It performs bounded, read-only retrieval from private session archives referenced on the current branch. It accepts no arbitrary paths or commands. Independent children do not inherit parent history.

The adapter is not a startup prerequisite. Ordinary routed tools remain sandboxed. Explicit read/write denies protect `~/.pi/agent/session-archives/` and its resolved Stow target, even under broad workspace grants. Existing filesystem grants remain unchanged.

See [session archives](../agent/extensions/session-archive/README.md) for retrieval examples and disk retention.
