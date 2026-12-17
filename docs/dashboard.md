# Dashboard

Start it with `claude-manager dashboard`. It serves a single page app with these views. Analytics pages are for reading. The write actions are hiding projects, archiving or deleting sessions, and changing Agents, Protection or Claude settings; start with `--read-only` to turn all of these off. A Read-only chip in the top bar shows when writes are off, and the footer shows the real bind address.

**Privacy mode** is for screenshots and screen sharing. Start with `--privacy` (or config `dashboardPrivacy: true`), or use the eye button in the top bar; a "Privacy mode" chip shows while it is on. The server then withholds machine details, so the API never sends them: absolute file paths on the Agents and Protection pages, leftover processes (Usage and Machine show "Hidden in privacy mode"), env-derived routing warnings, external agents on the Agents page, and absolute paths in session titles (shown as `~/…` under HOME, or `[path]` inside a text). Project folders on every page are named the same way; a folder outside HOME gets a name made from its path (`[path 1a2b3c4d]`), the same every time, and filters and forms accept those names. A name this dashboard has not shown since it started is refused, so an old tab or bookmark never opens another folder: reload and choose it again. An approval hides only HOME, so what you approve stays readable, and a question's text and option labels are not changed. What you wrote or said (notes, chat, files you edit) and the project key in a Memory address are not changed. Paths under HOME render as `~`, and a `HOME` override (a demo home) renders as `~`. The switch lasts until the dashboard restarts; it needs write access, so it is disabled with `--read-only`.

**QA browsers.** A headless Chrome or Chromium with `--remote-debugging-port` and a `--user-data-dir` in a temp folder or under `dist/qa/` shows as "QA browser left over" in the leftover cards, with a Stop action on the Machine page when nothing still runs it. `claude-manager doctor` warns about them.

## Pages

- **Home** (`#/`): give a manager an order and see the rest at a glance. The **Tell the manager…** box sends to an existing manager or starts a new one in a folder you pick ("Start a manager and send"). With the host down, it offers a button to start it (Home never starts the host by itself). Below it are the **Needs you** strip ("Nothing needs you." when empty), up to six manager cards (with a **See all** link), terminal managers, a **What happened** feed and a line with the last 24 hours of estimated cost, requests and sessions.
- **Logs** (`#/logs`): the one place for records, with a source switch: **What happened** (notices, the same list as on Protection, with the unseen count in the sidebar), **Manager decisions** **Your answers** (to approvals and requests) and **Reminders** (every change to reminders, with paging). Pick one with `?source=notices|decisions|answers|reminders`; old `#/activity` links redirect here.
- **Memory** (`#/memory`): what managers remember. **Global** (`#/memory/_global`) comes first, then one row per project with its note count and last change. A row opens that project's brain (`#/memory/<key>`). It reads the files directly, so it works with the host down.
- **Usage** (`#/analytics`): four KPI cards (estimated cost, requests, sessions, cache hit rate), each with its change against the previous window of the same length when there is one (not for `all`). It also shows daily cost stacked by model family, top projects, top sessions, and cost by tier. With no usage yet, a getting-started checklist replaces the charts. A read-only "Leftover processes" card flags claude-manager dashboards whose parent process is gone, headless Chrome left over from automation, and orphaned bun processes. Each entry shows its memory use and a `kill <pid>` hint. Dashboards that still have a parent are listed separately under "Other dashboards".
- **Sessions** (`#/sessions`): every session with status, model, role, agents, requests, tokens, cache hit rate, cost, started, duration and last active (with an absolute date underneath). Facet filters cover project, model, role and status. Sessions are grouped by day (Today, Yesterday, then dates, newest first), and phones get a compact layout.
  - **Archive**: select sessions and archive them, with Undo. The Archived (N) view lists them, and new activity brings a session back. Sessions with 0 requests are always archived automatically; Unarchive does not apply to those "Empty" rows.
  - **Delete permanently**: in the Archived view, this removes the selected sessions from claude-manager's database, and sync does not import them again. Claude Code transcripts are not touched, so `claude --resume` still works. It cannot be undone. Empty sessions that were active in the last 15 minutes are refused. See [Privacy](privacy.md).
