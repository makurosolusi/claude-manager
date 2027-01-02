# claude-manager

Tell a manager what you want. It plans, delegates to specialist agents and reports back.

[![Release](https://img.shields.io/github/v/release/makurosolusi/claude-manager)](https://github.com/makurosolusi/claude-manager/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey)](#requirements)

It runs on your computer, on top of your own Claude Code. A manager is a long-lived session on a strong model. It splits your request into tasks, gives each to an agent on a cheaper model, checks the results and tells you what happened. Watch and steer it from the dashboard, the terminal or your phone.

| | |
|---|---|
| ![Workspace with a manager chat and the work of its team](README_ASSETS/home.png) | ![Manager page with its team of workers next to the chat](README_ASSETS/manager-team.png) |
| ![Agents page with a card per agent on your team](README_ASSETS/agents.png) | ![Protection page with the five permission presets](README_ASSETS/presets.png) |

The screenshots use generated demo data. More are in [docs/dashboard.md](docs/dashboard.md#screenshots).

## Install

One command. macOS and Linux (x64 or arm64):

```bash
curl -fsSL https://github.com/makurosolusi/claude-manager/releases/latest/download/install.sh | sh
```

Windows 10 (1809 or later) or 11, in PowerShell, no admin rights needed:

```powershell
irm https://github.com/makurosolusi/claude-manager/releases/latest/download/install.ps1 | iex
```

The same command installs, updates and repairs. It checks the download against `SHA256SUMS`, sets up the agents and hooks, installs [Claude Code](docs/configuration.md#finding-claude-code) when it is missing, starts the background service and opens the dashboard. `--no-service` (Windows: `CLAUDE_MANAGER_NO_SERVICE=1`) leaves the service out. Manual install, upgrade and options: [docs/install.md](docs/install.md).

## Start

Tell a manager what you want in Workspace. To open the dashboard again later:

```bash
claude-manager open workspace
```

Or stay in the terminal, inside your project:

```bash
claude-manager run "fix the failing tests"
```

Ctrl-C interrupts a turn. Press it twice to detach; the manager keeps running. If something does not work, run `claude-manager doctor`.

| You say | What happens |
|---|---|
| "Fix the failing tests" | Coders work on separate files, a reviewer checks, the manager sums up. |
| "How does the login flow work?" | A researcher answers with file references. |
| "Plan how to add rate limiting" | An architect returns one plan and edits nothing. |
| "Release 1.2.0" | The releaser runs the checks, tags, pushes and reports PASS or FAIL. |
| "Hai manager, how far are you?", aloud | With the ear button on, your words are sent for you and the answer is read aloud. |

## The dashboard

The sidebar has three groups, with **Settings** at the foot:

| Group | Pages |
|---|---|
| Work | **Workspace**: chat with Claude or a manager, with Files, Editor, Changes, Terminal and Browser beside it. **Central**: one partner across all projects; opens on what waits for you today. **Tasks** and **My requests**: what is being done and what you asked for. **Browser**: every browser your agents have open. **Hands-free**: what agents do in the apps of your Mac. **Inbox**: managers, friends, your other devices and Telegram. |
| Manage | **Team**: managers, live sessions, agents, divisions and tools. **Schedule**: reminders and scheduled jobs. **Knowledge**: notes and what managers remember. |
| Insight | **Activity**: what happened. **Usage**: estimated cost, projects and sessions. **Devices**: this machine and your remotes. |

- **Each recent request has a live card** in the chat: who is on it and since when, what waits for you, then the result ([details](docs/dashboard.md#following-a-request-in-its-chat)).
- **Answers at once.** Right after you send a message, the chat says what the manager looks at first; the full answer follows.
- **Every bubble says what it is about.** Notes, answers and reports carry the name of their request; a click opens it.
- **Talk instead of typing.** Dictate, hold a conversation, or press the ear button and call "hai manager" from any page. An answer that is read aloud is marked in the chat, word by word, with Pause and Stop. It plays where you sit, also while you watch that computer from another one ([details](docs/configuration.md#manager-voice)).
- **Cards beside the chat** show what waits for you and who works on what. **Machine** says how busy your computer is and what slows it down, **Connection** how much of your tokens is left and when they run out. Drag a card's bottom edge to make it taller ([details](docs/dashboard.md#workspace-panel)).
- **Message box.** Type `/` to see the slash commands, and set how hard Claude thinks with **Effort** or `/effort high`. A long text you paste becomes a card you can open and edit, and a big picture is made smaller for you. Attached files carry on by themselves after a dropped connection ([details](docs/dashboard.md#the-message-box)).
- **Proof, not promises.** Finished work can come with before and after pictures, a video or sound, which play right in the chat. A manager can also put two to four designs side by side; one click picks one.
- **Reports in blocks.** One block per request, and you can answer each one: Done, Not right yet or Put off, with Undo.
- **Needs you** puts questions, approvals and finished work in one list, with their buttons.
- **Cmd+K** (Ctrl+K) finds chats by what was said, tasks, notes, reminders, files and pages.
- **Undo** brings back a file, a whole reply or your own edit (needs git).
- **Install it as an app**, with its own window and icon: [docs/app-window.md](docs/app-window.md).
- **On your phone**: pair it first, see [phone access](docs/managers.md#phone-access). To chat with other people's devices, see [people and friends](docs/managers.md#people-and-friends).

`claude-manager dashboard --read-only` turns off all writes. Every page is described in [docs/dashboard.md](docs/dashboard.md).

## The team

Each role has a tier: think (opus), work (sonnet) or basic (haiku). `tier set` changes the model behind a tier and `roles add` creates your own role.

| Roles | Tier | What they do |
|---|---|---|
| manager, architect | think | Plan, delegate and review; design. |
| critic | think | Judges finished visible work as you would, before you see it. |
| researcher | basic | Looks things up. |
| coder, tester, debugger | work | Write code, run the app like a user, find root causes. |
| reviewer, releaser | work | Review changes; run releases on your order. |
| writer, seo, steward, toolsmith | work | Docs, SEO, your CLAUDE.md and memory, small shared tools. |

The Agents page shows each agent's prompt and tools. Hire an agent from a plugin, group agents into a division with its own manager, run one on a schedule, or get one from a market:

```bash
claude-manager hire my-plugin:code-reviewer
claude-manager divisions add web --template frontend
claude-manager jobs add tester --every 1h --brief "run the tests and report new failures"
claude-manager market add https://agents.example.com
```

A job never pushes or deploys. See [Divisions](docs/divisions.md), [Jobs](docs/jobs.md) and [Market](docs/market.md).

## More it does

- **Keeps going.** Workers report stalls, a crashed chat manager resumes, and a restart of the engine keeps running work ([details](docs/dashboard.md#restarting-the-engine)).
- **Keeps open work in view.** Every open task says whose turn it is, and the manager can look them all up ([details](docs/managers.md#nothing-gets-forgotten)).
- **Remembers.** Each project has a brain: goal, decisions, tasks and conventions. Your notes are yours to change ([details](docs/managers.md#project-brain)).
- **Shows progress.** See what a manager does now, and the live output of its background commands ([details](docs/dashboard.md#what-a-manager-is-doing-now)).
- **Watches spending.** You get a notice; pausing at a limit is off until you turn it on ([details](docs/managers.md#smart-routing-and-budgets)).
- **Uses a real browser.** Agents browse in Chrome with saved logins; you can take over. One command checks how a page looks on a phone, a tablet and a desktop ([Browser](docs/browser.md)).
- **Uses your Mac.** Agents can click and type in the apps of your Mac, also in a window behind yours, and finish a whole job in one go; off until you turn it on, with a Stop button. They ask before risky steps, or almost never: one click on the Hands-free page decides, once ([Hands-free](docs/desktop.md)).
- **Reaches you.** Sounds ([sounds](docs/cli.md#sounds)), your own Telegram bot ([Telegram](docs/telegram.md)) and voice, which runs on your own computer, free and without a key ([voice](docs/configuration.md#manager-voice)).
- **Looks after the machine.** It says whether your computer is fine and what is worth doing, one button each, with a trash to restore from (not on Windows, [details](docs/dashboard.md#the-machine-page)).

## Permissions and protection

Agents work without asking by default (Dangerously skip permissions). You can pick Auto, Manual, Accept edits or Plan instead. Protection is a separate switch, off by default:

```bash
claude-manager preset use plan
claude-manager protect ask        # push, delete and secrets ask you first
claude-manager protect off        # the default
```

Protection is a seat belt, not a sandbox: it reads command text, so unusual shell forms can slip past. See [Protection](docs/policy.md).

## Command line

`claude-manager --help` lists every command by group. `claude-manager help <command>` shows its options. A manager can run the same commands for you: [docs/control.md](docs/control.md).

## Security and privacy

- Your data stays on your computer. `sync` and `stats` read local files and make no network requests.
- The network is used by Claude Code, update checks (GitHub), plugin actions, link cards, the voice files this computer fetches the first time you need them, and what you set up: Telegram, another voice service, market, feedback and linked devices.
- Link cards read a web page only when the same chat already looked its address up, never with cookies or a sign-in. `linkPreviews` set to `false` turns this off.
- The dashboard listens on this computer only. Other devices are opt-in and must pair. There is no built-in TLS.
- Secret values are masked on the server and never sent to the browser.
- Prompt text is stored locally. Set `storePromptText` to `false` to keep metadata only. See [docs/privacy.md](docs/privacy.md).

## Requirements

- **OS:** macOS, Linux, or Windows 10 (1809 or later) and 11, x64 or arm64. Not supported: Linux with musl (Alpine and most slim Docker images) and x64 CPUs without AVX2.
- **Claude Code:** 2.1.332 or newer for managers. If `claude` is not found, run `claude-manager config set claudePath <path>`.
- **Install script:** `curl`, and `sha256sum` or `shasum`. On Windows, PowerShell 5.1.
- **Dashboard:** a modern web browser.
- **Development:** Bun 1.4.5.

Releases have the command-line program and installers, no desktop app. On a Mac you can build one from source: [docs/native.md](docs/native.md).

## Docs

- [Install, upgrade and uninstall](docs/install.md)
- [CLI reference](docs/cli.md) and [controlling the app from the command line](docs/control.md)
- [Dashboard](docs/dashboard.md) and [the dashboard as an app](docs/app-window.md)
- [Managers](docs/managers.md), [Divisions](docs/divisions.md), [Jobs](docs/jobs.md), [Market](docs/market.md)
- [Protection](docs/policy.md), [Configuration](docs/configuration.md), [Service mode](docs/service.md)
- [Browser](docs/browser.md), [Hands-free](docs/desktop.md), [Notes](docs/notes.md), [Telegram](docs/telegram.md), [Feedback](docs/feedback.md)
- [Usage analytics and privacy](docs/privacy.md), [Troubleshooting](docs/troubleshooting.md)
- [Development and releasing](docs/development.md), [Roadmap](docs/ROADMAP.md), [Changelog](CHANGELOG.md)

## Uninstall

```bash
claude-manager uninstall                    # user scope (~/.claude)
claude-manager uninstall --purge-data       # also delete ~/.claude-manager
```

This removes what `install` wrote, not the program itself. See [docs/install.md](docs/install.md#uninstall).

## License

MIT. See [LICENSE](LICENSE). The way the dashboard's icons move follows [lucide-animated](https://github.com/pqoqubbw/icons) (MIT, © pqoqubbw).
