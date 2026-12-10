# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Repo Is

Personal dotfiles managed with [GNU Stow](https://www.gnu.org/software/stow/). Each top-level directory is a stow package that gets symlinked into `$HOME` (or another target via `-t`).

## Core Rule: Always Use Stow

**Never manually create symlinks or copy files into target directories.** All symlinks must be created through stow, invoked via `./install.sh config`. To deploy a new file: add it to the appropriate package directory, then run `./install.sh config`.

## Plan Documents

Always commit a plan document in the same commit as the changes that implement it.

## Correction lessons

- Keep `graphite-pr-comments` independent of the generic autonomous development workflow; do not modify it as part of Pi spec/worker/reviewer instruction changes.

- Deploy Obsidian settings with Stow without Git cleanliness or drift gates. Let Obsidian manage plugin code; track and deploy only selected plugin `data.json` settings.

- Strip `PI_LAUNCHER_CHAIN` from routed guest environments and controller operation environments, including caller overrides. It belongs to one launcher exec chain, not independent descendant commands; keep launcher recursion checks intact.

- Keep spec agreement, durable execution records, and sandbox authority separate. Review the specification with the user; implementation plans and code review belong to the autonomous workflow.

- When a controller setting is read from an environment variable, add it to `spawnController()`'s explicit environment allowlist and test that forwarding.

- Herdr workspace labels that derive from a pane CWD must use display-only metadata, not `workspace rename`, because a custom workspace name disables Herdr's automatic CWD label updates. Herdr does not emit `workspace.updated` for ordinary shell directory changes; report those from a shell `chpwd`/`precmd` hook and use lifecycle hooks for focus changes.

- When replacing a CLI/TUI workflow action (e.g. a staged-execution dialog and its slash command) with a new one, remove the old surface outright. Do not add historical-record conversion, compatibility dialogs, or dual code paths unless the user explicitly asks for migration support; let unsupported historical records stop safely instead.

- For stack reviews, only newly authored commit-message `LGTM` can approve. Imported feedback never determines a new verdict or enters an outgoing payload.

- Missing external attribution does not by itself require user input. First inspect checked snapshot and location evidence for unique ownership.

- For Graphite stack discovery, honor every configured trunk in `trunks`, not only the primary `trunk`. A PR against an integration branch with no parent PR requires that branch to be registered as a trunk; merge readiness is unrelated.

- Keep Herdr's Agents sidebar state icon-only. Do not add `state_text` words; the state dots are enough.

## Installation

Never run `./install.sh` inside a sandboxed harness session. Run installation and deployment only from an ordinary host terminal. The installer changes home-directory files and requires the real host environment.

For terminal-key fixes, inspect multiplexer decoding and re-encoding, confirm extension loading, and verify the physical-key path. Parser tests alone do not prove end-to-end behavior.

```bash
# Install all software + stow all configs
./install.sh

# Only stow configs (no package manager installs)
./install.sh config

# Only install software packages
./install.sh software
```

## Linux Bootstrap (no package manager / no root)

On macOS the toolchain comes from Homebrew and **none of this runs** — every bootstrap
function returns early on `Darwin`, so the macOS install path is unchanged. On Linux, where
there may be no package manager or root, `install.sh` provisions the tools it needs itself,
into `~/.local/bin` (already on `PATH` via `vars.sh`). Prerequisites the bootstrap does *not*
provide and that must exist first: `perl`, `curl`, `tar`, and a sha256 tool (`sha256sum` or
`shasum`). `git`/`zsh`/`tmux` are also out of scope — install those via the distro.

Three mechanisms, all in `install.sh`:

- **`stow` — vendored, not downloaded.** GNU Stow is a Perl program, so there is no static
  binary. The unmodified GNU Stow 2.4.1 Perl files live in `vendor/stow/` and run under the
  system `perl`. `ensure_stow()` (called by `cmd_config`) symlinks `vendor/stow/bin/stow` into
  `~/.local/bin` only when no `stow` is already on `PATH`. The one upstream machine-specific
  line (`use lib "/opt/homebrew/…"`) was replaced with a relocatable `FindBin`-based lookup so
  the copy works through the symlink.

- **Other tools — downloaded, pinned, checksum-verified.** `ensure_static_bins()` fetches
  prebuilt static binaries for `herdr`, `ketch`, `fzf`, `ripgrep`, `fd`, `bat`, `direnv` from pinned
  GitHub releases. Each asset is verified against a **hardcoded SHA256 before install** (a
  mismatch aborts — an unverified binary is never installed). Tools already on `PATH` are
  skipped. Arch is auto-detected (`x86_64` / `aarch64`).

- **neovim — downloaded AppImage, extracted (not mounted).** `ensure_neovim()` fetches the
  pinned neovim AppImage, verifies it against a hardcoded SHA256, then *extracts* it with
  `--appimage-extract` rather than running it mounted — extraction uses the AppImage's own
  embedded runtime and needs **no FUSE** (installing FUSE would need root). The extracted tree
  lands in `~/.local/lib/nvim` and `~/.local/bin/nvim` symlinks its `AppRun` launcher. Skipped
  if `nvim` is already on `PATH`; arch auto-detected.

### Refreshing / bumping versions

- **Vendored stow:** re-copy the three files from an upstream install
  (`bin/stow` → `vendor/stow/bin/stow`; `Stow.pm` and `Stow/Util.pm` →
  `vendor/stow/lib/perl5/…`), re-apply the `use lib` → `FindBin` edit, and update
  `vendor/stow/VERSION`.
- **Downloaded tools:** edit the `TOOLS` table inside `ensure_static_bins()`. Each row is
  `name|type|member|url_x86|sha_x86|url_arm|sha_arm`. To bump a version, replace **both** the
  URL and the SHA256 for each arch. Authoritative checksums are the per-asset `digest` field
  from the GitHub API, e.g.
  `curl -s https://api.github.com/repos/<owner>/<repo>/releases/tags/<tag>` → each asset's
  `"digest": "sha256:…"`. `type` is `raw` (bare binary) or `targz` (tarball; `member` is the
  binary's basename inside it).
- **neovim:** edit the `NVIM_VERSION`, `NVIM_URL_X86`/`NVIM_SHA_X86`, and
  `NVIM_URL_ARM`/`NVIM_SHA_ARM` constants above `ensure_neovim()`. Replace the version, **both**
  URLs, and **both** SHA256s. Checksums come from the same per-asset `digest` field of the
  GitHub release API (assets `nvim-linux-x86_64.appimage` / `nvim-linux-arm64.appimage`).

## Stow Package Layout

Each package mirrors the target directory tree. Running `stow <pkg> -t ~` creates symlinks from `~` into the package. Key packages:

| Package      | Stow target           | What it configures                                     |
| ------------ | --------------------- | ------------------------------------------------------ |
| `zsh/`       | `~`                   | `.zshrc`, `.zsh_profile`                               |
| `bash/`      | `~`                   | `.bashrc`, `.bash_profile`                             |
| `git/`       | `~`                   | `.gitconfig`, `.gitignore`                             |
| `tmux/`      | `~`                   | `.tmux.conf`, `.tmux/`                                 |
| `nvim/`      | `~/.config/nvim`      | Neovim config (lazy.nvim, LSP, treesitter)             |
| `oh-my-zsh/` | `~`                   | `.oh-my-zsh/` (custom fork)                            |
| `my-zsh/`    | `~`                   | Custom Oh-My-Zsh plugins/themes in `.dotfiles/my-zsh/` |
| `bin/`       | `~/bin/`              | Personal scripts                                       |
| `agents/`    | `~/.agents/`, `~/.claude/` | Shared skills for Codex, Claude, OpenCode, and Pi  |
| `claude/`    | `~/.claude/`          | Claude Code settings, hooks, CLAUDE.md                 |
| `opencode/`  | `~/.config/opencode/` | OpenCode AI config                                     |
| `uv/`        | `~/.config/uv/`       | uv global config (managed-Python preference)           |
| `herdr/`     | `~/.config/herdr/`    | herdr workspace manager (tmux-mirrored keys + theme)   |
| `ghostty/`   | `~/.config/`          | Ghostty terminal config                                |

## Shared Agent Skills (`agents/skills`)

`agents/skills/` is the canonical source for personal skills shared across agent tools. `./install.sh config` stows the `agents/` package into both discovery roots without copying files:

- Claude reads `~/.claude/skills/`.
- Codex and OpenCode read `~/.agents/skills/`.
- Pi is configured in `pi/agent/settings.json` to read `~/.agents/skills/`.

Keep each skill directory name identical to the `name` in its `SKILL.md` frontmatter so every consumer discovers it consistently.

## Neovim Config (`nvim/`)

Lua-based config using lazy.nvim. Stowed to `~/.config/nvim` (not `~`), so files live directly under `nvim/` (no `.config/nvim/` nesting).

- `lua/core/` — options, keymaps, autocmds
- `lua/plugins/` — one file per plugin group, auto-discovered by lazy.nvim `import`
- `lua/lang/` — per-language LSP/tool config (returns tables consumed by plugins)
- `after/ftplugin/` — buffer-local settings only

To add a new language: create `lua/lang/<name>.lua` and add it to the `lang_modules` list in `lua/plugins/lsp.lua`.

## Obsidian Config (`obsidian/`)

On macOS, `./install.sh config` uses Stow to link configuration files into each existing `.obsidian/` directory under `~/Library/Mobile Documents/iCloud~md~obsidian/Documents/`. It does not check Git cleanliness or import settings from a vault. Editing a linked setting changes the repository file and affects every vault linked to it.

Stow uses file-level links and leaves plugin and snippet directories as real directories. Only the selected plugin `data.json` files are managed; Obsidian installs and updates plugin code. The package-local `.stow-local-ignore` excludes other plugin files, including locally installed binaries.

**iCloud limitation:** iCloud Drive does not sync these symlinks to iOS/iPadOS, so this deployment does not provide those devices with the linked settings.

**One-time migration:** Existing regular files that conflict with managed files block Stow for that vault. In an ordinary host terminal, first back up the vault's `.obsidian/` directory to a location outside `.obsidian/`. Review the Stow conflict diagnostics and the backup, then remove only the conflicting managed files from the vault. Preserve plugin directories, plugin binaries, and unselected files. Run `./install.sh config` again and check that the managed files are links and Obsidian can read them without plugin damage. Repeat for each conflicting vault. The installer does not remove conflicts or migrate their contents.

Key files:

- `plugins/*/data.json` — selected plugin settings only. Obsidian manages plugin installation and updates; plugin JavaScript, manifests, and CSS are not tracked or deployed.
- `appearance.json` — theme, ribbon, and **`enabledCssSnippets`** (list of snippet filenames without `.css`)
- `snippets/` — CSS snippet files; each `.css` file here is available in Obsidian's Appearance settings

**To add a new CSS snippet:**

1. Create `obsidian/snippets/<name>.css`
2. Add `"<name>"` to the `enabledCssSnippets` array in `obsidian/appearance.json`
3. Run `./install.sh config` (links the new file into existing vault configurations)
4. Reload Obsidian (command palette → "Reload app without saving") to pick up changes

## AGENTS.md Scope

- This file contains repository-wide development instructions and cross-package conventions.
- `pi/AGENTS.md` contains only repository-specific instructions for the Pi configuration, sandbox, launcher, and extensions; do not duplicate general Pi development guidance supplied by the agent harness.
- `pi/agent/AGENTS.md` is Pi's runtime system prompt. Do not modify it unless the user explicitly requests a system-prompt change. Do not put repository development instructions there.
## Machine-Specific Overrides

Files intentionally not tracked in git, sourced by the stowed configs:

- `~/.zshrc.local` — Machine-specific shell config
- `~/.gitconfig.local` — Machine-specific git identity/signing key
