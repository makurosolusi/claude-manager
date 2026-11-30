# claude-manager

Smart model roles and local usage analytics for Claude Code.

[![Release](https://img.shields.io/github/v/release/makurosolusi/claude-manager)](https://github.com/makurosolusi/claude-manager/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey)](#requirements)

![claude-manager dashboard, Overview page in dark theme](README_ASSETS/overview-dark.png)

## The problem

Without a split, every task in a Claude Code session runs on the same expensive model. A manager/worker swarm needs the split: planning on a strong model, routine edits on a cheaper one. Building it by hand leaves four gaps:

- **One model for every task.** Planning, coding and lookups all run on the same expensive model. claude-manager maps roles to three tiers: think (opus), work (sonnet) and basic (haiku).
- **No role split.** Without roles, a swarm means writing agent files by hand. claude-manager installs eight preset roles as Claude Code subagents, and `roles add` creates your own.
- **No visibility into usage or cost.** You cannot see tokens or estimated cost per model, role or project. `stats` and the local dashboard show both.
- **Model renames touch many files.** A new model ID means editing every role file. `tier set` changes one setting, and the role files stay the same.

## Key features

- **Tiered role swarm.** Each role has a tier: think (opus), work (sonnet) or basic (haiku).
- **One-command model changes.** `tier set` changes the model ID behind a tier and re-applies every install.
- **Safe install and uninstall.** `install --dry-run` previews changes. Files that claude-manager did not create are not overwritten without `--force`, and forced overwrites are backed up. `uninstall` reverts exactly what `install` wrote.
- **Permission policy.** Presets (Strict, Balanced, Autonomous) decide per role what workers may do without asking. Push, publish, deploy and recursive delete ask you, and secrets are always denied. Those owner checks read the command text, so unusual shell forms may slip past; Balanced (recommended) keeps shell on ask, Autonomous does not. It works through a hook in the same binary, and `uninstall` restores `settings.json` byte for byte when it is unchanged since install.
- **Chain of command.** Worker, manager, owner. Managers grant permissions within a delegated scope, with a reason and a risk check, and every decision goes to a log. An order you type in chat lasts until that session ends and covers its workers. Sleep mode (managers only by default) and service mode (`service install`) keep things running while you are away.
- **Stalled-worker detection.** Hooks record a heartbeat per worker, and `workers status`, `mcp__cm__status` and dashboard badges show who is stalled. Managers get context nudges at 60, 75 and 90%, and a self-work meter flags a manager that does the work itself.
- **Global memory.** Notes that apply to every project, kept next to each project's brain. Start-of-session notes fit a context budget, and your global notes stay owner-only. Manage them with `claude-manager brain` or the dashboard.
- **Local analytics.** `sync` imports Claude Code transcripts into a local SQLite database. `stats` prints tokens and estimated cost by model, role, project or day.
- **Local dashboard.** A web UI over the same data, with a grouped sidebar, a ⌘K palette, a phone drawer, a Managers page and an Agents page to manage roles and tier models. `--read-only` disables writes. See the [gallery](#dashboard-gallery).
- **No network calls for analytics.** `sync`, `stats` and the dashboard do not contact the internet. The dashboard listens on loopback by default; `--host` and device pairing open it to a LAN. Elsewhere, the Claude page can run `claude plugin` install and update, and the host makes haiku brain calls when enabled.
- **Single binary.** `update` downloads the latest release, checks its SHA256 checksum, and replaces the binary.

### Roles and tiers

```
Role (manager, coder, ...) -> Tier (think/work/basic) -> Alias (opus/sonnet/haiku) -> Model ID
   .claude/agents/<role>.md                                  frontmatter `model:`      settings.json env ANTHROPIC_DEFAULT_*_MODEL
```

| Role | Tier | Tools |
|---|---|---|
| manager | think | Agent, Read, Grep, Glob, TaskCreate, TaskGet, TaskList, TaskUpdate, TodoWrite, TaskStop, SendMessage, mcp__cm |
| architect | think | Read, Grep, Glob, WebSearch, WebFetch |
| researcher | basic | Read, Grep, Glob, WebSearch, WebFetch |
| coder | work | Everything except Agent and mcp__cm |
| reviewer | work | Read, Grep, Glob, Bash |
| writer | basic | Read, Grep, Glob, Edit, Write |
| steward | work | Read, Grep, Glob, Edit, Write, Bash (Claude config: CLAUDE.md files and memory; nothing outside the project until you turn it on) |
| releaser | work | Read, Grep, Glob, Bash (release gates, merge, tag, push, CI and asset checks, only on your release order; never edits source) |

The manager can also pick a cheaper or stronger model for a single task through the Agent tool's `model` parameter.

## Requirements

- **OS:** macOS and Linux, on x64 or arm64. The Windows build (`claude-manager-windows-x64.exe`) is experimental. It has no install script and no self-update.
- **Claude Code:** the `claude` CLI on your `PATH`. No minimum version is enforced for analytics, roles and policy. `doctor` only checks that `claude --version` runs.
- Managers and the `cm-smart` mod need Claude Code 2.1.332 or newer (the version they were tested with); `claude-manager doctor` warns on older versions.
- **Install script:** `curl`, and either `sha256sum` or `shasum` for checksum verification.
- **Dashboard:** a modern web browser.
- **Development:** Bun 1.4.2 (the `packageManager` field in `package.json`; the release workflow uses the same version).

## Install

```bash
curl -fsSL https://github.com/makurosolusi/claude-manager/releases/latest/download/install.sh | sh
```

The script picks the binary for your OS and arch, shows a progress bar, verifies it against `SHA256SUMS`, installs it atomically, and ends with the next steps. It skips the download when you are already up to date.

| Env or option | Default | Meaning |
|---|---|---|
| `CLAUDE_MANAGER_VERSION`, `--version X` | `latest` | Release to install, e.g. `0.1.0` or `v0.1.0` |
| `CLAUDE_MANAGER_INSTALL_DIR` | `~/.local/bin` | Where the binary goes. The script warns if this directory is not in `PATH`. |
| `CLAUDE_MANAGER_QUIET=1`, `--quiet` | off | Print only warnings and errors. Pass options with `sh -s -- --quiet`. |
| `--force` | off | Reinstall when up to date |

Details, errors and the symlink case are in [docs/install.md](docs/install.md#install-script).

To install manually, download `claude-manager-<os>-<arch>` and `SHA256SUMS` from the Releases page, then verify and install:

```bash
grep ' claude-manager-darwin-arm64$' SHA256SUMS | shasum -a 256 -c   # Linux: sha256sum -c
mkdir -p ~/.local/bin
chmod +x claude-manager-darwin-arm64 && mv claude-manager-darwin-arm64 ~/.local/bin/claude-manager
```

Hooks run a private copy at `~/.claude-manager/bin/claude-manager`, which only `install` and `update` replace, so a dev build cannot change the live hook. `doctor` warns when the hook points elsewhere.

`claude-manager install` also links `~/.local/bin/claude-manager` to that copy, so it is on your `PATH` from any terminal. Pass `--no-link` to skip it.

Verify the install:

```bash
claude-manager -v        # prints the version
claude-manager doctor    # checks the claude CLI, installs and settings.json
```

`doctor` prints one `Fix:` line per problem, and warns (never fails) when claude-manager is not on `PATH` for agents.

## Quick start

1. Install the binary (see [Install](#install)) and run `claude-manager -v`.
2. Run `claude-manager doctor`. Fix any `FAIL` line before you continue.
3. Preview, then install the roles: `claude-manager install --dry-run`, then `claude-manager install`.
4. Start a swarm session: `claude --agent manager`.
5. Open the dashboard: `claude-manager dashboard`, then go to http://127.0.0.1:5757. It syncs on start and picks up new transcript data while it runs.

## Commands at a glance

`claude-manager --help` lists the same groups. `claude-manager help <command>` shows the options of one command.

| Group | Commands |
|---|---|
| Setup | `install`, `uninstall`, `roles`, `tier` |
| Permissions | `policy` (`set-flag`), `orders`, `sleep`, `decisions` |
| Managers | `run`, `attach`, `workers`, `workers status`, `brain`, `host`, `budget`, `devices` |
| Analytics | `dashboard`, `service`, `stats`, `sync`, `sessions`, `projects` |
| Maintenance | `doctor`, `update` |

## Dashboard gallery

| | |
|---|---|
| ![Managers page with a Needs attention summary and a status per manager](README_ASSETS/managers.png) | ![Manager detail with chat and Workers, Rules, Decisions and Brain tabs](README_ASSETS/manager-detail.png) |
| ![Permission policy page with the per-role matrix](README_ASSETS/policy.png) | ![Brain page with Global and This project tabs and a context budget](README_ASSETS/brain.png) |
| ![Command palette opened with the keyboard shortcut](README_ASSETS/palette.png) | ![Mobile navigation drawer on a phone-sized screen](README_ASSETS/mobile-drawer.png) |

More views are in [docs/dashboard.md](docs/dashboard.md#screenshots). The screenshots use generated demo data.

## Security model

- The dashboard binds to loopback by default. LAN access is opt-in (`--host`) and needs device pairing; there is no built-in TLS.
- Dashboard writes need a per-process token and a same-origin request. `--read-only` turns all writes off.
- The permission matrix is the only source of truth: 12 capabilities per role, and a Block you set is never lifted. Workers answer to their manager and never prompt you; only the manager's session reaches you. A worker's Ask becomes a deny that tells it to report to its manager; `claude-manager policy set-flag workers-ask-manager off` sends them to you instead. Every manager grant and decision is logged (`claude-manager decisions list`). See [Permission policy](docs/policy.md).
- Global memory notes you write are owner-only: managers cannot change or remove notes you wrote, or pin any.
- Push, delete, secrets and host-control checks read the command text. They are heuristics, so unusual shell forms can slip past.
- The permission hook fails open: if it fails, Claude Code's normal prompts apply.
- Secret values are masked on the server and never sent to the browser. There is no reveal.
- `~/.claude.json` is never written.
- Settings writes are atomic, keep file modes and symlinks, and back up the previous file.
- `uninstall` restores `settings.json` byte for byte when it is unchanged since install. Otherwise it removes only what `install` wrote and re-serializes the file.

## Docs

- [Install, upgrade and uninstall](docs/install.md)
- [CLI reference](docs/cli.md)
- [Permission policy](docs/policy.md)
- [Managers](docs/managers.md)
- [Dashboard](docs/dashboard.md)
- [Service mode](docs/service.md)
- [Configuration](docs/configuration.md)
- [Usage analytics and privacy](docs/privacy.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Development and releasing](docs/development.md)
- [Roadmap](docs/ROADMAP.md)
- [Changelog](CHANGELOG.md)

## Uninstall

```bash
claude-manager uninstall                    # user scope (~/.claude)
claude-manager uninstall --purge-data       # also delete ~/.claude-manager
```

`uninstall` does not delete the binary. See [docs/install.md](docs/install.md#uninstall) for the details.

## License

MIT. See [LICENSE](LICENSE).
