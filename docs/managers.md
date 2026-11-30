# Managers

A manager is a long-lived Claude Code session that plans and delegates to workers. A background host daemon owns these sessions, so the terminal, the dashboard and your phone are all clients of the same session. The dashboard starts the host on demand, or run `claude-manager host start|stop|status` yourself.

Quick start:

```bash
claude-manager run "fix the failing tests"   # start a manager in this project and chat in the terminal
claude-manager run --attach <id>             # reattach to a running manager
```

Or open the **Managers** page in the dashboard, start a manager (one is pinned per project), and chat there. Ctrl-C interrupts the turn, and pressing it twice detaches while the manager keeps running. Approvals and questions appear in the terminal (y/N), in the session chat and in the **Needs you** inbox; the first answer from any device wins. Managers file policy changes with the `request_policy_change` MCP tool, and you approve or deny them in the inbox. Plain Claude sessions running outside the host are listed on the **Live** page. **Continue in dashboard** moves one to the host (close it in the terminal first); when it is still open in a terminal, **Copy to a new manager** starts a new manager with a copy of its conversation and leaves the terminal one running. Stalled workers of those sessions show as "N workers stalled". A private transcript backup restores a session before a resume if Claude Code removed its file, and the policy hook denies a terminal `claude --resume` into a session the host owns.

## The manager page

Open a manager from the Managers page to chat with it. The header shows:

- **Name.** Click the pencil (or **More actions → Rename**) to name it. An empty name goes back to the project folder. Renaming shows "Renamed · Undo" for about 8 seconds.
- **Status**, **Runs in: Chat** or **Terminal** (hover for what that means), the model, this manager's cost and the context used. A "Default for this project" badge shows when it is the one pinned for its folder, and "Role: manager (preset)" links to Agents. The global budget bar is on the Managers page, not here.
- **Stop** (or **Resume** when it is not running) is always in view. **More actions** holds Rename, Make default, Model, Switch mode, and, in its own section, **Forget**, which asks first because it removes the manager from your list (Claude Code keeps the conversation).

A new manager has no messages yet, so the chat shows an empty state with example prompts; a click fills the message box and never sends. The chips above the box ("Delegate a task", "Ask for a status update", "Wrap up and report") insert text and say so on hover.

The right rail has four tabs:

- **Workers.** The manager's background workers. A stalled one shows how long it has been idle; an ended worker (stopped, completed or failed) has no badge.
- **Rules.** Its role, what its workers may do (Allowed, Ask the manager or Blocked, per worker role, from the Policy page), what it may grant and for how many minutes, the temporary permissions it gave, and what only you can do (`push, publish, deploy, release, recursive delete`). It ends with the own-work meter, hidden while every count is zero, and links to change the policy and what managers may grant.
- **Decisions.** Its last 20 decisions, newest first, each with the decision, the reason and when. **See all on the Policy page** opens the full log.
- **Brain.** The project brain.

## Phone access

1. Run `claude-manager dashboard --host 0.0.0.0` (or set `dashboardHost`), on a trusted network or VPN.
2. Run `claude-manager devices pair` and enter the 8-character code on the phone. It is valid 10 minutes and works once.
3. Revoke with `claude-manager devices revoke <id>` (or `--all`). The device's live sockets close within a second.

Loopback needs no pairing. If you reach the dashboard through a VPN or proxy name, add it to `allowedHosts` and `allowedOrigins`. TLS is not built in, so use your VPN or a reverse proxy.

- If you put the dashboard behind a reverse proxy on the same machine, don't let the proxy rewrite the Host header to 127.0.0.1. Requests with proxy headers are never treated as loopback.
- The manager chat always shows your own messages, read from Claude Code's transcript. `storePromptText` only controls what the analytics database keeps.

## Smart routing and budgets

A built-in mod, `cm-smart` (a Claude Code plugin loaded only into manager sessions the host starts), makes managers cheaper without watching them. It registers no permission hooks.

