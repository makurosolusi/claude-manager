# claude-manager

Smart model roles and local usage analytics for Claude Code.

[![Release](https://img.shields.io/github/v/release/makurosolusi/claude-manager)](https://github.com/makurosolusi/claude-manager/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey)](#requirements)

![claude-manager dashboard, Overview page in dark theme](README_ASSETS/overview-dark.png)

## The problem

Without a split, every task in a Claude Code session runs on the same expensive model. A manager/worker swarm needs the split: planning on a strong model, routine edits on a cheaper one. Building it by hand leaves four gaps:

- **One model for every task.** Planning, coding and lookups all run on the same expensive model. claude-manager maps roles to three tiers: think (opus), work (sonnet) and basic (haiku).
- **No role split.** Without roles, a swarm means writing agent files by hand. claude-manager installs six preset roles as Claude Code subagents, and `roles add` creates your own.
- **No visibility into usage or cost.** You cannot see tokens or estimated cost per model, role or project. `stats` and the local dashboard show both.
- **Model renames touch many files.** A new model ID means editing every role file. `tier set` changes one setting, and the role files stay the same.

## Key features

- **Tiered role swarm.** Each role has a tier: think (opus), work (sonnet) or basic (haiku).
- **One-command model changes.** `tier set` changes the model ID behind a tier and re-applies every install.
- **Safe install and uninstall.** `install --dry-run` previews changes. Files that claude-manager did not create are not overwritten without `--force`, and forced overwrites are backed up. `uninstall` reverts exactly what `install` wrote.
- **Permission policy.** Presets (Strict, Balanced, Autonomous) decide per role what workers may do without asking. Push, publish, deploy and recursive delete ask you, and secrets are always denied. Those owner checks read the command text, so unusual shell forms may slip past; Balanced (recommended) keeps shell on ask, Autonomous does not. It works through a hook in the same binary, and `uninstall` restores `settings.json` byte for byte.
- **Local analytics.** `sync` imports Claude Code transcripts into a local SQLite database. `stats` prints tokens and estimated cost by model, role, project or day.
- **Local dashboard.** A web UI over the same data, with an Agents page to manage roles and tier models. `--read-only` disables writes.
- **No network calls for analytics.** `sync`, `stats` and the dashboard do not contact the internet. The dashboard listens on 127.0.0.1 only.
- **Single binary.** `update` downloads the latest release, checks its SHA256 checksum, and replaces the binary.

### Roles and tiers

```
Role (manager, coder, ...) -> Tier (think/work/basic) -> Alias (opus/sonnet/haiku) -> Model ID
   .claude/agents/<role>.md                                  frontmatter `model:`      settings.json env ANTHROPIC_DEFAULT_*_MODEL
```

| Role | Tier | Tools |
|---|---|---|
| manager | think | Agent, Read, Grep, Glob, TaskCreate, TaskGet, TaskList, TaskUpdate, TodoWrite |
| architect | think | Read, Grep, Glob, WebSearch, WebFetch |
| researcher | basic | Read, Grep, Glob, WebSearch, WebFetch |
| coder | work | Everything except Agent |
| reviewer | work | Read, Grep, Glob, Bash |
| writer | basic | Read, Grep, Glob, Edit, Write |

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

The script picks the binary for your OS and arch, verifies it against `SHA256SUMS`, and installs it.

| Env | Default | Meaning |
|---|---|---|
| `CLAUDE_MANAGER_VERSION` | `latest` | Release to install, e.g. `0.1.0` or `v0.1.0` |
| `CLAUDE_MANAGER_INSTALL_DIR` | `~/.local/bin` | Where the binary goes. The script warns if this directory is not in `PATH`. |

To install manually, download `claude-manager-<os>-<arch>` and `SHA256SUMS` from the Releases page, then verify and install:

```bash
grep ' claude-manager-darwin-arm64$' SHA256SUMS | shasum -a 256 -c   # Linux: sha256sum -c
mkdir -p ~/.local/bin
chmod +x claude-manager-darwin-arm64 && mv claude-manager-darwin-arm64 ~/.local/bin/claude-manager
```

Hooks run a private copy at `~/.claude-manager/bin/claude-manager`, which only `install` and `update` replace, so a dev build cannot change the live hook. After upgrading to 0.6.1, run `claude-manager install` once. `doctor` warns when the hook points elsewhere.

Verify the install:

```bash
claude-manager -v        # prints the version
claude-manager doctor    # checks the claude CLI, installs and settings.json
```

## Quick start

1. Install the binary (see [Install](#install)) and run `claude-manager -v`.
2. Run `claude-manager doctor`. Fix any `FAIL` line before you continue.
3. Preview, then install the roles: `claude-manager install --dry-run`, then `claude-manager install`.
4. Start a swarm session: `claude --agent manager`.
5. Open the dashboard: `claude-manager dashboard`, then go to http://127.0.0.1:5757. It syncs on start and picks up new transcript data while it runs.

## Usage

### Role setup

```bash
claude-manager install                        # writes to ~/.claude (user scope)
claude-manager install --scope project        # writes to ./.claude instead
claude-manager install --main-agent manager   # also make manager the main session agent
claude-manager install --force                # back up and overwrite files not managed by claude-manager
claude-manager roles                          # list roles with tier, model and tools
claude-manager roles set architect fable      # pin a model to one role
claude-manager roles set architect default    # remove that override
claude-manager roles add ui-ux --tier work --tools Read,Grep,Glob,Edit,Write \
  --description "Designs UI layouts, accessibility and visual polish"
claude-manager roles rm ui-ux                 # delete a custom role, or disable a preset
claude-manager roles enable writer            # re-enable a preset disabled with roles rm
claude-manager tier                           # show the model behind each tier
claude-manager tier set think claude-opus-5-5 # full model id only; aliases are refused
claude-manager roles edit coder --tier basic  # edit a role (same result as the dashboard)
claude-manager uninstall                      # revert what install wrote (user scope)
```

`tier set` needs a full model id, because Claude Code requires one in `ANTHROPIC_DEFAULT_*_MODEL`. It refuses aliases (`opus`, `sonnet`, `haiku`, `fable`, `best`, `opusplan`, `default`, `inherit`) and ids longer than 128 characters. The change applies to new Claude Code sessions. Running sessions reload settings and may switch on their next request, so restart them to be sure.

`roles edit <name>` takes `--description`, `--tier`, `--pin <model>`, `--default`, `--tools <A,B|all>`, `--prompt-file <path>`, `--enable` and `--disable`. `--tier`, `--pin` and `--default` are mutually exclusive, and so are `--enable` and `--disable`. Preset roles only accept the model flags (`--tier`, `--pin`, `--default`) and `--enable`/`--disable`; their description, tools and prompt are fixed.

`install` and `uninstall` accept `--dry-run` to show changes without writing. `uninstall --scope project` reverts the project install. Files you edited after installing are kept and reported.

### Permission policy

```bash
claude-manager policy show                        # status, hook state and the per-role matrix
claude-manager policy apply balanced --dry-run    # preview the diff; drop --dry-run to apply
claude-manager policy apply balanced --scope project  # write .claude/settings.local.json instead
claude-manager policy apply balanced --dev-hook    # development only: allow a hook that runs from a source checkout
claude-manager policy set coder shell allow       # override one cell (allow, ask, deny or default)
claude-manager policy escalate off                # worker asks prompt you again; `on` sends them to the manager
claude-manager policy audit --since 7d            # recent hook decisions
claude-manager policy disable                     # revert the settings; `enable` turns it back on
```

Presets are `strict`, `balanced` (recommended) and `autonomous`. Each decides, per role, what workers may do without asking across nine capabilities: read, edit, test, shell, web, agents, git, push and mcp. Owner floors apply in every preset: push, publish, deploy and recursive delete need your approval (detected from the command text, a heuristic, so unusual forms may not be caught), `push` is `ask` in every preset (only you can set it to `allow`, see below), and `.env*`, keys and credentials are always denied. With escalate on, workers hand these to the manager, and only the manager's session asks you. `apply` accepts `--yes` to skip the confirmation and `--accept-edits` to also start sessions in Accept edits mode; without that flag `defaultMode` is left alone. The hook (`claude-manager hook pre-tool-use`) fails open: if it fails, Claude Code's normal prompts apply. Your own existing rules are kept. With escalate on (the default for new setups; `apply --no-escalate` starts it off), a worker's action (any subagent, including built-in agents such as general-purpose, Explore and Plan) is sent back to the manager instead of prompting you whenever its cell is Ask or Default. The worker gets a deny that tells it to stop and report. Read stays Default, so in-project reads follow Claude Code, and tools the policy does not model are unaffected. Allow and Deny cells and the secret floors do not change. A 0.4.0 policy has escalate unset: re-applying a preset (CLI or dashboard) turns it on, and `--no-escalate` or the unticked dashboard box keeps it off; after that, re-applying keeps your choice. `policy audit` also takes `--role`, `--decision` and `--limit`. Escalated actions are recorded as deny with a rule starting `escalated:`, so `--decision ask` does not list them.

The Policy page also suggests up to 5 cells that blocked work most in the last 7 days, each with the smallest safe step (deny to ask, ask to allow), with **Apply** (diff preview) or **File request**.

Request cards offer **Allow for 24 hours** (with **Revoke now**). Requests from one manager within 2 minutes are grouped with Approve all / Deny all, and you get one notification per burst. `policy show` lists temporary cells with their expiry.

Since 0.6.1: words like "push" inside a `git commit -m` message no longer count as owner-only, while a real `&& git push` or `$(…)` is still caught. Writes to the session's own Claude Code scratchpad are allowed (the secret floor still applies). Workers can never stop or message other agents (`worker:agent-control`), and a manager cannot stop a worker mid-git (`worker:unsafe-stop`).

#### Push Allow

In the Policy matrix, Push offers **Allow**, behind a confirm (`policy set <role> push allow` on the CLI). That agent may then push, publish, deploy and release on its own, for simple readable commands only; unclear commands still ask. Deleting folders (`rm -r`), secrets and claude-manager's own controls stay protected. Agents can't request it, triage never auto-allows it, and suggestions never propose it.

While any row has Push = Allow, claude-manager stops writing its push-family `permissions.ask` settings rules, because Claude Code's ask rules prompt even when a hook allows ([permissions docs](https://code.claude.com/docs/en/permissions)). Other agents then rely on the policy hook alone for push, and `doctor` warns about this. Rules you wrote yourself are never removed and still prompt.

#### Stopping Claude from a shell

Stopping Claude, claude-manager, node or bun processes from an agent shell is host control: workers are denied and managers are asked. This covers `pkill`, `killall` and `pgrep` patterns (`-f`, `-m`, regex), a kill hidden behind `xargs`, `nice`, `sudo` and similar, `kill` of the host, manager or dashboard pids or of any claude process, `kill -1` and `kill 0`. `claude purge` is host control too, including with global flags. Since 0.9.0, `pkill -f "bun run dev"` and similar pattern kills now hit the shell floor: a manager is asked, a worker is denied. `pkill`/`killall` accept only name matching and signal flags; any other selector (parent pid, user, group, session, terminal, inverted match, pid file) counts as host control. Splitting the word with quotes or a backslash (`ki''ll`) is still caught. Limits: `claude --model x purge` (a flag with a value before the subcommand) isn't caught, and indirect kills through script files aren't detected.

#### Manager authority

Managers, not you, decide their workers' permissions inside a delegation scope you set once. It is on by default and widens what managers may do on existing installs; narrow it in the Authority panel on the Policy page.

- **Scope.** The default covers read, edit, test, shell, web, mcp, git (not push) and agents. Shell, mcp and web are marked high risk.
- **Grants.** A blocked worker is told to report to its manager, who calls the `grant_worker` tool (2 h by default, 12 h max, 24 h hard cap, at most 20 active and 30 per hour) or grants before launching. The hook ignores a grant longer than the current max. A shell grant covers simple commands only: compound commands (`;`, `|`, `>`, `$`, ...) are never granted. `grant_worker` is refused while the policy is off, and grants never open `~/.claude-manager`, secrets, host control, paths outside the project, or `.git`/`.claude` protected files. Lowering the max grant time cuts longer live grants at once.
- **Worker prompts.** A worker's permission prompt is answered "ask your manager" only when a grant could clear it; otherwise it reaches you as before (see Limits). Worker questions and plan exits (AskUserQuestion / ExitPlanMode) always go to the manager.
- **What stays with you.** A `request_policy_change` inside the scope is redirected to `grant_worker`. Only permanent baseline changes (`permanent: true`) and caps outside the scope reach you.
- **Bypass.** When you run with bypass permissions, managers also decide owner-only actions (push, publish, deploy, release, `rm -r`) for simple, readable commands. Secrets and host/policy control always stay protected: no worker edits or reads claude-manager's own files (the transcript vault, audit, grants and config), even with a grant. A shell command that touches `~/.claude-manager` counts as host control, and so does one that mentions the `.claude-manager` name, even a search such as `grep -rn ".claude-manager" src`. Host control also covers resuming a session or relaunching `claude` with looser permissions (`--resume`, `--continue`, `--dangerously-skip-permissions`, `--permission-mode`, `--mcp-config`, `--plugin-dir`, `--settings`), launching Claude Code through `pnpm dlx`, `yarn dlx` or `npm exec`, and a leading `CLAUDE_CONFIG_DIR=` assignment. Workers are denied and managers are asked. Claude Code's own config is host control too: a shell command naming `.claude/settings.json`, `.claude/settings.local.json`, `managed-settings`, `.claude.json` or `.mcp.json` (even to read it, since it can hold secrets), `claude plugin` or `claude mcp` with a changing subcommand (`list`, `get` and `validate` stay allowed), and `/api/session` or `x-cm-token` (the dashboard token). Paths are normalised (`//`, `/./`, `..`) before this check. Touching a `.claude` folder itself (copy, move, link, delete, extract), `claude config set|add|remove`, and a WebFetch or MCP fetch to the local dashboard's `/api` are host control too, while plain reads (`ls`, `cat`, `grep`, `git add/status/diff`) stay normal. The Edit and Write tools also treat `.mcp.json` as protected. Workers are denied, managers are asked, and no grant lifts it. A repo folder named `claude-manager` (no leading dot) is not affected. In bypass, edits outside the project (or in `.git`, `.claude`) are asked, never silently allowed; reads keep Claude Code's normal behaviour.
- **Authority panel.** Shows the scope editor, active grants with Revoke and Revoke all, and today's counts. The grant rate-limit window resets when the host restarts.
- Workers, including a `manager`-type subagent, can never call the manager's claude-manager MCP tools.

**Limits.** Workers can still reach you through Claude Code's own prompts when:

- the hook is not running (policy off, or the hook failed, since it fails open);
- a tool is not modelled by the policy;
- the request is for protected paths or outside the project, which a grant cannot clear;
- one of your own `ask` rules in settings matches, because Claude Code still prompts after a hook allow;
- Claude Code's built-in protections apply, such as protected paths and some MCP tools that require interaction.

#### Sleep mode

While you sleep, the manager keeps working without waiting on you. It decides what it can, queues what only you may do (push, publish, deploy, recursive delete; a row whose Push is Allow is not queued for push), and writes a private report you read in the morning.

```bash
claude-manager sleep on --until 07:00 --yes   # one project (default: the current git root); --max-continues N sets extra turns (default 10)
claude-manager sleep status                   # state, counts and sessions
claude-manager sleep report [--last]          # the night report
claude-manager sleep off                      # wake up and restore settings.json
```

Requirements: the Strict or Balanced preset, escalate on, a user-scope policy and Claude Code 2.1.319 or later. `until` must be 10 minutes to 24 hours ahead. The dashboard has the same switch on the Policy page and ends sleep at the wake time; without a dashboard, run `sleep off`.

While sleep is on, `permissions.denyInsteadOfPrompting` is set in `~/.claude/settings.json`, so every Claude Code session on the machine gets a denial instead of a permission prompt, not only the sleep project. A Stop hook keeps the manager working for up to N extra turns per session, and its messages are stored in `~/.claude-manager/sleep/` (last 5 nights, never in the database or audit log).

Limits. The manager only delegates, so how much work is done overnight depends on what the workers' permissions allow. Prompts that can still hang a session: workspace trust for a folder not trusted before, MCP re-authentication, usage-limit waits, and the machine going to sleep.

Sleep never loosens a main-session rule you set yourself. Your deny and ask overrides on main stay, and running tests is not loosened either. The manager may edit and commit in the project. An edited build script, test or git hook could still run commands indirectly, so review the night's commits when you wake. A worker started as its own `claude` process inside the project counts as a main session. Only the 5 most recent sleeps' reports are kept.

### Managers

A manager is a long-lived Claude Code session that plans and delegates to workers. A background host daemon owns these sessions, so the terminal, the dashboard and your phone are all clients of the same session. The dashboard starts the host on demand, or run `claude-manager host start|stop|status` yourself.

Quick start:

```bash
claude-manager run "fix the failing tests"   # start a manager in this project and chat in the terminal
claude-manager run --attach <id>             # reattach to a running manager
```

Or open the **Managers** page in the dashboard, start a manager (one is pinned per project), and chat there. Ctrl-C interrupts the turn, and pressing it twice detaches while the manager keeps running. Approvals and questions appear in the terminal (y/N), in the session chat and in the **Needs you** inbox; the first answer from any device wins. Managers file policy changes with the `request_policy_change` MCP tool, and you approve or deny them in the inbox. Other live sessions offer **Continue here**, which resumes when safe and forks otherwise. A private transcript vault restores a session before a resume if Claude Code removed its file, and the policy hook denies a terminal `claude --resume` into a session the host owns.

Phone access:

1. Run `claude-manager dashboard --host 0.0.0.0` (or set `dashboardHost`), on a trusted network or VPN.
2. Run `claude-manager devices pair` and enter the 8-character code on the phone. It is valid 10 minutes and works once.
3. Revoke with `claude-manager devices revoke <id>` (or `--all`). The device's live sockets close within a second.

Loopback needs no pairing. If you reach the dashboard through a VPN or proxy name, add it to `allowedHosts` and `allowedOrigins`. TLS is not built in, so use your VPN or a reverse proxy.

- If you put the dashboard behind a reverse proxy on the same machine, don't let the proxy rewrite the Host header to 127.0.0.1. Requests with proxy headers are never treated as loopback.
- The manager chat always shows your own messages, read from Claude Code's transcript. `storePromptText` only controls what the analytics database keeps.

#### Smart routing and budgets

A built-in mod, `cm-smart` (a Claude Code plugin loaded only into manager sessions the host starts), makes managers cheaper without watching them. It registers no permission hooks.

- **Routing.** Explore runs on the basic tier (haiku) and general-purpose on the work tier (sonnet), unless the Agent call names a model. `smart.routing` is `auto` (default), `saver` (also refuses upgrades) or `off`.
- **Plan guard.** Entering plan mode used to switch a haiku manager to Sonnet (about $0.12 against $0.0027 for one turn). Plan turns are now pinned to the manager's model (`smart.planGuard`).
- **Model picker.** Haiku, Sonnet, Opus or the role default (the manager role's own tier, so a coder manager runs on the work tier), each with a cost hint. Chat managers switch at once. Terminal-mode managers switch within a few seconds while the mod and plan guard are active, otherwise on restart; the TUI status line keeps showing the start model. The picker wins over `/model` typed in the TUI. The default stays Opus.
- **Budgets.** $20/day for all managers together by default, plus optional weekly (the 7 local days ending today) and per-manager limits. Only manager sessions count (ids in `host/state.json` plus ids with their own `budget.perManager` limit), including their workers and subagents. Your own interactive Claude sessions never count, unpriced requests count as $0, and the day starts at local midnight. A forgotten manager without its own limit drops out of the totals. At 80% you get a warning and saver routing. At 100% the manager pauses once it is quiet (no open turn, running workers or agents, or pending approvals), so background work is not cut. At 150% the turn is interrupted at once. **+$5 today** adds to the limit until midnight. A budget pause is never auto-resumed, and your answer to a paused manager's policy request is delivered as exactly one turn. Chat managers also get `--max-budget-usd` as a backstop; if it ends a turn, the manager stops and the next message restarts it with a fresh cap. Terminal managers get prompts dropped by the mod. Spend is a list-price estimate from transcripts.
- **Enforcement needs the dashboard.** The dashboard pushes spend to the host about every 5 s. With it closed, the last pushed state applies only for the rest of that day; a pause from yesterday never blocks today. A terminal manager's pause may wait for the next push. Limit: `/clear` in a terminal-mode manager starts a new Claude session that claude-manager does not track, so its spend drops out of the budget.
- **Chips.** A budget bar on Managers and in sessions, a "ran on Sonnet · $0.08" chip when a turn used another model, and a 5-hour rate-limit chip. The Budget page is `#/managers/budget`.
- **`/cm`** inside a manager session shows spend, budget, model and routing at no token cost.

```bash
claude-manager budget                                   # today and this week against the limits
claude-manager budget set --daily 30 --weekly 150       # global limits; --manager <id> for one manager; --off/--on
claude-manager budget add                               # +$5 on today's limit, until midnight
```

#### Permission triage

A haiku pre-screen of the manager's own permission prompts (about $0.00025 per prompt, `smart.triage.dailyCap` 200 per day). It **starts in shadow mode**: it only shows "Triage: looks safe/ask" on the card. You can switch to `auto` after 50+ decisions with 95%+ agreement with you. Auto only allows reads, project edits, tests and simple shell. It never allows owner-only actions, secrets, cells you set to `ask`, web, mcp, agents or git, and never acts while you are asleep. Everything else goes to you. It never pre-screens worker prompts or over-long or masked input, and auto mode re-checks its proof itself, so editing the config cannot switch it on. Shadow stats reset when the host restarts, and after a restart `auto` acts as shadow until 50 new answered decisions rebuild its proof (the host log notes this once a day). Triage spend is not counted in the budget (about $0.05/day at the cap).

```bash
claude-manager triage                   # mode, daily cap and shadow stats
claude-manager triage mode auto --yes   # refused until the shadow stats qualify
claude-manager triage mode off          # or shadow
```

Settings in `config.json`:

| Field | Default | Meaning |
|---|---|---|
| `smart.routing` | `auto` | Subagent routing: `auto`, `saver` or `off`. |
| `smart.planGuard` | `true` | Pin plan-mode turns to the manager's model. |
| `smart.budget.enabled` | `true` | Enforce spend limits. |
| `smart.budget.dailyUsd` | `20` | Daily limit for all managers together, in USD. |
| `smart.budget.weeklyUsd` | none | Optional limit over the 7 local days ending today. |
| `smart.budget.perManager` | none | Per-manager `dailyUsd` / `weeklyUsd`. |
| `smart.budgetOverride` | `{ date: "", extraUsd: 0 }` | The "+$5 today" stack: local date and extra USD. Set by the button or `budget add`; resets at midnight. |
| `smart.triage.mode` | `shadow` | `off`, `shadow` or `auto`. |
| `smart.triage.dailyCap` | `200` | Triage calls per day (1-2000). |
| `hostMaxManagers` | `4` | Managers the host runs at once (1-16). |
| `hostIdleSuspendMin` | `30` | Minutes idle before a manager is suspended. |
| `approvalTimeoutMin` | `60` | Minutes an approval waits before it is denied. `0` waits forever. |
| `crashMaxResumes` | `3` | Automatic resumes after crashes within `crashWindowMin`. |
| `crashWindowMin` | `10` | Window for counting crashes, in minutes. |
| `dashboardHost` | `127.0.0.1` | Address `dashboard` binds to. `--host` overrides it. |
| `allowedHosts` | none | Extra Host header names to accept (VPN, proxy). |
| `allowedOrigins` | none | Extra `http(s)://` origins to accept. |
| `notifyCommand` | none | Command as an argv array (no shell). Runs on approvals, requests, crashes and turn end when no client is watching. |
| `brainMirrorToAutoMemory` | `true` | Also write a short brain summary into Claude Code's auto memory for the project (`claude_manager_brain.md` plus one MEMORY.md index line). |
| `brainCheckpointMinIntervalMin` | `10` | Minimum minutes between automatic brain checkpoints after turns. |
| `terminalInput` | `loopback` | Who may type in a terminal-mode manager: `loopback` (local browser only) or `paired` (paired phones too). |

#### Terminal mode

A manager can run as the real interactive Claude Code TUI inside the host (a PTY) instead of the chat view.

```bash
claude-manager attach <id> [--switch] [--take]   # --switch changes the mode first; --take takes the keyboard
```

- Switch from the session menu (**Switch to terminal** / **Switch to chat**) or with `attach --switch`. Pending approvals are denied and the manager restarts in the other mode.
- `attach` puts your terminal in raw mode and follows resizes. **Ctrl-]** detaches and the manager keeps running. `attach` is owner-only for agents.
- The dashboard shows a live terminal (xterm.js, loaded only on that view). **Take keyboard** gives one holder at a time. Each local browser tab is its own holder; a paired phone is one holder for all its tabs.
- Paired phones can watch but not type unless `terminalInput` is `paired`. The default is `loopback` because the TUI's `!` bash mode makes typing equal to a shell. Read-only dashboards are view-only.
- Permission prompts in the TUI are relayed to **Needs you**, and the first answer wins (Needs you, the phone or the TUI). A prompt only waiting in the TUI shows "Waiting in terminal" with **Open terminal**.
- Terminal-mode managers start in the `default` permission mode, so prompts are not skipped.
- Messages while busy: chat messages sent to a terminal-mode manager are held while someone holds the keyboard or a prompt is waiting, then delivered once the keyboard is released or the turn ends. A holder that has not typed for one idle window (`hostIdleSuspendMin`) no longer holds messages back. A message starting with `!` is sent as text, not as a bash command.
- Keyboard release: the keyboard is released automatically when the holder's device disconnects, or for a local browser, when the holding tab closes.
- Mode switch while working: switching mode while the manager is working asks first. **Switch anyway** restarts it and adds a note to check the last step.
- `terminalInput` and proxies: on a loopback bind behind a local proxy (for example `tailscale serve` or `ssh -L`), every request counts as loopback, so `terminalInput: "loopback"` does not stop a proxied phone from typing. Bind to a LAN or VPN address and pair devices if you want the setting to apply.
- Limits: the PTY write path works around a Bun 1.4.2 drain issue, and a crash shows one-tap Resume (no automatic resume).

#### Project brain

Each project has a small memory at `~/.claude-manager/brain/<key>/brain.md`, so a lost or compacted session does not lose the plan. It has eight sections: goal, current state, decisions, roadmap, open tasks, conventions, don'ts and risks.

- New and resumed managers get a summary of up to 6,000 characters, through the SessionStart hook or prepended to the first turn.
- A cheap haiku pass (at most $0.05 per run) updates it after a turn that changed something (rate-limited), at 80% context, on compaction, at exit and at session end. A manager's own `BRAIN-UPDATE` block applies without a model call.
- Pinned items cannot be changed by models, and models can only add decisions. Every change goes into history with Undo, and secret-looking text is rejected.
- `brainMirrorToAutoMemory` optionally mirrors the brain into Claude Code's auto memory. It honours `storePromptText: false`.
- The dashboard has a Brain page, a Brain tab in the session rail, **Checkpoint now** and a context meter. The health strip offers "Start a new manager with the project brain", which hands over the open tasks and recent messages.
- `claude-manager install` also installs the SessionStart, PreCompact, Stop and SessionEnd hooks. `uninstall` restores settings byte for byte.

#### Automatic resume

After a mid-turn crash, a pinned manager resumes on its own after 10 s, then 60 s, then 5 min. The 4th crash in the window is a crash loop and stops it. It never resumes during an unsafe git or owner-only step. The health strip shows a countdown and **Resume now**.

#### Controlling workers

The manager can stop and message its workers (`TaskStop`, `SendMessage` and the `list_workers` tool). Pause means stop and note it, resume means SendMessage, and it never stops a worker that is running git. Workers can never stop, pause or message other agents or the manager (policy floor `worker:agent-control`, not overridable).

```bash
claude-manager workers [<manager>] [--json]                  # list workers
claude-manager workers stop|pause|resume <manager> <task> [--force]
claude-manager workers stop <manager> --all --yes
```

The Workers rail in the dashboard has the same actions: Pause, Resume, Stop, Force stop and Stop all (both confirm). The API is `/api/managers/:id/workers*`. Every action is audited. Claude Code has no real pause, so a pause is a stop that keeps the transcript, and resume continues it. A manager cannot stop a worker in the middle of a git or owner-only command (`worker:unsafe-stop`).

Terminal-mode managers use the same controls. Subagent start and stop hooks keep a ledger, and stop and pause use a "drain": the stopped worker's next tool call is denied with "end now with a short report". Terminal-mode worker stops use the same timeout and retry as chat mode.

In chat mode (verified against Claude Code 2.1.332), a stop is confirmed by the worker's own task event, not by the acknowledgement, which is always "success". A worker revived with SendMessage reopens. Resume continues the same worker with SendMessage when it is still in the same process, otherwise it starts a new one with the transcript (SendMessage across a restart is not used). Stopped workers survive host restarts.

Requires Claude Code 2.1.332 or newer (the tested version). Limits: no built-in TLS; QR pairing and Take over are not available.

### Analytics

```bash
claude-manager sync                                       # import new transcript lines into the local DB
claude-manager stats                                      # by model, last 30 days
claude-manager stats --by role --since 7d
claude-manager stats --by day --since 2026-11-01 --project my-app --json
claude-manager dashboard                                  # http://127.0.0.1:5757
claude-manager dashboard --port 8080
claude-manager dashboard --read-only                      # disable all writes (UI hides controls, API returns 403)
```

- `stats --by` takes `model`, `role`, `project` or `day` (default `model`).
- `--since` takes `7d`, `24h` or a date (default `30d`). `--limit` caps rows (default 20).
- `--project` matches projects whose path contains the text.
- `stats` syncs first, so a separate `sync` is optional.

### Projects and sessions

```bash
claude-manager projects list                  # projects with usage, hidden ones left out
claude-manager projects list --hidden         # the hidden list
claude-manager projects hide ~/old-work /tmp  # hide a project and everything under it
claude-manager projects unhide ~/old-work     # show it again (a path under a hidden parent stays hidden)
claude-manager sessions list --archived       # archived sessions; drop --archived for the active ones
claude-manager sessions archive <id...>       # hide sessions from the dashboard (reversible)
claude-manager sessions unarchive <id...>
claude-manager sessions forget <id...> --yes  # delete archived sessions from the database; transcripts are kept
```

Hiding and archiving change only what the dashboard lists. `sessions forget` is permanent and needs `--yes` when not on a terminal. See [Privacy](#usage-analytics-and-privacy).

### Maintenance

```bash
claude-manager doctor                 # health checks; exits 1 if any check fails
claude-manager update --check         # is a newer release available?
claude-manager update                 # download, verify SHA256, replace the binary
claude-manager help stats             # show the options for one command
```

`claude-manager <command> --help` shows the same options.

## Dashboard

Start it with `claude-manager dashboard`. It serves a single page app with these views. Analytics pages are for reading. The write actions are hiding projects, archiving or deleting sessions, and changing Agents, Policy or Claude settings; start with `--read-only` to turn all of these off.

- **Overview** (`#/`): four KPI cards (estimated cost, requests, sessions, cache hit rate), each with its change against the previous window of the same length when there is one (not for `all`). It also shows daily cost stacked by model family, top projects, top sessions, and cost by tier. A read-only "Leftover processes" card flags claude-manager dashboards whose parent process is gone, headless Chrome left over from automation, and orphaned bun processes. Each entry shows its memory use and a `kill <pid>` hint. Dashboards that still have a parent are listed separately under "Other dashboards".
- **Sessions** (`#/sessions`): every session with status, model, role, agents, requests, tokens, cache hit rate, cost, started, duration and last active (with an absolute date underneath). Facet filters cover project, model, role and status. Sessions are grouped by day (Today, Yesterday, then dates, newest first), and phones get a compact layout.
  - **Archive**: select sessions and archive them, with Undo. The Archived (N) view lists them, and new activity brings a session back. Sessions with 0 requests are archived automatically while `archiveEmptySessions` is on (the default; there is a checkbox for it). Unarchive does not apply to those "Empty" rows while it is on.
  - **Delete permanently**: in the Archived view, this removes the selected sessions from claude-manager's database, and sync does not import them again. Claude Code transcripts are not touched, so `claude --resume` still works. It cannot be undone. Empty sessions that were active in the last 15 minutes are refused. See [Privacy](#usage-analytics-and-privacy).
- **Projects** (`#/projects`): usage per project, with the full working directory (`~`-relative) under each name and a copy button. A Tree | List switch picks the view. Tree is the default: folder chains are compacted, each folder shows totals, arrow keys move between rows, and search opens the folders that contain a match. Temporary directories are hidden behind "Show temporary (N)". Rows carry a Kind (Project, Worktree, Temp dir, Home or Other), and a row opens Sessions filtered to that project.
  - **Hide**: select one project, several, or a whole folder and hide them. They leave this page only, and their data is kept. An Undo notice follows, and the Hidden (N) view lets you unhide them and shows "Hidden via", the entry that hides each project. Hiding is by path prefix, so a folder entry also hides projects added under it later. The dialog lists any extra projects that a parent or `~` entry would hide. Hiding your home folder needs an explicit "I understand", and `/` is refused. Invalid hand-edited entries in `hiddenProjects` are ignored, and "Clean up" removes them.
- **Roles** (`#/roles`): usage per role and model in one table. A switch picks By role, By model or By tier, and each role links to the Agents page.
- **Agents** (`#/agents`): every agent (preset, custom and external), grouped by level, with its prompt, tools, install files and state, 30-day usage and warnings. A hierarchy panel shows You, the main agent and the Think, Work and Basic tier cards with model, price per MTok and 30-day cost. From here you can create, edit, delete, disable and enable managed agents, and change the model behind a tier. The tier picker shows prices and a 30-day cost estimate, and warns about the affected agents and cross-family changes. Writes need a per-process token and a same-origin request. Every save backs up `config.json` and rolls back if applying fails. Changes apply to new Claude Code sessions. Running sessions reload settings and may switch on their next request, so restart them to be sure.
- **Permission policy** (`#/policy`, linked from Agents): pick a preset and scope, review the diff, then confirm. A per-role matrix editor changes single cells (edited cells are marked), and the owner floors are shown read-only. An Escalation switch sends worker asks to the manager. When the dashboard runs from source, a banner explains that applying needs the installed binary and the apply controls are disabled; set `CLAUDE_MANAGER_DEV_POLICY=1` to enable them for development. A "Set up policy" banner on Overview, Agents and agent detail stays until a policy is enforced. Agents also gets an "Effective permission" column on wide screens, and agent detail has a Permissions panel. A Sleep panel here turns sleep on and off, and a "While you slept" banner on Overview, Agents and Policy summarizes the night.
- **Policy audit** (`#/policy/audit`): every allow, ask and deny the hook decided, with filters.
- **Managers** (`#/managers`): start and chat with managers, see status, health, workers and cost, and open the **Needs you** inbox. A switch inside shows Live sessions with **Continue here**.
- **Brain** (`#/managers/brain/<key>`): the project brain with inline edit, pins, history with Undo and a weekly cost line.
- **Live** (`#/live`): sessions active in the last 15 minutes, with a context bar and estimated context left (OK, warning or critical). It refreshes when new data is synced.
- **Claude** (`#/claude`): what Claude Code loads on this machine and in each project, and where each item comes from. See [Claude page](#claude-page).
- **Machine** (`#/machine`): what this computer is doing and what Claude Code and claude-manager keep on disk. See [Machine page](#machine-page).
- **Session detail** (`#/sessions/<id>`): one session with cost, requests, tokens and context. A summary row lists the models, tools used and cost by role. Tabs hold the Requests table (agent, model, tools, stop reason, context, tokens, cost, with Agent, Model, Stop and Tool filters), a searchable, paginated Agents table, and the Prompts timeline. With `storePromptText` set to `false`, no prompt text is stored.

Colours carry meaning. Opus is blue, sonnet is orange, haiku is teal and fable is plum. Each role has its own colour and icon: preset roles are solid badges, while custom roles (person icon) and external agents such as `general-purpose`, `Explore` or `fork` (bot icon) are outlined. The Kind column in By role says which is which (preset, custom or external). Status, cache hit rate, context level and stop reason have colours too.

A request is **rerouted** when the model that answered is not the model that was asked for, usually because a gateway behind `ANTHROPIC_BASE_URL` remaps models. Rerouted requests are flagged with a warning badge in the session's request table (with a Rerouted filter), a chip in the session header, a marker beside the model on Sessions, a Rerouted column on Roles, and a count under the Requests card on Overview. Hover any of them for the requested and served models. See [Troubleshooting](#troubleshooting).

The tables share one toolkit:

- **Search** over titles, ids and projects (Sessions and Live), roles and models (Roles), or models, agents, tools and stop reasons (session requests). Press `/` to focus the search box.
- **Facet filters** list their values with counts.
- **Group by** shows a subtotal per group. Sessions group by project, model family or status.
- **View** menu: show or hide columns and choose compact or comfortable row density. These two settings are stored in your browser, not in the URL.
- **Pagination** with 25, 50 or 100 rows per page.
- **Sorting** by clicking a column header.

The range picker sets the time window for each page: `24h`, `7d`, `30d` (default), `90d` or `all`. The picker is disabled on Live and session detail, which do not filter by time.

Page state lives in the URL hash, so a reload or a shared link keeps the same view: range, search, filters, group, sort, page and page size. Default values are left out of the URL.

| Overview, dark | Overview, light |
|---|---|
| ![Overview page in dark theme](README_ASSETS/overview-dark.png) | ![Overview page in light theme](README_ASSETS/overview-light.png) |
| **Sessions, dark** | **Sessions with the Role filter open** |
| ![Sessions page in dark theme](README_ASSETS/sessions-dark.png) | ![Sessions page with the Role facet open](README_ASSETS/sessions-filter.png) |
| **Roles, grouped by role** | **Live** |
| ![Roles page grouped by role, with rerouted requests](README_ASSETS/roles.png) | ![Live page showing context use per session](README_ASSETS/live.png) |
| **Session detail** | **Sessions, mobile** |
| ![Session detail page in dark theme](README_ASSETS/session-detail.png) | ![Sessions page on a phone-sized screen](README_ASSETS/sessions-mobile.png) |
| **Agents, hierarchy and agent list** | |
| ![Agents page with the tier hierarchy and agent list](README_ASSETS/agents.png) | |

The screenshots use generated demo data.

### Claude page

`#/claude` shows what Claude Code loads and where each item comes from. Pick a project, or "All projects (user)". Seven tabs:

- **Settings.** The effective value of every key with its source (Managed, Local, Project, User or claude-manager) and what it overrides. A safe allowlist is editable in one tap (`model`, `effortLevel`, `outputStyle`, `language`, `alwaysThinkingEnabled`, `spinnerTipsEnabled`, `autoMemoryEnabled`, `respectGitignore`, `prefersReducedMotion`, `cleanupPeriodDays`), saved to Local, Project (with a "shared" warning) or User. Keys set by managed settings or by claude-manager are locked. A read-only Raw view shows masked JSON. The merged view is an approximation; `/status` is authoritative.
- **Skills.** User, project and plugin skills, with an on/off switch (`skillOverrides`). User and project skills can be edited, and **New skill** creates one from a template.
- **Plugins.** Installed plugins (enable, disable, update, uninstall; uninstall keeps data), **Update marketplace**, and plugins available from known marketplaces (install), through the official `claude plugin` CLI. Plugins that need an install command are refused ("install it from a terminal"), and the built-in cm-smart mod can't be disabled. Run `/reload-plugins` in a running session, or start a new one.
- **Commands.** List and view. User and project commands can be edited, and **New command** creates one from a template.
- **MCP.** Servers per scope with masked env and headers. Project `.mcp.json` servers can be approved or rejected. User and local servers are read-only; toggle them with `/mcp`.
- **Hooks.** Configured hooks with their source. claude-manager's own hooks are badged and can't be removed; others can be removed after a confirm. Plugin and frontmatter hooks are not listed yet.
- **CLAUDE.md.** Files in load order (managed, user, ancestors, local, rules, imports, auto memory) with lines and size. `~/.claude/CLAUDE.md`, `./CLAUDE.md`, `./.claude/CLAUDE.md` and `./CLAUDE.local.md` are editable with conflict protection. Files that look like they hold a secret are view-only.

Phase 2 (0.9.0) adds:
- **Write-only env values** on the Settings tab. A new value is never shown back. Names that run code or redirect config are refused: shell and loader hooks (`PATH`, `BASH_ENV`, `NODE_OPTIONS`, `LD_*`, `DYLD_*`), `GIT_*`, TLS off (`NODE_TLS_REJECT_UNAUTHORIZED`), language option vars (`PYTHONPATH`, `RUBYOPT` and similar) and `npm_config_*`. Redirect (`*_BASE_URL`, `*_PROXY`), provider switches (`CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`), custom headers, CA and telemetry-endpoint names need a confirm. Loader paths (`NODE_PATH`, `PYTHONHOME`), password helpers (`SSH_ASKPASS`, `SUDO_ASKPASS`) and `TMPDIR` are refused. Secrets go in Local or User, not the shared project file. Remove works on the file that holds the value.
- **Plugin update and marketplace update**, through the CLI with the same safety as install.
- **Edit user and project skills, commands and rules**, and create a new skill or command from a template.
- Not yet: MCP add/remove, health checks and marketplace add/remove.

Secret values (tokens, keys, passwords, env and header values, webhook URLs, `--token=`-style flags, private key blocks and common provider tokens) are masked on the server and never sent to the browser; there is no reveal. Long hex in docs is shown only when it is clearly a hash. Under `~/.claude`, only Markdown files are read for the CLAUDE.md, skills and commands views, and agent shell commands that write anywhere under `~/.claude` or call the local dashboard's `/api` count as host control.

Writes:
- Every write changes one key or one file, with conflict protection ("Changed on disk", then Reload) and an atomic write that keeps file modes. Settings files that use CRLF keep it.
- Settings and CLAUDE.md edits back up the previous file to `~/.claude-manager/backups/`, newest 20 per file, each with a `.source` note naming the file it came from. Creating a new CLAUDE.md has nothing to back up.
- Plugin actions go through the `claude plugin` CLI, which writes `enabledPlugins` itself. Uninstall keeps plugin data. The MCP approve/reject moves one server name between two lists.
- `~/.claude.json` is never written. Read-only mode and device auth apply.
- Unset allowlisted keys show "not set" and can be set. Saving a value that comes from another scope says "Nothing changed".

Links and imports:
- Links pointing outside the project and `~/.claude` are view-blocked and write-refused ("this file is a link to somewhere else; edit it in your editor"). The Settings tab reads and writes user-scope `~/.claude/settings.json` directly, so a link into your dotfiles still works there, and the same exemption applies to `~/.claude/CLAUDE.md`.
- Skills, commands or rules symlinked from outside `~/.claude` (for example into a dotfiles repo) are listed as outside, without a description, and can't be opened here. Only `~/.claude/settings.json`, `settings.local.json` and `CLAUDE.md` links into your home folder are followed.
- CLAUDE.md `@imports` are followed only inside the project and `~/.claude`. Imports of secret-looking or dot files are never read or shown, though Claude Code itself may still load them. Settings and config files (`settings*.json`, `.claude.json`, `.mcp.json`) are never served through imports, and plugin install paths outside the plugins folder are ignored.

Plugins:
- Plugin rows from another project are shown read-only under "All projects"; changes run in the plugin's own project.
- Installs show "Installing…", and other Claude settings saves wait until they finish.
- Claude Code before 2.1.268 shows "Needs Claude Code 2.1.268 or newer".
- The built-in cm-smart mod can't be changed here.

Known limits: extracting an archive in place without naming `.claude` isn't detected by the shell policy floor.

### Machine page

`#/machine` shows how loaded this computer is and what Claude Code and claude-manager keep on it. Windows isn't supported.

- **Now.** Live RAM, memory pressure, swap, load and free disk per volume. Values that can't be read show "—".
- **Processes.** Grouped as claude-manager, Managers, Your sessions (never stopped from here), Leftovers and Zombies. Only leftovers whose owner is clear get **Stop** (and **Stop all**): a host that isn't the live one and has no children, an orphaned MCP server, a leftover from an exited manager, a claude detached to init (with a scheduled-job warning), and an orphaned headless Chrome or bun process. Stopping sends SIGTERM, then SIGKILL after 3 s only if it is still the same process.
- **Disk use.** Per area and per project. The scan runs in the background, is kept until you rescan, and refreshes after cleanups. node and bun cache sizes aren't measured (a hint row shows the commands), and the temp dir and scratchpads aren't cleaned.
- **Cleanups.** One tap each for transcripts, file history, shell snapshots, debug logs, legacy dirs, plans, paste cache, session env, superseded plugin versions, forgotten vault copies and claude-manager leftovers.
  - Everything goes to a trash you can restore from for 7 days (fixed). Space is freed when the trash empties, or right away with **Empty trash**.
  - Cleanups follow Claude Code's `cleanupPeriodDays`: the largest across scopes, or the managed value. They are blocked when a settings file doesn't parse.
  - They never touch active or recent (24 h) sessions, `memory/`, `backups/`, history or credentials.
  - Restored files keep their content and get a fresh date, so Claude Code's own sweep doesn't remove them again. A batch interrupted by a crash or a full disk is still restorable.
  - A cleanup is refused when the trash would be on another disk.

Writes need the dashboard token and are off in `--read-only` mode.

## Usage analytics and privacy

- `sync` reads `~/.claude/projects/**/*.jsonl` (or `$CLAUDE_CONFIG_DIR/projects`) incrementally, reading only new bytes, into `~/.claude-manager/data.db`.
- `sync`, `stats` and `dashboard` make no network requests. Only `install.sh`, `update` and `update --check` contact GitHub.
- Prompt text is stored locally by default. Set `storePromptText` to `false` to keep metadata only.
- The dashboard listens on 127.0.0.1 only. Its `/api` routes reject any request whose Host header is not `127.0.0.1:<port>` or `localhost:<port>`. Its writes are agent, tier and policy changes, hiding projects, and archiving or deleting sessions (`--read-only` turns them all off). They need a per-process token, and they go to `config.json`, `data.db` (session archive and delete only) and your Claude Code agent files and `settings.json`. The Claude page can also write Claude Code settings files and CLAUDE.md, and run `claude plugin`.
- Deleting a session (`sessions forget`, or Delete permanently in the dashboard) only removes it from `~/.claude-manager/data.db` and keeps sync from importing it again. Claude Code transcripts are never touched, and the policy audit log is kept.
- The permission policy audit (`~/.claude-manager/policy-audit.jsonl`, then `data.db`) stores the time, session and agent ids, role, tool name, capability, decision and rule. It does not store tool inputs, paths or commands. Rows are kept 30 days or up to 200,000 rows, and the file rotates at 5 MiB.
- Costs are estimates at public API list prices, priced by the model that served each request. They are not your bill, and subscription plans are not billed this way.
- Prices come from built-in defaults, then Claude Code's local price cache, then `~/.claude-manager/pricing.json`. The last source wins for each model ID. Costs are recomputed when prices change.
- Background calls that Claude Code does not write to transcripts (for example, title generation) are not counted.
- Remaining context is an estimate. Transcripts do not record the context window, so it is inferred from the model ID.

## Configuration

Environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `CLAUDE_MANAGER_HOME` | `~/.claude-manager` | State directory: `data.db`, `config.json`, `pricing.json`, backups |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | Claude Code config directory. Transcripts are read from its `projects` folder, and user-scope installs go here. |
| `CLAUDE_MANAGER_DEBUG` | unset | Print stack traces for unexpected errors |

`~/.claude-manager/config.json` holds your settings. The CLI also writes tier, role and install state to this file.

| Field | Default | Meaning |
|---|---|---|
| `storePromptText` | `true` | Store prompt text in `data.db`. `false` keeps metadata only. |
| `dashboardPort` | `5757` | Port for `dashboard`. `--port` overrides it. |
| `hiddenProjects` | none | Absolute project paths hidden from the Projects page. Each entry also hides everything under it. Managed with `projects hide` and `unhide`. |
| `archiveEmptySessions` | `true` | Treat sessions with 0 requests as archived. |

`pricing.json` maps a model ID to rates in USD per million tokens, in the same shape as Claude Code's price cache:

```json
{
  "claude-sonnet-5-5": {
    "inputTokens": 2, "outputTokens": 10,
    "promptCacheWriteTokens": 2.5, "promptCacheWrite1hTokens": 4, "promptCacheReadTokens": 0.1
  }
}
```

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `claude-manager: command not found` | The install directory is not in `PATH`. `install.sh` prints `warning: <dir> is not in PATH`. | Add `export PATH="$HOME/.local/bin:$PATH"` to your shell profile, then open a new shell. |
| `error: port 5757 is in use; try --port <n>` | Another process holds the port, often a running dashboard. | Stop the other process, run `claude-manager dashboard --port <n>`, or set `dashboardPort` in `config.json`. |
| Empty dashboard, or `stats` prints `no requests since ...` | No transcripts were found. `sync` reports `scanned 0 transcripts`. | Claude Code writes transcripts to `~/.claude/projects`, or to `$CLAUDE_CONFIG_DIR/projects` if that variable is set. Set it to the directory Claude Code uses, then run `claude-manager sync`. |
| Costs differ from your bill | Costs are estimates at API list prices. Subscription plans are not billed this way, and background calls are not in transcripts. | Expected. See [Usage analytics and privacy](#usage-analytics-and-privacy). |
| `warning: no rates for <model> (cost shown as 0)` | The model has no rates in the built-in table, Claude Code's cache, or `pricing.json`. | Add the model ID to `~/.claude-manager/pricing.json`, then run `claude-manager sync`. |
| `update` fails with `self-update is not supported on Windows` | Self-update is not built for the Windows binary. | Download the new `.exe` from the Releases page. |
| A role runs on a different model than its tier (for example `coder` on Opus), or the dashboard marks requests as rerouted | The role file requests the right model, but something overrides it. `claude-manager doctor` flags the usual causes: `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`, `ANTHROPIC_BASE_URL` (a gateway can serve another model than the one requested), a project `.claude/agents/<role>.md` that shadows the installed role, or unmapped `ANTHROPIC_DEFAULT_*_MODEL` aliases. Built-in agents (`general-purpose`, `fork`, `Explore`) and any call that omits a role inherit the main conversation model. | Fix what `doctor` reports (unset the variable, remove the shadow file, or re-run `install`). To pin a built-in agent, define a same-named agent with a `model:`. |
| A manager is paused by the budget | Its spend reached 100% of a daily or weekly limit. A budget pause is never auto-resumed. | Tap **+$5 today** (or `claude-manager budget add`), or raise the limit with `claude-manager budget set --daily <usd>`. |
| `doctor` exits 1 | A check printed `FAIL`. `claude CLI not found in PATH` means Claude Code is missing or not on `PATH`. `cannot parse <path> (Claude Code requires strict JSON)` means `settings.json` is invalid. | Install Claude Code or fix `PATH`, or fix the JSON in the named file. `warn` lines do not change the exit code. |
| The dashboard says `config.json` is invalid (API error 500) | `~/.claude-manager/config.json` is not valid JSON. | Fix the JSON, or restore a copy from `~/.claude-manager/backups/` (the last 20 are kept). |
| Saving in the dashboard fails with 409 (agent file edited by hand) | An installed agent file was changed after claude-manager wrote it. The dashboard will not overwrite it. | Run `claude-manager install --force`. It overwrites the file and keeps a backup. |
| Workers still ask for every tool | No policy is applied, the hook was removed or edited, or the policy snapshot is stale. | Run `claude-manager doctor` and check whether the policy is enforced and whether the hook was edited. Then run `claude-manager policy apply balanced`. |
| `doctor` says the policy hook points at a moved binary | The hook in `settings.json` still holds the old binary path. | Re-run `claude-manager policy apply <preset>` to rewrite it. |
| A worker says it was blocked and must report to the manager | Escalate is on, so the worker's ask was turned into a deny. | Expected. The manager asks you once. To get worker prompts instead, run `claude-manager policy escalate off`. |
| A built-in agent (general-purpose, Explore) is blocked and reports to the manager | Expected with escalate on: its Ask or Default cell was sent to the manager. | Give the role the right in the matrix or the unknown row, or run `claude-manager policy escalate off`. |
| `another claude-manager process is changing config (pid N); try again` | Another claude-manager command or dashboard write holds `~/.claude-manager/config.lock`. | Wait and retry. If no such process is running, check `pid N`. A lock from a dead process is cleared automatically. See the config lock limits below. |
| A project disappeared from the Projects page | It is hidden. Hiding works by path prefix, so a hidden parent folder also hides projects under it. | Open Hidden (N) on the Projects page, which shows "Hidden via" for each entry, or run `claude-manager projects list --hidden`. Unhide it there, or with `claude-manager projects unhide <path>`. |
| Delete permanently is refused (409) | The session is not archived, or it is an empty session that was active in the last 15 minutes, so it may still be starting. | Archive it first. For a live empty session, archive it by hand, or wait until it has been idle for 15 minutes. |
| The Leftover processes card lists my second dashboard | Expected. Any other `claude-manager dashboard` process is shown. | If its terminal is still open, it is listed under "Other dashboards", not counted as a leftover. Stop it from that terminal. |
| `Permission denied` when running a manually downloaded binary | The file is not executable. The shell prints this message, not claude-manager. | Run `chmod +x` on the binary, for example `chmod +x ~/.local/bin/claude-manager`. |

Config lock limits: the lock checks the holder's pid, which only works on the same machine. On network filesystems, or in containers that share `~/.claude-manager`, it falls back to an age check, and a lock older than 2 minutes is treated as abandoned.

## Development

```bash
bun install
bun test
bun run typecheck
bun run build        # dist/claude-manager for this machine
bun run build:all    # all release targets
bun run dev dashboard   # run the dashboard from source
```

In development, `bunfig.toml` runs Tailwind for the dashboard's HTML import. Compiled builds pass the Tailwind plugin through `scripts/build.ts` instead. The binary ignores `.env` and `bunfig.toml` in the user's working directory.

## Releasing

1. Bump `version` in `package.json`.
2. Add a `CHANGELOG.md` entry for that version.
3. Push a tag named `v<version>`, for example `git tag v0.1.0 && git push origin v0.1.0`.

The `release` workflow checks that the tag matches `package.json`, runs tests, the typecheck and `build:all`, then publishes the binaries, `SHA256SUMS` and `install.sh` as a GitHub release.

## Uninstall

```bash
claude-manager uninstall                    # user scope (~/.claude)
claude-manager uninstall --scope project    # project scope (./.claude)
claude-manager uninstall --dry-run          # show what would change
claude-manager uninstall --purge-data       # also delete ~/.claude-manager (only when no scope is still installed)
```

`uninstall` removes the role files and settings keys that `install` wrote, and it leaves your own agents alone. It does not delete the binary. Remove it with `rm ~/.local/bin/claude-manager`, or from the directory you installed it to.

## License

MIT. See [LICENSE](LICENSE).