- **Projects** (`#/projects`): a summary strip (live projects, spend with a sparkline and the change vs the previous period, top project, cache-hit health; each stat filters, sorts or opens) over a Grid | List | Tree switch. Grid is the default: one card per project with its parent folder, a live pulse or last activity, the agents that worked there, a spend sparkline, cost, share, sessions and a cache-hit badge; worktrees fold into their repo's card and count in its numbers. The strip adds up the listed projects; sparklines, faces and the change vs the previous period load just after the list. List is the dense table (column visibility under View; on phones it scrolls sideways with the name pinned). Tree compacts folder chains and starts plain folders collapsed. Search (`/`), Status, Kind, Cache hit and Sort (Recent, Cost, Name, Sessions) live in the URL. Temporary directories stay hidden behind "N temporary folders hidden · Show". Opening a project shows a side panel, deep-linked as `#/projects?open=<path>`: spend per day by model, models, top sessions, managers and agents, memory notes, jobs, and actions (Open in Workspace, chat with a manager, sessions, Hide, copy path).
  - **Hide**: select one project, several, or a whole folder and hide them. They leave this page only, and their data is kept. An Undo notice follows, and the Hidden (N) view lets you unhide them and shows "Hidden via", the entry that hides each project. Hiding is by path prefix, so a folder entry also hides projects added under it later. The dialog lists any extra projects that a parent or `~` entry would hide. Hiding your home folder needs an explicit "I understand", and `/` is refused. Invalid hand-edited entries in `hiddenProjects` are ignored, and "Clean up" removes them.