- **Routing.** Explore runs on the basic tier (haiku) and general-purpose on the work tier (sonnet), unless the Agent call names a model. `smart.routing` is `auto` (default), `saver` (also refuses upgrades) or `off`.
- **Plan guard.** Entering plan mode would otherwise switch a haiku manager to Sonnet (about $0.12 against $0.0027 for one turn). Plan turns are pinned to the manager's model (`smart.planGuard`).
- **Model picker.** Haiku, Sonnet, Opus or the role default (the manager role's own tier, so a coder manager runs on the work tier), each with a cost hint. Chat managers switch at once. Terminal-mode managers switch within a few seconds while the mod and plan guard are active, otherwise on restart; the TUI status line keeps showing the start model. The picker wins over `/model` typed in the TUI. The default stays Opus.
- **Budgets.** $20/day for all managers together by default, plus optional weekly (the 7 local days ending today) and per-manager limits. Only manager sessions count (ids in `host/state.json` plus ids with their own `budget.perManager` limit), including their workers and subagents. Your own interactive Claude sessions never count, unpriced requests count as $0, and the day starts at local midnight. A forgotten manager without its own limit drops out of the totals. At 80% you get a warning and saver routing. At 100% the manager pauses once it is quiet (no open turn, running workers or agents, or pending approvals), so background work is not cut. At 150% the turn is interrupted at once. **+$5 today** adds to the limit until midnight. A budget pause is never auto-resumed, and your answer to a paused manager's policy request is delivered as exactly one turn. A budget pause survives a host restart, and crash auto-resume respects it. Chat managers also get `--max-budget-usd` as a backstop; if it ends a turn, the manager stops and the next message restarts it with a fresh cap. Terminal managers get prompts dropped by the mod. Spend is a list-price estimate from transcripts.
- **Enforcement needs the dashboard.** The dashboard pushes spend to the host about every 5 s. With it closed, the last pushed state applies only for the rest of that day; a pause from yesterday never blocks today. A terminal manager's pause may wait for the next push. Limit: `/clear` in a terminal-mode manager starts a new Claude session that claude-manager does not track, so its spend drops out of the budget.
- **Chips.** A budget bar on Managers and in sessions, a "ran on Sonnet · $0.08" chip when a turn used another model, and a 5-hour rate-limit chip. The Budget page is `#/managers/budget`.
- **`/cm`** inside a manager session shows spend, budget, model and routing at no token cost.

```bash
claude-manager budget                                   # today and this week against the limits
claude-manager budget set --daily 30 --weekly 150       # global limits; --manager <id> for one manager; --off/--on
claude-manager budget add                               # +$5 on today's limit, until midnight
```

The `smart.*`, host and dashboard settings are listed in [configuration.md](configuration.md).

## Workers, grants and decisions

Workers answer to their manager, and only the manager answers to you. A worker's permission Ask becomes a deny that tells it to report to its manager; its prompts never reach you. Every agent is told at start who it is, who its manager is and where to report.

- **Grants.** The manager calls `grant_worker` to give a worker a capability inside the delegation scope you set on the Policy page ("What managers may grant"). A reason and a risk check are required. A manager can't grant to itself.
- **Decisions.** `grant_worker` and `record_decision` write to the append-only log that `claude-manager decisions list` and the Policy page's **Manager decisions** card show. Workers can't write to it.
- **Quick checks.** The manager has Bash and does quick checks itself instead of delegating them. Workers keep their reports to about 15 lines and don't use inline heredocs.
- **Switch.** `claude-manager policy set-flag workers-ask-manager off` sends worker asks to you again.

**Your orders cover the workers.** When you type an order in a manager's chat ("update claude-manager and run QA", "push to origin"), the push and/or control it names are allowed for that manager and for the workers it sends in that session, until that session ends or you revoke the order. Workers of other sessions are not covered, a Block still holds, and each worker use is logged as "allow (your order)". See [Owner orders](policy.md#owner-orders).

```bash
claude-manager decisions list --project   # this project's decisions, newest first
```

**Your Claude config goes to the steward.** Workers can't read or edit files outside the project, and your own Claude config lives outside every project. When you order a change to a CLAUDE.md file or memory, the manager sends it to the `steward` role (the Claude config steward, on Sonnet). By default it reads and edits only inside the project. It reaches `~/.claude/CLAUDE.md`, memory or another project's files only after you turn those paths on ([`extraPaths`](policy.md#paths-outside-the-project-extrapaths), with the command and its risk), and never secrets, Claude Code settings or claude-manager's own state. Before each edit it writes a dated backup next to the file (`CLAUDE.md.bak-2026-11-30`), changes only what you ordered, keeps the file's language, structure and rule numbering, and reports a short unified diff. Its edits show in the policy audit as the `steward` row; the backups are the undo. The paths apply only while the user-scope `steward` agent is installed and the project has no agents of its own. Anything in `.claude/agents` of the project or a folder above it turns them off, a project-scope claude-manager install included; the steward then runs as `unknown` and its identity text says so. A prompt from Claude Code itself is denied back to the manager like any worker's. Send it those orders from another project. `/add-dir` loads the added folder's agents, also for a subfolder of the project, and the policy can't see that: add only folders you trust. Don't use it for project code.

**Release work goes to the releaser.** When you order a release, the manager sends the work to the `releaser` role (on Sonnet): it runs the release gates, prepares candidate worktrees, commits, merges, tags, pushes, watches CI and verifies the release assets, and reports PASS or FAIL per check. It acts only on your release order, which the manager forwards and quotes. It never edits source, never retags or force-pushes, never skips a failing check and never rewrites a command to get past a block. Its row has read, test, shell and git on Allow, edit, secrets and control on Block, push and delete on Ask; your order lifts push (see [Owner orders](policy.md#owner-orders)). Two limits to know. Shell Allow can still write files, because a shell command can redirect output or run a tool that writes; the Edit block stops the Edit and Write tools, not everything Bash can do, so the releaser's no-edit rule rests on its prompt as well as the matrix. And Claude Code identifies an agent by its name: anything running under the name `releaser` gets this row. If you already have your own `~/.claude/agents/releaser.md`, install leaves it alone and doesn't install the preset (`doctor` lists it); that agent then runs as `unknown`. A custom role you created called `releaser` keeps its own row and settings.

Details are in [policy.md](policy.md).

## Terminal mode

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

## Project brain

Each project has a small memory at `~/.claude-manager/brain/<key>/brain.md`, so a lost or compacted session does not lose the plan. It has eight sections: goal, current state, decisions, roadmap, open tasks, conventions, don'ts and risks.

- New and resumed managers get a summary of up to 6,000 characters, through the SessionStart hook or prepended to the first turn.
- A cheap haiku pass (at most $0.05 per run) updates it after a turn that changed something (rate-limited), at 80% context, on compaction, at exit and at session end. A manager's own `BRAIN-UPDATE` block applies without a model call.
- Pinned items cannot be changed by models, and models can only add decisions. Every change goes into history with Undo, and secret-looking text is rejected.
- Global notes apply to every project and are managed from the Brain page (Global tab) or `claude-manager brain` ([cli.md](cli.md#brain-notes)). Start-of-session context has a budget (Global 1000, Project 1600 characters); pinned notes always load, the rest sit in the archive and are found with `brain search`.
- Plain Claude sessions are not managers: they get no manager identity and no brain at start.
- `brainMirrorToAutoMemory` optionally mirrors the brain into Claude Code's auto memory. It honours `storePromptText: false`.
- The dashboard has a Brain page, a Brain tab in the session rail, **Checkpoint now** and a context meter. The health strip offers "Start a new manager with the project brain", which hands over the open tasks and recent messages.
- `claude-manager install` also installs the SessionStart, PreCompact, Stop and SessionEnd hooks. `uninstall` restores settings byte for byte when they are unchanged since install.

## Automatic resume

After a mid-turn crash, a pinned manager resumes on its own after 10 s, then 60 s, then 5 min. The 4th crash in the window is a crash loop and stops it. It never resumes during an unsafe git or owner-only step. The health strip shows a countdown and **Resume now**.

## Controlling workers

The manager can stop and message its workers (`TaskStop`, `SendMessage` and the `list_workers` tool). Pause means stop and note it, resume means SendMessage, and it never stops a worker that is running git. Workers can never stop, pause or message other agents or the manager (not overridable).

```bash
claude-manager workers [<manager>] [--json]                  # list workers
claude-manager workers stop|pause|resume <manager> <task> [--force]
claude-manager workers stop <manager> --all --yes
```

The Workers rail in the dashboard has the same actions: Pause, Resume, Stop, Force stop and Stop all (both confirm). The API is `/api/managers/:id/workers*`. Every action is audited. Claude Code has no real pause, so a pause is a stop that keeps the transcript, and resume continues it. A manager cannot stop a worker in the middle of a git or owner-only command (`worker:unsafe-stop`).

Terminal-mode managers use the same controls. Subagent start and stop hooks keep a ledger, and stop and pause use a "drain": the stopped worker's next tool call is denied with "end now with a short report". Terminal-mode worker stops use the same timeout and retry as chat mode.

In chat mode (verified against Claude Code 2.1.332), a stop is confirmed by the worker's own task event, not by the acknowledgement, which is always "success". A worker revived with SendMessage reopens. Resume continues the same worker with SendMessage when it is still in the same process, otherwise it starts a new one with the transcript (SendMessage across a restart is not used). Stopped workers survive host restarts.

## Stalled workers

Hooks write a heartbeat for every worker (last activity time, last tool). A worker is **stalled** after 5 minutes of silence beyond its foreground Bash timeout, so a long `bun test` is not flagged while it runs.

- **Host managers** get an automatic note, once per silence.
- **Interactive managers** are told to give every brief a time cap and, after a background dispatch, to schedule a one-shot check with CronCreate. Workers are told never to wait more than 2 minutes on an external condition.
- **See it yourself:** `claude-manager workers status [--session <id>] [--json]`, the `mcp__cm__status` tool (workers, state, idle time and context %), or the dashboard badges "Stalled · idle N min" and "Last activity".
- The host no longer reaps a worker that is silently busy.

Known limit: Claude Code's `asyncRewake` did not wake an idle main session in our test (Claude Code 2.1.332), so an idle interactive manager is not woken automatically. It relies on the CronCreate rule, `workers status` and the dashboard.

## Context nudge

At 60%, 75% and 90% context, the manager is told once per band to delegate more, write memory out and consider a fresh session. `mcp__cm__status` reports the current percentage.

## Self-work meter

The Managers page shows "Own work: N edits · N shell · N reads · N dispatches" per manager. A "Doing the work itself" badge appears when the manager does more than it delegates.

Requires Claude Code 2.1.332 or newer (the tested version). Limits: no built-in TLS; QR pairing and Take over are not available.
