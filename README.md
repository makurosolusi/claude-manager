# claude-manager

Tell a manager what you want. It plans, delegates to specialist agents and reports back.

[![Release](https://img.shields.io/github/v/release/makurosolusi/claude-manager)](https://github.com/makurosolusi/claude-manager/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey)](#requirements)

A manager is a long-lived Claude Code session that runs on a strong model. It splits your request into tasks, hands each task to the best-fitting agent on a cheaper model, checks the results and tells you what happened. You can watch and steer it from the terminal, the dashboard or your phone.

| | |
|---|---|
| ![Home with the box to tell a manager, what needs you and one card per manager](README_ASSETS/home.png) | ![Manager page with its team of workers next to the chat](README_ASSETS/manager-team.png) |
| ![Agents page with a card per agent and one tab per owner](README_ASSETS/agents.png) | ![Protection page with the five permission presets](README_ASSETS/presets.png) |

More views are in [docs/dashboard.md](docs/dashboard.md#screenshots). The screenshots use generated demo data.

## Install and start your first manager

macOS and Linux (x64 or arm64):

```bash
curl -fsSL https://github.com/makurosolusi/claude-manager/releases/latest/download/install.sh | sh
```

Windows 10 (1809 or later) or 11 (x64 or arm64), in PowerShell, no admin rights needed:

```powershell
irm https://github.com/makurosolusi/claude-manager/releases/latest/download/install.ps1 | iex
```

Then, on any OS:

```bash
claude-manager doctor       # checks the claude CLI and your settings
claude-manager install      # adds the agents and hooks (preview with --dry-run)
claude-manager run "fix the failing tests"
```

`run` starts a manager in the current project and opens a chat in your terminal. Ctrl-C interrupts a turn. Press it twice to detach. The manager keeps running. Or run `claude-manager dashboard`, open http://127.0.0.1:5757 and type your request on Home. The install script checks the binary against `SHA256SUMS`. See [docs/install.md](docs/install.md) for manual install, upgrade and options.

Prefer an app on a Mac? Download `claude-manager-macos-arm64.dmg` (Apple silicon) or `claude-manager-macos-x86_64.dmg` (Intel) from the [latest release](https://github.com/makurosolusi/claude-manager/releases/latest). Not supported yet: Linux with musl (Alpine and most slim Docker images) and x64 CPUs without AVX2.

The script picks the binary for your OS and arch, shows a progress bar, installs atomically, skips the download when you are already up to date, and ends with the next steps. Options: `CLAUDE_MANAGER_VERSION` or `--version X`, `CLAUDE_MANAGER_INSTALL_DIR` (default `~/.local/bin`, warns if not in `PATH`), `--quiet`, `--force`. See the [install script section](docs/install.md#install-script).

## What you can say

| You say | What happens |
|---|---|
| "Fix the failing tests" | The manager splits the work, sends coders in parallel with file ownership, has a reviewer check, then summarizes. |
| "How does the login flow work?" | A researcher reads code and docs and answers with file references. |
| "Plan how to add rate limiting" | An architect reads the code and returns one recommended plan. It edits nothing. |
| "Update the README for the new flag" | A writer edits the docs. |
| "Add a rule to my CLAUDE.md" | The steward makes a dated backup, changes only that rule and reports a diff. |
| "Release 1.2.0" | The releaser runs the release gates, tags, pushes and checks the assets. It reports PASS or FAIL per check. |
| "Stop the coder" | The manager stops that worker. A worker you stop stays stopped. |

## The team

Each role has a tier: think (opus), work (sonnet) or basic (haiku). `tier set` changes the model behind a tier. `roles add` creates your own role.

| Role | Tier | What it does | Tools |
|---|---|---|---|
| manager | think | Plans, delegates, reviews. Writes owner-intent documents (prompts, specs, plans, short README/CHANGELOG entries) itself; code goes to workers. | Agent, Read, Grep, Glob, Bash, Write, Edit, TaskCreate, TaskGet, TaskList, TaskUpdate, TodoWrite, TaskStop, SendMessage, mcp__cm |
| architect | think | Designs a plan. | Read, Grep, Glob, WebSearch, WebFetch |
| researcher | basic | Looks things up. | Read, Grep, Glob, WebSearch, WebFetch |
| coder | work | Writes code and runs tests. | Everything except Agent and mcp__cm |
| reviewer | work | Reviews changes. Does not edit. | Read, Grep, Glob, Bash |
| writer | work | Writes docs and copy. | Read, Grep, Glob, Edit, Write |
| steward | work | Edits CLAUDE.md files and memory on your order. | Read, Grep, Glob, Edit, Write, Bash |
| releaser | work | Runs releases on your order. Never edits source. | Read, Grep, Glob, Bash |
| tester | work | Runs the app like a user and pins each bug it finds as a failing test. | Read, Grep, Glob, Bash, Edit, Write |
| debugger | work | Proves the root cause of a failure before anything is fixed. | Read, Grep, Glob, Bash, Edit, Write |
| seo | work | Audits and fixes technical and on-page SEO in web projects and proves each fix with a real check. Content strategy, link building and Search Console stay with you. | Read, Grep, Glob, Edit, Write, Bash, WebFetch, WebSearch |
| toolsmith | work | Makes and maintains the small shared tools your agents run; each is tested and reviewed. | Read, Grep, Glob, Edit, Write, Bash |

Every agent report starts with `STATUS: DONE | PARTIAL | BLOCKED | FAILED`. You can set an effort level per agent next to its model on the Agents page. Hand-edited agent files are kept until you re-apply with `install --force` (a backup is made).

The manager can pick a cheaper or stronger model for a single task. It does quick checks (versions, git status, test counts) itself with Bash.

## What it does by itself

- **Smart routing.** In managers the host starts, Explore runs on haiku and general-purpose on sonnet unless the manager names a model. Plan mode stays on the manager's own model. Settings: `smart.routing`, `smart.planGuard`.
- **Budget.** Spend is tracked, and you get one notice a day once managers pass $20; nothing is paused by default. Turn the budget switch on (dashboard or `claude-manager budget set --on`) to pause at the limits. Models are never downgraded for cost. At 100% the manager pauses once it is quiet. At 150% the turn is interrupted. `claude-manager budget add` gives +$5 until midnight. The dashboard computes spend and pushes it to the host, so keep the dashboard running. Spend is an estimate at list prices.
- **Stalled workers.** Hooks record a heartbeat. A worker silent for 5 minutes (beyond its Bash timeout) is stalled. A host manager gets a note once. `claude-manager workers status` and the dashboard show it. A manager in a plain Claude Code terminal is not woken when idle, so it relies on a scheduled check, `workers status` and the dashboard.
- **Crash recovery.** A pinned chat manager that crashes mid-turn resumes after 10 s, 60 s and 5 min. A fourth crash in the window stops it. Terminal-mode managers do not resume by themselves. You tap Resume.
- **After compaction.** A manager gets its goal, open tasks, decisions and running workers back.
- **Own-work meter.** The Managers page flags a manager that does the work itself instead of delegating.
- **Sleep mode.** `claude-manager sleep on --until 07:00 --yes` tells managers you are away. They finish what they can and leave a report. It does not stop your computer from sleeping.

## Tasks

Every job is a task with a status (Backlog, Todo, In progress, Review, Done, Blocked, Cancelled), a priority, an assignee, estimate against actual time and tokens, links to the worker chat and its verification evidence, and an append-only history. The manager creates and splits tasks; the host moves the status from real events (worker launched, worker reported, evidence verified and merged, worker failed or stalled), so no tokens go to bookkeeping. A worker launched without a task gets one made from its description. Manager TaskCreate/TaskUpdate calls and brain tasks are mirrored into the same list.

- **Tasks tab** in Workspace (the Tasks link in the left rail): a Board with status columns or a List, filters by project, manager, agent and status, and This machine or All machines (remote tasks are read-only, open tasks only). Open a task for its history, evidence (verify label, commits, branch), cost and a link to the chat; change its priority, comment, or create a task (with or without a manager). A task reaches Done only with verification evidence and a merge, or when its manager marks it completed (then it shows as unverified if a run had no evidence).
- `GET /api/tasks` (paginated: `project`, `manager`, `agent`, `status=a,b`, `q`, `limit` 1-200, `cursor`), `GET /api/tasks/:id`, `GET /api/tasks/analytics?since=`. `POST /api/tasks`, `/api/tasks/:id/priority` and `/api/tasks/:id/comments` are the owner's writes; they reach the manager as notes, not as orders to push or deploy.
- `claude-manager nodes status` also reports each machine's open tasks (at most 50, read-only; an older node shows none).

### Work board

The chat column is 760 px wide; the words of an answer stop at about 75 letters, code, tables and cards use all of it. On a wide screen (from about 1040 px of chat area, roughly a 1600 px window with the sidebar and chats list showing) the **Overview** sits in the right gutter, open by default: one line with the model, memory left and cost, then only the cards that have something to say (**Work**, **Working now**, **Reminders & jobs**, **People** and a few more). Each card collapses, and **Overview** in the **More** menu hides or shows the column; both choices are remembered. On narrower screens the same cards open in a drawer from there. The one-line status above the composer ("Max · waiting on 4 bots") focuses the Working now card, or opens the drawer. The top bar keeps only the sidebar toggle, the crumb and title, **Notes**, **Reminders**, **Files and tools** and **More** (on a phone the title and More); a dot on More says something in it is running or new. Open the **Work board** (**Open board** on the Work card, **Open Work board** in More, `?board=1` in the chat link, or "Work board" in the sidebar menu) to see what the manager does now: what runs (the manager, workers, background commands, with time against the expected time), its tasks (each links to the Tasks tab), its debt (unverified claims, unpushed commits, skipped checks, questions waiting on you) and the last closing card. When a turn ends, a card under the last reply says **Done** (green), **Done, with N debt** (amber) or **Still open: N**. Hover a chat's status glyph in the sidebar for a one-line summary. **Managers > Work overview** (`#/managers/work`) lists every manager on this machine and on your remotes (refreshed every minute while the tab is visible; an older node shows "—"). `GET /api/managers/:id/board` returns the board.

### Background commands

Every background command in a chat (the chip above the composer, and its row on the Work board) is a button. It opens a drawer with the full command (copy button), folder, who started it and why, its task, start time, expected time and where that number came from, a progress bar when the command prints `[progress] 7/40`, and the live end of its output (read every 2 s while the drawer is open and the tab is visible). The chip shows `7/40 · ~18m left`, or elapsed against expected (`24m / ~10m`), turns amber when the command is late and red when it is very late. **Stop command** (with a confirm) ends that command only, not the chat; it is for the owner, and the dashboard in read-only mode hides it.

## Hire, divisions, jobs and market

**Hire.** Copy an agent from a plugin, a project or your user folder into your team. The original is not touched. `hooks`, `mcpServers`, `permissionMode` and `initialPrompt` are not copied; the preview lists them. When the source changes, choose Take upstream or Keep mine. `fire` removes the agent.

```bash
claude-manager hire my-plugin:code-reviewer
claude-manager fire my-plugin-code-reviewer --yes
```

**Divisions.** A division is a team with its own manager, and that manager can only see and use its roster. Without divisions you get the Default team. Templates: software-delivery, frontend, backend, docs, ops-release, rnd and security (red, blue, purple and white teams; red-team work needs an owner-approved scope).

```bash
claude-manager divisions add web --template frontend
claude-manager divisions assign web my-plugin-code-reviewer
claude-manager run --division web "fix the layout"
claude-manager divisions default web                # plain `claude` in this project now starts as web-manager
```

For a manager in your own terminal, set a default division and start plain `claude` (not `claude --agent manager`): then `claude-manager switch <division>` (or `/division <division>` inside Claude Code) and one `/restart` move that conversation to another division's manager.

**Jobs.** Run an agent on a schedule or in a loop. Each run is an unattended manager session that never pushes or deploys. Defaults: 20 runs, 30 minutes per run, $1 a day, 7-day expiry, pause after 2 failures, 2 at once. A job a manager adds waits for you to run `jobs resume <id>`.

```bash
claude-manager jobs add tester --every 1h --brief "run the tests and report new failures"
claude-manager jobs add coder --loop --check "bun test" --brief "make the tests pass"
claude-manager jobs list
```

**Market.** Add an agent market, then browse and hire from it. You confirm the market's key fingerprint once. Every download is checked (size, sha256, signature, signed index, revocations). A revoked agent is disabled and you are told why. An edited copy is never overwritten silently.

```bash
claude-manager market add https://agents.example.com
claude-manager market search reviewer
claude-manager market hire acme/code-reviewer
claude-manager market publish coder --dry-run   # upload your own agent (or --division <id>) after a token is set
```

The dashboard has a Divisions, a Jobs and a Market page. Run `claude-manager guide <command>` for the options. More: [Divisions](docs/divisions.md), [Jobs](docs/jobs.md), [Market](docs/market.md).

## Memory

Each project has a brain at `~/.claude-manager/brain/<key>/brain.md`: goal, state, decisions, roadmap, tasks, conventions, don'ts and risks. A new or resumed manager starts with a summary of up to 6,000 characters.

- A cheap haiku pass (at most $0.05 a run) updates it after a turn that changed something, at 80% context, on compaction and at exit. Checkpoints are on by default, at most once every 10 minutes. **Checkpoint now** runs one on demand.
- Global notes apply to every project. Manage them on the Memory page or with `claude-manager brain`.
- Notes you write are yours: managers cannot change or remove them. Every change goes into history with Undo, and secret-looking text is rejected.

## How Claude works

Pick one preset for how Claude Code asks about permissions: Auto, Manual, Accept edits, Plan or Dangerously skip permissions (or one of your own). It applies to new sessions in all projects, at once, with Undo. Use the Protection page or `claude-manager preset use plan`. Protection (off, ask, manager) is its own switch; presets never change it.

## Status line

The line under the Claude Code prompt shows the model, context, limits, sleep, workers and what needs you. In a manager session it also names the manager, its division and how many agents it has, with a `Team:` line listing them (Standard only). Choose Standard, Minimal or Off on the Claude page or with `claude-manager statusline use minimal`. It is on by default; a status line of your own is kept and comes back with `claude-manager statusline use off`.

## Protection (Advanced)

Protection is off by default and has one switch. By default claude-manager blocks nothing. Claude Code's own permission mode still applies. It only records push or release, recursive folder delete and secret-file access, and shows them under "What happened".

```bash
claude-manager protect            # show the mode
claude-manager protect ask        # push, delete, secrets and changes to this protection ask you first
claude-manager protect manager    # a worker is sent to its manager instead
claude-manager protect off        # the default
```

Three things hold in every mode: a cell you set by hand (`policy set`), a worker you stopped, and a budget pause. It is a seat belt, not a sandbox. The checks read command text, so unusual shell forms can slip past. See [Protection](docs/policy.md).

## Control it from the CLI

`claude-manager --help` lists these groups. `claude-manager help <command>` shows the options of one command.

| Group | Commands |
|---|---|
| Setup | `install`, `uninstall`, `roles`, `hire`, `fire`, `market`, `divisions`, `tier`, `statusline` |
| Permissions | `preset`, `protect`, `policy`, `orders`, `sleep`, `decisions`, `grant` |
| Managers | `run`, `attach`, `workers`, `host`, `budget`, `devices`, `brain`, `jobs` |
| Analytics | `dashboard`, `service`, `stats`, `sync`, `sessions`, `projects` |
| Control the app | `app`, `config`, `usage`, `open`, `agents`, `managers`, `claude`, `machine`, `privacy` |
| Maintenance | `guide`, `doctor`, `update` |

A manager can use the same commands for you. Each change it makes is recorded. See [docs/control.md](docs/control.md).

### Restarting the engine

`claude-manager host restart` (or Restart engine in the dashboard's System card) takes a few seconds. Running chats, their workers and background commands keep going: the new engine takes them over where the old one stopped. A terminal chat gets up to 60 s to go quiet, then it is cut and resumed with a note. The System card shows "Restarting…", then the result, for example "Restarted in 2.4 s · 5 kept running · 1 resumed · work lost 0". Work lost above 0 is always shown. `install` and `update` restart the engine the same way, and the dashboard service too, unless terminals are open in the dashboard: then the dashboard restarts by itself once they are closed and nothing else is in use (a voice conversation, a recording, an upload, text being typed).

## Dashboard

`claude-manager dashboard` serves a local web app. The sidebar has these groups: Work (Home, Workspace), Team (Managers, Agents, Divisions, Market), Activity (Logs, Reminders, Jobs, Memory), Analytics (Usage, Projects, Sessions) and System (Machine), with Settings (every setting in one place, ⌘,) pinned at the foot. A manager page has chat plus four tabs: Team, Timeline, Memory and Abilities. `--read-only` turns off all writes. To open it on your phone, see [Managers](docs/managers.md#phone-access).

### Workspace

Workspace is a chat page for Claude Code in the style of claude.ai. It runs your installed Claude Code with your own login; nothing else is sent anywhere.

- Chat with plain Claude, a manager or a division in a project. Replies stream; Stop (or Esc) interrupts.
- Approvals appear as cards with Allow, Deny and, when Claude Code offers it, an "Always" option that says exactly what will be remembered. A Protection deny always wins.
- One Options button under the message box holds the role, the model and the mode. It shows the mode Claude really runs in, also before the first message (from your own Claude Code setting), and switches it live; the model remembers your last pick per project.
- Attach images, drop files (saved in the project's `uploads/` folder), and use the `/` menu for Claude Code's commands and skills.
- Recents lists every past chat of the project, grouped by date and searchable; open one to continue it. Rename, select or Delete chats (Delete archives; Archived restores them). A chat left quiet for 10 minutes is paused and picks up again on your next message.
- Pick a manager or a hired division in the agent menu and the header shows the team: each bot's current task, model and spend, delegation cards in the chat, and how much context is left.
- Not signed in to Claude Code? A card opens the browser sign-in for you. Open folder… (⌘O) in the project picker adds any folder as a project, and New project… creates a folder (with `git init` if you like) and opens it; both work in the browser and the macOS app, on the computer that runs claude-manager (`claude-manager projects add <dir>` does the same from Terminal).
- The Files, Editor and Changes panel: browse and edit files with a built-in editor that works offline, see what each reply changed ("3 files changed +12 −4") with a diff, and Undo a file, a whole reply or your own edit. Undo keeps its own hidden history under `~/.claude-manager/workspace/`, never touches your project's `.git`, and needs git (on macOS, Apple's Command Line Tools). The `.git` folder is never shown or written.

### macOS app

`bun run build:native` builds `dist/native/claude-manager.app` (plus a zip and a dmg): the dashboard in its own window, with a menu-bar item and the CLI bundled inside. It needs macOS with the Xcode command line tools.

The app is all a person needs. On first launch a setup sheet offers, with everything pre-selected: the `claude-manager` command in Terminal, the Claude Code setup (same as `install`), and a check that Claude Code is installed (with a button to install it). The app repairs these at launch. Under the hood it uses the `setup` command (subcommands status, apply, repair and remove-cli, each with `--json`). From an app-managed install, `claude-manager update` tells you to update the app instead. The app updates itself (Check for Updates…, also checked daily): it downloads the new release, verifies it, swaps it in and relaunches; your data stays in `~/.claude-manager`.

Each release has two apps: `claude-manager-macos-arm64` (`.app.zip` or `.dmg`) for Apple silicon, and `claude-manager-macos-x86_64` for Intel Macs. To tell which Mac you have, open the Apple menu, then About This Mac: "Chip" (Apple M1 or later) means arm64, "Processor" (Intel) means x86_64. The app updates itself with the build for its own Mac. Build one with `bun run build:native --arch x86_64` (default: this Mac's).

The build is signed ad hoc, so on another Mac right-click the app and choose Open the first time. See [docs/native.md](docs/native.md). The `claude-manager` command itself keeps its macOS privacy grants across updates through a per-machine local signature: see [docs/signing.md](docs/signing.md).

### Telegram

Settings › Notifications › Telegram connects one Telegram bot as your own channel: notifications reach your phone and your messages reach the main manager. A step-by-step setup guides you:

1. Open BotFather (link or QR code), send `/newbot`, pick a name and a username ending in `bot`.
2. Paste the token BotFather sends. The field is masked; the token is stored in the secret store and never shown again. As an alternative, run `claude-manager secret set telegram-bot-token` in a terminal.
3. The dashboard checks the token with Telegram and shows the bot's name.
4. Open the one-time link (or scan its QR code) and tap Start, then confirm your account in the dashboard.
5. Send a test message; a checklist shows token, polling, account and test.

You also choose which manager gets your messages, which kinds are sent, quiet hours and an away (AFK) mode. Only you, on this computer or through your own ssh tunnel, can change these; agents cannot.

- **Screenshots:** the main manager can send you a screenshot from the folders you list under Screenshots. The default is Send: the picture arrives at once, with no button to tap. Ask me first (Send and Discard buttons) and Off are the other modes. Limits keep it safe: only the allowed folders, no secret files, 30 an hour, 10 MB (larger goes as a file). The hook denies workers the command and the tool, but a worker that runs it from a script file is not seen (the host cannot tell a worker from its main session), so choose Ask me first if you do not trust every worker; see [docs/policy.md](docs/policy.md).
- **Conversation:** the manager knows a message came from you on Telegram. Its answer comes back to the chat, and for 3 hours after your last Telegram message so do the results it finishes later (for example when a worker it started is done), until you write to it from the dashboard; quiet hours and the Done switch apply to these. Reminders it sets in that chat (in 1 hour unless it gives a time) and tasks it creates while answering your message are sent there when they fall due or are done, and a message sent while work is running tells the manager what is still open, so "how is it going?" gets a real answer.
- **Questions:** a question a manager files for you arrives with its answers as buttons (the recommended one is marked); one tap answers it. After quiet hours or sleep mode, the held ones follow. "ya semua" or "yes to all" with two or more open questions shows each recommended answer and one Confirm. An answer never allows a push, deploy or release.
- **Close an idle app (macOS):** `/apps` lists up to three apps that are safe to suggest closing. It is on by default (turn it off in the dashboard's Telegram settings, only on the computer that runs claude-manager), and each has a button: one tap asks again, a second asks the app to quit. Nothing is ever forced, only a button press counts, and no agent can do it.
- **AFK:** while you are away, each message you send carries a note that asks the manager for a short, phone-sized answer.
- **Remotes:** Link gives a remote this bot, send-only, so it can tell you about blockers and approvals while this computer is offline. The token goes over ssh on stdin. Your replies still come to this computer. Unlink takes the link back.
Limit: pairing and token changes are guarded by a per-boot dashboard key that agents are blocked from reading; any other program running as your user can read it.

## Feedback

Managers send bug reports and ideas to a feedback server. Set it up in Settings › Feedback: test the server address, press Generate to make the tokens (shown once, with the exact lines for the server env), and press Apply to all remotes so every remote gets its own token. While reports wait because of a missing token or an unreachable server, the dashboard shows a banner with the fix. Agents never see the tokens. See [docs/feedback.md](docs/feedback.md).

## Usage analytics

`sync` imports Claude Code transcripts into a local SQLite database. `stats` prints tokens and estimated cost by model, role, project or day. The Usage page shows the same data with cost per day, top projects, top sessions and cost by tier. Costs are estimates at public list prices, not your bill.

## Security and privacy

- Analytics make no network requests: `sync`, `stats` and the dashboard stay local. The network is used by `install.sh`, `update` and the Settings update check (GitHub), by plugin actions on the Claude page (through the `claude` CLI) and by the host's haiku brain calls (through `claude`).
- The dashboard binds to loopback. LAN access is opt-in (`--host`) and needs device pairing. There is no built-in TLS.
- Dashboard writes need a per-process token and a same-origin request.
- Secret values are masked on the server and never sent to the browser.
- `~/.claude.json` is never written. Settings writes are atomic and back up the previous file.
- The hook fails open: if it fails, Claude Code's normal prompts apply.
- Prompt text is stored locally. Set `storePromptText` to `false` for metadata only. See [docs/privacy.md](docs/privacy.md).

## Requirements

- **OS:** macOS, Linux, and Windows 10 (1809 or later) or Windows 11, x64 or arm64. On Windows, install with `irm https://github.com/makurosolusi/claude-manager/releases/latest/download/install.ps1 | iex` in PowerShell; no admin rights needed. There is no `service` on Windows yet, and the native Windows app is coming in a later release. See [docs/install.md](docs/install.md#windows).
- **Claude Code:** the `claude` CLI, on your `PATH` or in its usual install folder (`~/.local/bin`, Homebrew, ...); otherwise set its location in Settings, Claude Code or with `claude-manager config set claudePath <path>` ([details](docs/configuration.md#finding-claude-code)). Managers need version 2.1.332 or newer (the tested version). `claude-manager doctor` warns on older versions.
- **Install script:** `curl`, and `sha256sum` or `shasum` (Windows: PowerShell 5.1, which ships with Windows).
- **Dashboard:** a modern web browser.
- **Development:** Bun 1.4.5.

## Docs

- [Install, upgrade and uninstall](docs/install.md)
- [CLI reference](docs/cli.md)
- [Protection](docs/policy.md)
- [Controlling the app from the command line](docs/control.md)
- [Managers](docs/managers.md)
- [Divisions](docs/divisions.md)
- [Jobs](docs/jobs.md)
- [Market](docs/market.md)
- [Dashboard](docs/dashboard.md)
- [The dashboard as an app](docs/app-window.md)
- [macOS app](docs/native.md)
- [Service mode](docs/service.md)
- [Configuration](docs/configuration.md)
- [Feedback](docs/feedback.md)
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

`uninstall` removes what `install` wrote. It restores `settings.json` exactly when nothing else in it changed since install. Otherwise it removes only its own entries. It does not delete the binary. See [docs/install.md](docs/install.md#uninstall).

## License

MIT. See [LICENSE](LICENSE).