- **Roles** (`#/roles`): usage per role and model in one table. A switch picks By role, By model or By tier, and each role links to the Agents page. It belongs to Agents in the sidebar.
- **Agents** (`#/agents`): four tabs by owner: **My team** (claude-manager presets and agents you made), **Claude Code built-in**, **Plugins & projects** (read-only, change them where they live) and **Usage** (spend by role and model). Each agent shows its prompt, tools, install files and state, 30-day usage and warnings. A hierarchy panel shows You, the main agent and the Think, Work and Basic tier cards with model, price per MTok and 30-day cost. From here you can create, edit, delete, disable and enable managed agents, and change the model behind a tier. A custom agent's form has a **Skills** field: tick the skills from `~/.claude/skills` that load into the agent when it starts. **Install agent file…** installs a `.agent` file (or drop the file anywhere in the window), and **Export agent file** in an agent's menu saves one (in the macOS app a Save dialog opens in Downloads and the notice offers Show in Finder; in a browser the file goes to its Downloads folder) ([agent files](market.md#agent-files)). A new, hired or market agent is installed but joins no division, Default included, unless you tick one under "Add to team" (see [divisions](divisions.md)). The tier picker shows prices and a 30-day cost estimate, and warns about the affected agents and cross-family changes. Writes need a per-process token and a same-origin request. Every save backs up `config.json` and rolls back if applying fails. Changes apply to new Claude Code sessions. Running sessions reload settings and may switch on their next request, so restart them to be sure.
- **Bot faces** (`#/faces`, System group; `#/bots` redirects): a gallery of the 31 robot faces an agent can wear (the 11 preset bots and 20 more), each with its name and id. Switch the colour (each bot's own, or one of 12 for all), the size (40, 96 or 160 px) and a light or dark preview. Click a face to copy its `bot:<id>:<colour>` ref, then **Use for an agent…** opens the create form or an agent's editor with that face. In the agent form the **Face** picker does the same and links here ("See all faces"), as does the Agents page header; "Use the role's own bot" goes back to the default. The same kit (`src/web/bots`) draws market icons and is copied into agent-market with `bun scripts/bots.sync.ts <path>`.
- **Protection** (`#/settings/protection`; `#/policy` redirects here): **How Claude works** comes first: pick one preset (Auto, Manual, Accept edits, Plan, Dangerously skip permissions, or your own), applied at once with Undo. Under it, one card with three protection choices, Off (default), Ask me and Let the manager decide, applied at once with Undo. Below it, **What happened** lists what was recorded ("coder pushed or published", "A manager changed config.dashboardHost"), with filters; the sidebar shows how many you haven't seen. **Advanced** (collapsed) holds the cells you set by hand, sleep mode, what managers may grant and their decisions. An agent page shows only the cells you set for it. See [policy.md](policy.md).
- **Managers** (`#/managers`): a summary on top shows how many are working and **Needs attention** (approvals, questions, stalled workers, crashes), each linking to where to act. The table gives every manager a clear status with the reason underneath ("Waiting for your answer", "Transcript missing · Restore"), workers ("3 running · 1 stalled"), cost and last activity. Row actions include Rename and Forget. Managers running in a terminal are listed in their own section, with **Continue in dashboard**. A **Managers | Live sessions** switch sits on top. Opening a manager shows chat and four tabs, **Team**, **Timeline**, **Memory** and **Abilities** (see [managers.md](managers.md#the-manager-page)). Start managers and open the **Needs you** inbox from here. Plain Claude sessions are not managers; they are on the Live sessions view. Workers show a "Stalled · idle N min" badge when silent and a "Last activity" badge otherwise, and each manager shows "Own work: N edits · N shell · N reads · N dispatches" with a "Doing the work itself" badge when it does more than it delegates. See [managers.md](managers.md).
- **Brain** (`#/memory/<key>`, also `#/managers/brain/<key>`): two tabs. **This project** holds the project brain with inline edit, pins, history with Undo and a weekly cost line. **Global** holds notes for every project: add, edit, pin, move and remove them, with a "Global 620/1000 · Project 1400/1600" context budget line and a count of notes in the archive. Notes that managers noticed in several projects appear under **Suggested for all projects**, where you add or dismiss them. The same notes are available from the terminal with [`claude-manager brain`](cli.md#brain-notes).
- **Live** (`#/live`): sessions active in the last 15 minutes, with a context bar and estimated context left (OK, warning or critical). It refreshes when new data is synced.
- **Browser** (`#/browser`, Work group): one grid of every open browser, the agents' and your own, each tile saying who started it, with its agent, task, profile and last action. **New browser** opens one you hold from the start (a profile or a new name, and an optional address); an agent you give its id can attach to it. Click a tile to enlarge it (the big view has Back, Forward, Reload and an address bar, right click reaches the page, and you can answer a file chooser and save the page's downloads), **Take over** to use it yourself, **Hand back** when done, **Close** to end it. The profiles panel has **Log in** (a browser on that profile with a **Done** button that records the login) and delete. See [browser.md](browser.md#browsers-you-start).
- **Settings** (`#/settings`, ⌘, or Ctrl+,): every setting in one place, in sections: General (theme, privacy, prompt text, empty sessions, version and updates), Claude Code, Protection, Budget, Managers, Market, Access and Service. `#/settings/<section>?focus=<entry>` opens a section and scrolls to an entry. Old links redirect: `#/policy` to Protection, `#/managers/budget` to Budget, `#/claude` to Claude Code, `#/market?tab=markets` to Market. See [The Settings API](#the-settings-api).
- **Claude Code** (`#/settings/claude-code`): what Claude Code loads on this machine and in each project, and where each item comes from. See [The Claude page](#the-claude-page).
- **Machine** (`#/machine`): what this computer is doing and what Claude Code and claude-manager keep on disk. See [The Machine page](#the-machine-page).
- **Session detail** (`#/sessions/<id>`): one session with cost, requests, tokens and context. A summary row lists the models, tools used and cost by role. Tabs hold the Requests table (agent, model, tools, stop reason, context, tokens, cost, with Agent, Model, Stop and Tool filters), a searchable, paginated Agents table, and the Prompts timeline. With `storePromptText` set to `false`, no prompt text is stored.

The top bar holds the breadcrumb and, on analytics pages, the time range. **⌘K** (Ctrl K elsewhere) opens a command palette: type to jump to a page, a manager or a session. Managers and agents wear a small round avatar with a role badge (tie for a manager, hard hat for an architect), always next to the name.

The browser tab shows agent activity: while agents work, the favicon animates (a spinning ring, about 4 frames a second, slower in a background tab) and the title reads `(3) working · claude-manager`; when an approval, a question or an error waits for you, the favicon gets an amber (approval, question) or red (error) dot with the count and the title reads `! Needs you · claude-manager`. With reduced motion the icon stays still. Unknown routes show a 404 page. Polls pause while the tab is hidden, and the inbox is shared between tabs.

## Colours

Colours carry meaning. Opus is blue, sonnet is orange, haiku is teal and fable is plum. Each role has its own colour and icon: preset roles are solid badges, while custom roles (person icon) and external agents such as `general-purpose`, `Explore` or `fork` (bot icon) are outlined. The Kind column in By role says which is which (preset, custom or external). Status, cache hit rate, context level and stop reason have colours too.

## Rerouted requests

A request is **rerouted** when the model that answered is not the model that was asked for, usually because a gateway behind `ANTHROPIC_BASE_URL` remaps models. Rerouted requests are flagged with a warning badge in the session's request table (with a Rerouted filter), a chip in the session header, a marker beside the model on Sessions, a Rerouted column on Roles, and a count under the Requests card on Usage. Hover any of them for the requested and served models. See [Troubleshooting](troubleshooting.md).

## Table toolkit

The tables share one toolkit:

- **Search** over titles, ids and projects (Sessions and Live), roles and models (Roles), or models, agents, tools and stop reasons (session requests). Press `/` to focus the search box.
- **Facet filters** list their values with counts.
- **Group by** shows a subtotal per group. Sessions group by project, model family or status.
- **View** menu: show or hide columns and choose compact or comfortable row density. These two settings are stored in your browser, not in the URL.
- **Pagination** with 25, 50 or 100 rows per page.
- **Sorting** by clicking a column header.

The range picker sets the time window for each page: `24h`, `7d`, `30d` (default), `90d` or `all`. The picker sits in the top bar and shows only on pages that filter by time: Usage, Projects, Sessions, Roles, Protection and Logs (What happened only). The range stays in the URL as you move between pages, and changing it resets the page number.

Navigation is a sidebar in groups: Work (Home, Workspace), Team (Managers, Agents, Divisions, Market), Activity (Logs, Reminders, Jobs, Memory), Analytics (Usage, Projects, Sessions) and System (Machine), with Settings pinned at the foot. The Managers badge counts what waits for you, the Logs badge counts notices you haven't seen, and the Reminders badge counts reminders that are due. It is 240 px wide on large screens and collapses to a 56 px icon rail with the toggle at its foot (the choice is stored in your browser); between 1024 and 1279 px it is always the rail. Below 1024 px a menu button in the top bar opens the same links in a drawer; its badge mirrors the Needs-you count. The top bar also holds a breadcrumb, with a link to the parent on detail pages. The sidebar foot shows host and sync status, Devices (when writes are allowed) and the theme switch. When the manager host is down or sync has stalled, a chip appears in the top bar.

Page state lives in the URL hash, so a reload or a shared link keeps the same view: range, search, filters, group, sort, page and page size. Default values are left out of the URL.

## Reminders

`#/reminders` lists your reminders: the text, when it is due (relative, with the exact time on hover and a **Due now** badge once it has come), project or global, who wrote it (Owner or a manager) and its status. Filter by **Open** (includes snoozed), **Done** or **All** with `?status=done|all`; **Load more** pages through older ones.

- **Add reminder** opens a form with the text, a date and time, quick picks (In 1 hour, Tomorrow 9am, Next session) and a **Global** checkbox; without it, pick a project. Next session fires when the next session starts instead of at a time.
- The row menu has **Edit**, **Snooze**, **Mark done** (or **Reopen**), **History** and **Delete**. Delete asks first and is soft: the reminder leaves the list but every change stays in the history.
- **History** lists each change of one reminder: when, who, what, and before and after. **Logs > Reminders** shows the changes of all of them.
- Changes made here count as the owner. A read-only dashboard (`--read-only`) shows the list and the history but offers no changes.

API: `GET /api/reminders?status=open|done|all&limit=&before=` (returns `items`, `next`, `due` and `counts`), `GET /api/reminders/history?id=&limit=&before=`, `POST /api/reminders` (`text`, `at` or `nextSession`, `global`, `project`), `PATCH /api/reminders/:id` (`text`, `at`, `status: done|open`), `POST /api/reminders/:id/snooze` (`at`) and `DELETE /api/reminders/:id`. `at` is an ISO time or a human form such as `in 2h`, `tomorrow 9am` or `next-session`; a bad one is a 400 that lists the accepted forms.

## Workspace panel

The panel beside the chat at `#/workspace` has five tabs: Files, Editor, Changes, Terminal and Browser (Alt+5). Terminal and Browser work only from the computer that runs claude-manager (phone pairing is on hold and hidden) and not in a read-only dashboard. On Windows the Terminal is not available. Routes and frames: [workspace.interfaces.md](workspace.interfaces.md#phase-4-terminal-autosave-preview-suggestions).

- **Terminal**: **New** opens a shell in the project folder. Each shell has its own tab, with a dot when it prints while you look elsewhere, "(exited)" when it ends and a `:5173` badge when it prints a local address. Reloading the page brings the shell back with its recent output. Shells end when the dashboard stops.
- **Browser** has a source switch (kept between visits). **Agent session** shows the live browser an agent opened, at 10 frames a second, next to the chat: it follows the agent of the open chat (the **Follow** button; picking a session by hand turns it off, and a switch waits 5 seconds after the last one). The session menu lists this chat's sessions first and has **End session**; Alt+[ and Alt+] step through them. **Take control** lets you click and type, and keeps the page at the size the agent gave it; **Fit page to view** resizes the page to the panel instead. **Hand back** returns it. A page error or a failed request shows as a badge and puts a red dot on the tab. The steps list under the picture (newest first, repeats folded, refused steps tinted) and a picture strip open a still large. **Maximize** widens the panel (the chat keeps a strip), the corner button goes full screen, and the pop-out button opens the session in its own window. The command palette has **Watch agent browser**. With no session it says how to start one. **My app** is the Preview below:
- **Preview** (My app): shows static HTML, or a dev server on a local port (Vite, Next, `bun --hot`) through a proxy. Pick a target, a width (Fill, 390, 768 or 1280) and Reload, or open it in a new tab. A static preview reloads when a file changes; a dev server that hot-reloads on its own is left alone. The Console panel lists logs and page errors (last 500); an error links to its file and line and offers **Ask Claude to fix**.
- **Autosave**: the editor saves 800 ms after you stop typing, and when you leave the file or close the panel. The pill shows saved, saving, unsaved, conflict or not saved. Many quick saves count as one entry in Changes.
- **Conflicts**: if a file changes on disk while you have unsaved edits, a banner pauses autosave until you pick **Compare**, **Use disk version** (Undo brings yours back) or **Keep mine**. If you have no edits, the file reloads by itself.
- **Badges**: file rows and tabs show **Conflict**, **Not saved**, **Saving**, **Unsaved**, or **Claude** for files in Claude's latest reply (it clears when you open the file).
- **Images in a chat**: the chat shows small previews; a click opens the full image. The Files card beside the chat lists every image sent or returned by a tool, with who and when. **Show in chat** scrolls to the message, loading earlier messages when needed. **Delete** (one image, or **Select** several, up to 100) asks first and names the space it frees; the image leaves Files and its message shows "You deleted this image." with **Restore** for 30 days, and a toast offers **Undo**. Claude Code's transcript keeps its own copy. A read-only dashboard shows no Delete or Restore.
- **Suggestions**: a strip under the panel offers to start your dev script and preview it, preview `index.html`, preview a port that is listening, open a file at an error line, restart a task that crashed, or ask Claude to fix an error or failing test (it fills the chat box; you press send). Dismiss one with the x; it stays away for the session. Toasts report a crashed task, a preview error, and a file that changed on disk.

## Screenshots

| Home | Home on a phone |
|---|---|
| ![Home with the box to tell a manager, what needs you and one card per manager](../README_ASSETS/home.png) | <img src="../README_ASSETS/home-mobile.png" alt="Home on a phone-sized screen" width="280"> |
| **Manager, Team tab** | **Agents** |
| ![Manager page with its team of workers next to the chat](../README_ASSETS/manager-team.png) | ![Agents page with a card per agent and one tab per owner](../README_ASSETS/agents.png) |
| **Protection presets** | **Logs** |
| ![Protection page with the five permission presets](../README_ASSETS/presets.png) | ![Logs page with the list of notices](../README_ASSETS/activity.png) |
| **Memory** | **Sessions** |
| ![Memory page with the notes of one project](../README_ASSETS/memory.png) | ![Sessions page grouped by day](../README_ASSETS/sessions-dark.png) |

The screenshots use generated demo data.

## The Claude page

`#/settings/claude-code` (Settings, Claude Code) shows what Claude Code loads and where each item comes from. The **Scope** switcher picks "User (all projects)" or one project, and a search box (`?q=`) filters the open tab and carries over when you change tabs or scope. Seven tabs, in this order: Settings, CLAUDE.md, Skills, Commands, Plugins, MCP, Hooks. The notes below list them by what they do.

- **Settings groups and Edit.** Settings are grouped by topic. **Edit** on an editable key opens a dialog that always starts from the current value; it saves to Local, Project or User. **Preview** shows the change as a **Diff** before it is written, and **Undo** restores the previous value from the backup.
- **Hook details.** The Hooks tab shows each hook's event, matcher and command (secrets in a command are masked, and event names such as `SessionStart` are never hidden).
- **Linked skills.** A skill linked in from outside `~/.claude` (for example `~/.agents/skills`) can be viewed but not edited ("Linked from outside ~/.claude; view only").

- **Status line card.** On the Settings tab, when no search is active: Standard, Minimal or Off with a preview of the line, applied at once with Undo. It says when you keep your own status line and offers "Use ours instead".
- **Settings.** The effective value of every key with its source (Managed, Local, Project, User or claude-manager) and what it overrides. A safe allowlist is editable in one tap (`model`, `effortLevel`, `outputStyle`, `language`, `alwaysThinkingEnabled`, `spinnerTipsEnabled`, `autoMemoryEnabled`, `respectGitignore`, `prefersReducedMotion`, `cleanupPeriodDays`), saved to Local, Project (with a "shared" warning) or User. Keys set by managed settings or by claude-manager are locked. A read-only Raw view shows masked JSON. The merged view is an approximation; `/status` is authoritative.
- **Skills.** User, project and plugin skills, with an on/off switch (`skillOverrides`). User and project skills can be edited, and **New skill** creates one from a template.
- **Plugins.** Installed plugins (enable, disable, update, uninstall; uninstall keeps data), **Update marketplace**, and plugins available from known marketplaces (install), through the official `claude plugin` CLI. Plugins that need an install command are refused ("install it from a terminal"), and the built-in cm-smart mod can't be disabled. Run `/reload-plugins` in a running session, or start a new one.
- **Commands.** List and view. User and project commands can be edited, and **New command** creates one from a template.
- **MCP.** Servers per scope with masked env and headers. Project `.mcp.json` servers can be approved or rejected. User and local servers are read-only; toggle them with `/mcp`.
- **Hooks.** Configured hooks with their source. claude-manager's own hooks are badged and can't be removed; others can be removed after a confirm. Plugin and frontmatter hooks are not listed.
- **CLAUDE.md.** Files in load order (managed, user, ancestors, local, rules, imports, auto memory) with lines and size. `~/.claude/CLAUDE.md`, `./CLAUDE.md`, `./.claude/CLAUDE.md` and `./CLAUDE.local.md` are editable with conflict protection. Files that look like they hold a secret are view-only.

Env values, plugins and skills:
- **Write-only env values** on the Settings tab. A new value is never shown back. Names that run code or redirect config are refused: shell and loader hooks (`PATH`, `BASH_ENV`, `NODE_OPTIONS`, `LD_*`, `DYLD_*`, `PROMPT_COMMAND`), editors (`EDITOR`, `VISUAL`), `GIT_*`, TLS off (`NODE_TLS_REJECT_UNAUTHORIZED`), language and toolchain option vars (`PYTHONPATH`, `RUBYOPT`, `GOFLAGS`, `RUSTC_WRAPPER`, `CARGO_BUILD_RUSTC_WRAPPER` and similar) and `npm_config_*`. Redirect (`*_BASE_URL`, `*_PROXY`), provider switches (`CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`), package registry overrides (`PIP_INDEX_URL`, `UV_INDEX_URL`, `BUN_CONFIG_REGISTRY`, `YARN_NPM_REGISTRY_SERVER`), custom headers, CA and telemetry-endpoint names need a confirm. Loader paths (`NODE_PATH`, `PYTHONHOME`), password helpers (`SSH_ASKPASS`, `SUDO_ASKPASS`), `TMPDIR` and `SSLKEYLOGFILE` are refused. Secrets go in Local or User, not the shared project file. Remove works on the file that holds the value.
- **Plugin update and marketplace update**, through the CLI with the same safety as install.
- **Edit user and project skills, commands and rules**, and create a new skill or command from a template.
- Not available: MCP add/remove, health checks and marketplace add/remove. See the [roadmap](ROADMAP.md).

Secret values (tokens, keys, passwords, env and header values, webhook URLs, `--token=`-style flags, private key blocks and common provider tokens) are masked on the server and never sent to the browser; there is no reveal. Long hex in docs is shown only when it is clearly a hash. Under `~/.claude`, only Markdown files are read for the CLAUDE.md, skills and commands views, and agent shell commands that write anywhere under `~/.claude` or call the local dashboard's `/api` count as host control.

Writes:
- Every write changes one key or one file, with conflict protection ("Changed on disk", then Reload) and an atomic write that keeps file modes and symlinks. Settings files that use CRLF keep it.
- Settings and CLAUDE.md edits back up the previous file to `~/.claude-manager/backups/`, newest 20 per file, each with a `.source` note naming the file it came from. Creating a new CLAUDE.md has nothing to back up.
- Plugin actions go through the `claude plugin` CLI, which writes `enabledPlugins` itself. Uninstall keeps plugin data. The MCP approve/reject moves one server name between two lists.
- `~/.claude.json` is never written. Read-only mode and device auth apply.
- Unset allowlisted keys show "not set" and can be set. Saving a value that comes from another scope says "Nothing changed".

Links and imports:
- Links pointing outside the project and `~/.claude` are view-blocked and write-refused ("this file is a link to somewhere else; edit it in your editor"). The Settings tab reads and writes user-scope `~/.claude/settings.json` directly, so a link into your dotfiles still works there, and the same exemption applies to `~/.claude/CLAUDE.md`.
- A user skill at `~/.claude/skills/<name>/SKILL.md` that links to a `SKILL.md` elsewhere under your home folder (for example `~/.agents/skills`) shows its description and can be viewed, but not edited. Other commands, rules and project skills symlinked from outside the project or `~/.claude` are listed as "Linked from outside ~/.claude", without a description, and can't be opened here. Only `~/.claude/settings.json`, `settings.local.json` and `CLAUDE.md` links into your home folder are followed.
- CLAUDE.md `@imports` are followed only inside the project and `~/.claude`. Imports of secret-looking or dot files are never read or shown, though Claude Code itself may still load them. Settings and config files (`settings*.json`, `.claude.json`, `.mcp.json`) are never served through imports, and plugin install paths outside the plugins folder are ignored.

Plugins:
- Plugin rows from another project are shown read-only under "All projects"; changes run in the plugin's own project.
- Installs show "Installing…", and other Claude settings saves wait until they finish.
- Claude Code before 2.1.268 shows "Needs Claude Code 2.1.268 or newer".
- The built-in cm-smart mod can't be changed here.

Known limits: extracting an archive in place without naming `.claude` isn't detected by the shell checks.

## The Settings API

The Settings page reads and writes `config.json` through two routes. Both need only the dashboard; `GET` works with `--read-only`.

**`GET /api/config`** answers `{ settings, etag, local }`. `etag` is what `If-Match` takes; `local` is false when the request is not from this computer. Each entry of `settings` is one row of the settings table (the same keys as `claude-manager config list`):

```json
{
  "key": "hostMaxManagers", "value": 4, "default": 4, "type": "int",
  "allowed": "1 to 16", "summary": "Managers that may run at once", "applies": "host restart",
  "range": [1, 16], "nullable": false, "op": false, "ownerOnly": false, "hidden": false
}
```

`type` is `bool`, `int`, `number`, `text` or `list`; `values` (a text setting's choices), `range` (`[min, max]`) and `nullable` (null = off or automatic) tell the page how to edit it. `applies` is `now`, `host restart`, `dashboard restart` or `next start`. `op: true` rows (budget, routing, tiers, archive empty sessions) are written by their own section's call, not by `PUT /api/config`. `ownerOnly: true` (`claudePath`) is set from the Claude Code section. `hidden: true` means the value holds a path and the request is not from this computer: `value` and `default` are then null. In privacy mode paths in values are shortened.

**`PUT /api/config`** takes `{ "key": "hostMaxManagers", "value": 6 }`, or `{ "key": "hostMaxManagers", "reset": true }` to go back to the default, with `If-Match: <etag>`. It answers the `GET` body plus `change`:

```json
{ "settings": [], "etag": "…", "local": true,
  "change": { "ok": true, "key": "hostMaxManagers", "from": 4, "to": 6, "applies": "host restart", "changed": true } }
```

Refusals: 403 for read-only, a forbidden origin, a bad token, a request not from this computer (`code: "local-only"`) or an agent session; 400 for a missing key, a missing `value`/`reset` or a value outside the allowed range; 404 for an unknown key; 409 for an `op` or `ownerOnly` key; 412 when `config.json` changed since the etag; 428 without `If-Match`. Nothing is written on a refusal.

**`GET /api/update`** (read-only, cached for an hour; `?fresh=1` asks again) is the About block's check for updates:

```json
{ "current": "3.12.2", "latest": "3.13.0", "newer": true, "url": "https://github.com/<repo>/releases/tag/v3.13.0" }
```

When the check fails, `latest` and `url` are null and `error` says why. The answer also carries `install: { ok, why? }`: whether Update may run here now (`why` says so for a source run, the app's own copy or sleep mode).

**`/api/update/run`** is the Update button's server side. `GET` returns `{ run, supervised, openShells }`; `run` is the state of the last update (`phase`, `step`, `done`, `total`, `from`, `to`, `pid`, `error?`, `hostLine?`), read from `~/.claude-manager/run/update-run.json`, which a detached helper (`claude-manager update --progress-file …`, log in `logs/update.log`) writes about 4 times a second. Phases: `starting`, `checking`, `downloading`, `restarting` (the engine, with chats and workers kept), `ready`, then `done`; or `done-by-hand`, `rolled-back`, `failed`. `POST` starts it (202) and is accepted from this computer and from your own ssh tunnel to it, never from a paired device, a proxied request or an agent (403); 409 when an update is already running, or when this copy can't be updated here. `/api/session` reports `version`, so the page can wait for the new one.

The helper downloads, checks the SHA256 and swaps the binary (the old one stays at `<binary>.prev`), makes it live without restarting the dashboard, and then, for a dashboard run by the service, the dashboard exits with 75 and the service starts the new one. If the new version does not answer within 60 s, the helper puts `.prev` back and restarts the service on it (rolled-back). `claude-manager update` in a terminal and the helper share one lock (`run/update.lock`), so two updates never run at once (409); a lock left by a dead process is taken over. A release older than what is installed is never installed, and `<binary>.prev` is deleted once the new version answered. An agent that POSTs here from a shell is stopped by the protection hook, like the other write routes. A dashboard started by hand is not restarted: the binary and the engine update, and the state says to restart the dashboard yourself.

**The Update button** is in the sidebar footer (when a newer release can be installed here) and in Settings › General › About, where a copy that can't update says why. It asks first (open dashboard terminals close; chats and workers keep running), shows the step and a download bar by polling `GET /api/update/run` every 500 ms, and reloads once `/api/session` reports the new version (after 120 s it reloads anyway). A rolled-back or failed update shows its reason; on a dashboard started by hand the note says to restart it from its terminal.

## The Machine page

`#/machine` shows how loaded this computer is and what Claude Code and claude-manager keep on it. Windows isn't supported.

- **Run in the background.** Installs, starts, stops and restarts the dashboard as a launchd or systemd service. See [service.md](service.md).
- **Now.** Live RAM, memory pressure, swap, load and free disk per volume. Values that can't be read show "—".
- **Processes.** Grouped as claude-manager, Managers, Your sessions (never stopped from here), Leftovers and Zombies. Only leftovers whose owner is clear get **Stop** (and **Stop all**): a host that isn't the live one and has no children, an orphaned MCP server, a leftover from an exited manager, a claude detached to init (with a scheduled-job warning), and an orphaned headless Chrome or bun process. Stopping sends SIGTERM, then SIGKILL after 3 s only if it is still the same process.
- **Disk use.** Per area and per project. The scan runs in the background, is kept until you rescan, and refreshes after cleanups. node and bun cache sizes aren't measured (a hint row shows the commands), and the temp dir and scratchpads aren't cleaned.
- **Cleanups.** One tap each for transcripts, file history, shell snapshots, debug logs, legacy dirs, plans, paste cache, session env, superseded plugin versions, forgotten vault copies and claude-manager leftovers.
  - Everything goes to a trash you can restore from for 7 days (fixed). Space is freed when the trash empties, or right away with **Empty trash**.
  - Cleanups follow Claude Code's `cleanupPeriodDays`: the largest across scopes, or the managed value. They are blocked when a settings file doesn't parse.
  - They never touch active or recent (24 h) sessions, `memory/`, `backups/`, history or credentials.
  - Restored files keep their content and get a fresh date, so Claude Code's own sweep doesn't remove them again. A batch interrupted by a crash or a full disk is still restorable.
  - A cleanup is refused when the trash would be on another disk.
- **Chat images.** How much space the images in chats take: what chats show, **Deleted images** (the ones you deleted, kept 30 days for Restore), images no chat shows any more (removed after 7 days), previews and the total on disk. "Deleted images" is not the **Trash** panel above, which holds only what the cleanups moved. Below are the projects by size (**Show chats** lists a project's chats, each linking to its chat) and the biggest images, each with **Locate**, which opens its chat at the message. A chat that is not open is reopened the way the sidebar reopens a past chat; one whose history is gone says so and links to the project's other chats. To delete one image, use the chat's Files card.
  - **Empty deleted images** permanently deletes the images you deleted from chats, after a confirm that shows the size.
  - **Delete older than…** previews exactly what goes (up to 100 files, with why each goes) and how many a chat still shows and are kept, then **Delete permanently**. An image no chat shows goes only once it was found so at least 7 days earlier. Archived chats keep their images. This one can't be undone.
  - Neither ever removes a deleted chat or its images: the panel and the preview show them as "N images (X MB) held by deleted chats; freed when those chats are purged" (after 30 days).

Writes need the dashboard token and are off in `--read-only` mode.
