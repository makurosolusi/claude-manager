# Configuration

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `CLAUDE_MANAGER_HOME` | `~/.claude-manager` | State directory: `data.db`, `config.json`, `pricing.json`, backups. Installed hooks ignore it, because a repository's `.claude/settings.json` can set it: they use the directory their own binary is in (`<dir>/bin/claude-manager`), or `~/.claude-manager` for a binary that `install` didn't put there. Run `claude-manager install` with it set to use another directory. |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | Claude Code config directory. Transcripts are read from its `projects` folder, and user-scope installs go here. |
| `CLAUDE_MANAGER_CLAUDE_BIN` | unset | The Claude Code program to run: a full path, or a name looked up on `PATH`. The `claudePath` setting wins over it. |
| `CLAUDE_MANAGER_DEBUG` | unset | Print stack traces for unexpected errors |
| `CLAUDE_MANAGER_DEV_POLICY` | unset | Set to `1` to change the protection from a dashboard that runs from source. |

## config.json

`~/.claude-manager/config.json` holds your settings. The CLI also writes tier, role and install state to this file. Keys of removed settings (`archiveEmptySessions`, `hostIdleSuspendMin`, `workspaceIdleStopMin`, `approvalTimeoutMin`, `crashMaxResumes`, `crashWindowMin`, `brainCheckpointMinIntervalMin`) still load; they are ignored and dropped on the next write.

| Field | Default | Meaning |
|---|---|---|
| `storePromptText` | `true` | Store prompt text in `data.db`. `false` keeps metadata only. |
| `dashboardPort` | `5757` | Port for `dashboard`. `--port` overrides it. |
| `dashboardPrivacy` | `false` | Start `dashboard` in privacy mode (same as `--privacy`). |
| `dashboardHost` | `127.0.0.1` | Address `dashboard` binds to. `--host` overrides it. |
| `allowedHosts` | none | Extra Host header names to accept (VPN, proxy). |
| `allowedOrigins` | none | Extra `http(s)://` origins to accept. |
| `hiddenProjects` | none | Absolute project paths hidden from the Projects page. Each entry also hides everything under it. Managed with `projects hide` and `unhide`. |
| `smart.routing` | `auto` | Subagent routing: `auto`, `saver` or `off`. |
| `smart.planGuard` | `true` | Pin plan-mode turns to the manager's model. |
| `smart.budget.enabled` | `false` | The one budget switch. Off: spend is tracked and one notice a day appears once it passes `dailyUsd`; nothing is paused or downgraded. On: the limits below pause managers. Any saved limit with no `enabled` key counts as on; with no saved `dailyUsd` there is no global daily limit. |
| `smart.budget.dailyUsd` | `20` | Daily limit for all managers together, in USD. |
| `smart.budget.weeklyUsd` | none | Optional limit over the 7 local days ending today. |
| `smart.budget.perManager` | none | Per-manager `dailyUsd` / `weeklyUsd`. They pause only while the budget is on. |
| `smart.budgetOverride` | `{ date: "", extraUsd: 0 }` | The "+$5 today" stack: local date and extra USD. Set by the button or `budget add`; resets at midnight. |
| `hostMaxManagers` | from the machine | Managers the host runs at once (1-16). Absent = half the cores (2 to 8), at most one per 2 GB of RAM; at the cap the oldest quiet manager is suspended to make room (the start result says which); only when every manager is busy is the start refused (409). |
| `notifyCommand` | none | Command as an argv array (no shell). Runs on approvals, requests, crashes and turn end when no client is watching. None = the system notifier. |
| `autopilot` | `true` | Managers recover by themselves and clean up after agents. |
| `logDetail` | `full` | What Logs › What happened records per action: `full` (project, file or folder and the command, secrets removed), `basic` (names only, no command) or `off` (who, what kind and the outcome). Owner only. |
| `marketAgentPublish` | `true` | Let a manager publish to a market with your saved token. Turning it back on after off needs you, not an agent. |
| `brainMirrorToAutoMemory` | `true` | Also write a short brain summary into Claude Code's auto memory for the project (`claude_manager_brain.md` plus one MEMORY.md index line). |
| `claudePath` | none | Full path of the Claude Code program. Absent = found automatically, see [Finding Claude Code](#finding-claude-code). `claude-manager config set claudePath <path>` and the Claude page run `<path> --version` first and refuse a program that is not Claude Code. `config reset claudePath` goes back to automatic. Owner-only: refused from an agent session and from `PUT /api/config` (a manager's shell, MCP `app_change`). |
| `terminalInput` | `loopback` | Who may type in a terminal-mode manager: `loopback` (local browser only) or `paired` (paired phones too). |
| `soundConfirm` | none | Sound played when Claude asks for confirmation (a permission prompt): `system:<Name>` or `custom:<file>`, none = off. See [Sounds](cli.md#sounds). |
| `soundTurnEnd` | none | Sound played when a main session's turn ends while its workers still run. |
| `soundAllDone` | none | Sound played when a main session's turn ends and none of its workers is left running (played instead of `soundTurnEnd`; with none set, `soundTurnEnd` plays at that moment too). |
| `ownerLanguage` | none | Language every manager and worker uses toward you (`id`, `Indonesian`): 2-40 letters, spaces or hyphens. Injected as one line at session start and into worker briefs. Product artifacts stay English. `config set ownerLanguage id`; none follows your messages. |
| `managerApprovals` | `true` | A manager may answer its own workers' permission prompts, with a reason; each answer is logged and you can still answer first. Never lifts a Block. Owner only (the dashboard, or `config set` in your own terminal). See [managers.md](managers.md). |
| `managerApprovalGraceMin` | `2` | Minutes (1 to 10) a worker's prompt waits for its manager while you sleep, with `managerApprovals` on, before it is denied. Owner only. |
| `soundVolume` | `0.7` | Volume of every sound, 0 to 1. |

## Finding Claude Code

Every part of claude-manager (chats and managers, the connection test, sign-in, plugins, `doctor`, the Update button, `setup status` for the app) finds `claude` the same way, in this order:

1. `claudePath` from config.json;
2. `CLAUDE_MANAGER_CLAUDE_BIN`;
3. `PATH`;
4. the usual install folders: `~/.local/bin` (the official installer), `~/.claude/local`, `/opt/homebrew/bin`, `/usr/local/bin`, and `$npm_config_prefix/bin` when that is set.

On Windows the same order applies, with `claude.exe` (any `PATHEXT` extension) in these folders: `%USERPROFILE%\.local\bin` (the native installer), `%LOCALAPPDATA%\Microsoft\WinGet\Links`, `%APPDATA%\npm` and `%npm_config_prefix%`. npm's `claude.cmd` can't be started without a shell: claude-manager uses the `claude.exe` next to it (or in its `node_modules\@anthropic-ai\claude-code\bin`) when there is one, and otherwise reports it as not found. Install the native one (`irm https://claude.ai/install.ps1 | iex`) or set `claudePath` to its `claude.exe`.

A set `claudePath` or `CLAUDE_MANAGER_CLAUDE_BIN` is final: when nothing runs there, Claude Code reads as not found rather than another install being used. The answer is reused for 5 seconds at most, so a Claude Code installed later is picked up by the running host without a restart. Chats get the absolute path, with its folder on their `PATH` (first for the install folders above, last for any other folder).

The service (`service install`) writes these folders into its `PATH` even when they do not exist yet, since an app opened from the Dock passes only `/usr/bin:/bin:/usr/sbin:/sbin`. `setup repair` (run by the app at every launch) appends the missing ones to the PATH of a service written without them and reloads it; the rest of that service's environment is kept as it was.

Settings, Claude Code (`#/settings/claude-code`) shows where Claude Code was found and its version, with **Use a custom path…** and **Reset to automatic**. When it is not found, the "Claude Code not found" and "host is not running" cards show the path field and **Find again**. Setting the path from the page works only on the computer that runs claude-manager, and not in read-only mode.

## pricing.json

`~/.claude-manager/pricing.json` maps a model ID to rates in USD per million tokens, in the same shape as Claude Code's price cache:

```json
{
  "claude-sonnet-5-5": {
    "inputTokens": 2, "outputTokens": 10,
    "promptCacheWriteTokens": 2.5, "promptCacheWrite1hTokens": 4, "promptCacheReadTokens": 0.1
  }
}
```

Prices come from built-in defaults, then Claude Code's local price cache, then this file. The last source wins for each model ID. Costs are recomputed when prices change.
