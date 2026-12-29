# CLI reference

`claude-manager --help` groups the commands as Setup, Permissions, Managers, Analytics, Maintenance and Control the app ([control.md](control.md)). `claude-manager <command> --help` (or `help <command>`) shows the options of one command. Permissions are in [policy.md](policy.md) and managers in [managers.md](managers.md).

## Role setup

```bash
claude-manager install                        # writes to ~/.claude (user scope)
claude-manager install --scope project        # writes to ./.claude instead
claude-manager install --main-agent manager   # also make manager the main session agent
claude-manager install --no-link              # do not put claude-manager on PATH (~/.local/bin); update takes it too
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

`roles edit <name>` takes `--description`, `--tier`, `--pin <model>`, `--default`, `--tools <A,B|all>`, `--disallowed-tools <A,B|none>`, `--color <name>`, `--prompt-file <path>`, `--reset [all|field,...]`, `--enable` and `--disable`. `--tier`, `--pin` and `--default` are mutually exclusive, and so are `--enable` and `--disable`. Every value on a preset role is an overridable default: `--reset` puts one field (or `all`) back.

Share an agent as one file, and install one ([agent files](market.md#agent-files)):

```bash
claude-manager export coder                     # writes ./coder.agent; --out <path>, --force replaces an existing file
claude-manager hire ./coder.agent               # your own file: preview, then installs
claude-manager hire ./coder.agent --as coder-copy --yes
claude-manager hire ./coder.agent --allow-downgrade   # the file is older than your copy
```

`hire <path>` also takes `--divisions`, `--accept-code` (a file with code), `--keep|--take` (an edited copy) and `--accept-new-tools`. Your own file installs after the preview with no question; code, an edited copy or new tools still need their flag (or an answer on a terminal), and an agent only gets the command to run. Market and plugin agents still ask.

`install` and `uninstall` accept `--dry-run` to show changes without writing. `uninstall --scope project` reverts the project install. Files you edited after installing are kept and reported. `install` and `update` promote the binary, recompile the policy snapshot and restart the host and an installed service; both refuse while sleep mode is on.

## Analytics

```bash
claude-manager sync                                       # import new transcript lines into the local DB
claude-manager stats                                      # by model, last 30 days
claude-manager stats --by role --since 7d
claude-manager stats --by day --since 2026-11-01 --project my-app --json
claude-manager dashboard                                  # http://127.0.0.1:5757
claude-manager dashboard --port 8080
claude-manager dashboard --read-only                      # disable all writes (UI hides controls, API returns 403)
claude-manager dashboard --privacy                        # hide machine details for screenshots (see docs/dashboard.md)
```

- `stats --by` takes `model`, `role`, `project`, `day` or `session` (default `model`).
- `--since` takes `7d`, `24h` or a date (default `30d`). `--limit` caps rows (default 20).
- `--project` matches projects whose path contains the text.
- `stats` syncs first, so a separate `sync` is optional.

## Role evals

```bash
claude-manager eval run --quick --label routine            # routine check: 1 trial of the key task per role
claude-manager eval run --trials 3 --label base --estimate # print the cost estimate and stop
claude-manager eval run --trials 3 --label base --yes      # the full set; calls the real model and costs money
claude-manager eval list
claude-manager eval compare base prompts-v2
```

- Each trial runs one role on a sandbox copy in a temp folder, runs the task's checker and measures success, work tokens, wall time, turns, full-suite runs and polls. Trials run 4 at a time by default (`--concurrency`).
- `--quick` is for routine checks: one trial of the most telling task per role. It is indicative only and `compare` only sets quick runs against quick runs, never against a full run. Any other single-trial run is a smoke run: saved, never compared.
- A run of 2+ trials prints an estimate from past runs first (work tokens, cost, time), and any run needs `--yes` when its estimate passes $3.
- While running it prints `[expect] <seconds>s` once and `[progress] <done>/<total> eta <seconds>s <task>#<trial>` after each trial.
- Compare wall time only between runs at `--concurrency 1`. `--aa-of <id>` marks a repeat of an unchanged run; `compare` then marks changes inside its noise floor.
- Results: `~/.claude-manager/evals/<run>/{trials.jsonl,summary.json,reports/}` (each trial's final report, masked, 8 KB).

## Projects and sessions

```bash
claude-manager projects list                  # projects with usage, hidden ones left out
claude-manager projects list --hidden         # the hidden list
claude-manager projects hide ~/old-work /tmp  # hide a project and everything under it
claude-manager projects unhide ~/old-work     # show it again (a path under a hidden parent stays hidden)
claude-manager projects private ~/secret      # keep a project out of the global brain (hidden projects count as private too; an agent may do this)
claude-manager projects public ~/secret       # undo it (only you, in a terminal; an agent is refused)
claude-manager projects add <dir>             # add a folder as a Workspace project (also File › Open Folder… in the app)
claude-manager sessions list --archived       # archived sessions; drop --archived for the active ones
claude-manager sessions archive <id...>       # hide sessions from the dashboard (reversible)
claude-manager sessions unarchive <id...>
claude-manager sessions forget <id...> --yes  # delete archived sessions from the database; transcripts are kept
claude-manager switch backend                 # this manager becomes the backend division's manager (same conversation)
```

Hiding and archiving change only what the dashboard lists. `sessions forget` is permanent and needs `--yes` when not on a terminal. See [Privacy](privacy.md).

`switch <division>` restarts a host manager after its current turn as `<division>-manager` on the same session (`--manager <id>` picks another one). For a session in your own terminal it makes the division the project's default, which writes `"agent": "<division>-manager"` to `.claude/settings.local.json`, and prints: type `/restart` in that session to continue the conversation as that manager. A session started with `--agent` keeps its agent on `/restart`: type `/exit`, then run `claude --continue`. `--force` replaces an `agent` you set yourself (a backup is kept).

## Owner orders

```bash
claude-manager orders              # active owner orders (add --json for machine output)
claude-manager orders clear        # revoke every order now
```

An order is recorded when you type an explicit command such as "push to origin" in a session, and honoured only after claude-manager verifies a human typed it. Until that session ends or you revoke it, it lifts push or control for that main or manager session and the workers it sends in that session. Orders only exist while protection is on. See [policy.md](policy.md#grants-orders-and-the-24-h-allow).

## Protection, sleep and decisions

```bash
claude-manager preset                                       # the active one and the list: auto, manual, accept-edits, plan, skip and your own
claude-manager preset use plan                              # the starting mode of new sessions; also show, create, edit, delete, undo
claude-manager protect [ask|manager|off]                    # show or set the mode (default off: never asks or denies)
claude-manager policy set <agent> <capability> <allow|ask|deny|default>  # your own choice for one cell, in every mode
claude-manager policy show                                  # the mode and the cells you set
claude-manager policy audit --since 7d                      # what was asked, denied or noticed
claude-manager sleep on --until 07:00                       # managers the host starts
claude-manager sleep on --all                               # every Claude Code session on this machine
claude-manager sleep on --for 8h --reason "why"            # a manager too: managers scope, at most 24 h, reason required
claude-manager sleep off [--reason "why"]                   # a manager may wake any sleep
claude-manager sleep status
claude-manager sleep report [--last]
claude-manager decisions list [--project] [--decision <d>] [--limit 20]
claude-manager decisions add --worker <row> --decision <d> --reason "<why, 10+ chars>" --risk <level> \
  --reversible yes|no --outside-project yes|no --secrets yes|no
claude-manager grant <row> <cap,...> --reason "<why, 10+ chars>" --risk <level> --reversible yes|no [--ttl <min>]
claude-manager grant list
claude-manager grant revoke <id>
```

`decisions` is the append-only log of manager decisions on worker permission needs. `grant` is `grant_worker` for an interactive manager session: it lifts this session's workers on `<row>` inside the delegation scope and records the grant; it counts only while protection is `manager`. With protection on, a worker that runs it asks you. See [policy.md](policy.md).

## Service

```bash
claude-manager service install | status | start | stop | restart | uninstall
claude-manager service logs [-n 50] [-f]
```

Runs the dashboard under launchd, systemd or a Windows scheduled task. See [service.md](service.md).

## Guide and the Claude Code skill

```bash
claude-manager guide                  # who you are here, workers, agents, current state, what you can do
claude-manager guide blocked          # a topic: what to do, with examples that work as they are
claude-manager guide grant --json     # one command, for scripts
```

`guide` is read-only and offline, and works without the host. Host managers have the same text as the `guide` tool. A wrong command or flag prints a `Try:` line with the correct one.

A user-scope `install` (and each update) also writes the Claude Code skill `~/.claude/skills/claude-manager/SKILL.md`, so a session knows it is the manager and looks commands up before using them. A skill of your own with that name is never replaced, one you edited is kept, and `uninstall` removes only the file it wrote. It also writes the `/division` command, `~/.claude/commands/division.md`, under the same rules ([Divisions](divisions.md#division-in-claude-code)).

## Browser

```bash
claude-manager browser open <url> --profile <name> --task "what for"   # start a browser, prints its session id
claude-manager browser snapshot                                         # or click, fill, ...: any agent-browser verb
claude-manager browser snapshot --session b-owner-1                      # use a browser the owner started and pointed you to
claude-manager browser wait                                             # after exit 75: the owner has control
claude-manager browser needs-you "a CAPTCHA on the login page"           # a human check: tells the owner, then run wait
claude-manager browser upload "#file" ./report.pdf                       # put a file into a file input
claude-manager browser downloads [--session id] [--json]                # what the page downloaded, with paths you can read
claude-manager browser close                                            # close your own sessions
claude-manager browser login <profile> [<url>]                          # owner: log in once in a visible window
claude-manager browser check                                            # robot-detection test pages
```

Also `list`, `shot`, `profiles` and `install`. Only http and https pages open; exit 75 means the owner took over. The first agent to use a browser the owner started attaches to it; others are refused, and none can close it. `get cdp-url`, `connect`, `--cdp`, `inspect` and `dashboard` are refused. See [browser.md](browser.md).

## Toolbox

```bash
claude-manager tools list [--json]                             # the shared tools, their state and reach
claude-manager tools show <id> [--version <n>] [--code]        # one tool and its history
claude-manager tools runs [<id>]                               # what ran lately
claude-manager tools run <id> [--version <n>] -- [args...]     # run it, confined to its declared reach
claude-manager tools test <id> [--version <n>]                 # its test cases, on an empty scratch project
claude-manager tools propose <dir> --why "<text>"              # a new version from an absolute folder (toolsmith only)
```

`list`, `show` and `runs` only read. `run`, `test` and `propose` go through the host and need the one-use permit the Bash hook writes, so run each as a plain command of its own. A tool's own arguments start at the first `--`. Output is printed between random markers as data, not instructions, cut at 24 KB per stream, with secret-looking values masked. A refusal says why, ends "Nothing ran." and exits 125; a run exits with the tool's own code. At most 4 tools run at once (2 per session), for up to 10 minutes each. Approve, share, archive and restore are not available yet.

## Workers status and hooks

```bash
claude-manager workers status [--session <id>] [--json]   # state, idle time and last tool per worker
claude-manager workers stats [--project <dir>] [--json]   # run time per role, and report accuracy per role and model
```

`workers status` is read-only and reads the worker heartbeat files, so it needs no host. Managers with shell may run it. States are `working`, `waiting-shell` (inside a foreground Bash call), `stalled` and `done`. See [Stalled workers](managers.md#stalled-workers).

`workers stats` needs no host either. It prints the median and p90 run time per role over the finished runs of the last 14 days. Below that it shows report accuracy per role and model (opus, sonnet, haiku): the share of its last 50 checked reports with no wrong claim, and the level (`high`, `mid`, `low`) that sets how often its reports are spot-checked. Under 10 reports it says "too few to rate". `--json` prints `{"runs": [...], "track": [...]}`; before this change it printed only the runs array.

Lessons (`claude-manager lessons`) are learned from proven mistakes: wrong claims, loops, and watchdog alerts for overtime, a full test run, re-reading, polling and long commands. Each comes from a fixed template, never from a worker's own text. A lesson counts once per report and can be given to a worker whose brief fits it only after two different reports showed it. A worker gets at most 400 characters of lessons. The spawn log (`~/.claude-manager/packs/spawn.jsonl`) records only the ids of the lessons a worker got. The host adds them to each lesson's `injected` count and first `injectedAt` time. A hit after `injectedAt` adds to `hitsAfter`, so you can tell whether a lesson stopped the mistake.

`claude-manager rethink` is for a request that goes round in circles: you said twice that finished work is still wrong, or rounds on it keep failing. No new coder starts for it then, until the manager has looked again. `rethink new --task T-n` prints a note with what is known filled in; `rethink save --task T-n --file <path>` (or `--file -` for stdin) checks it, its links included, and saves it. The next coder is told the way on trial and what failed before. `rethink result` says how the way went, `rethink try` starts another one, and `rethink skip --task T-n --why "<sentence>"` says it is no loop, once until the next note. `rethink list` shows the notes. A worker may only run `rethink list`. The other roles always start, and when the host is down nothing is held.

The hooks that `install` writes into Claude Code settings are internal: `claude-manager hook <name>`. Two groups are new in 2.1.0: `hook subagent-beat` (SubagentStart) and `hook subagent-stop` (SubagentStop). They record worker heartbeats, are installed automatically and are removed by `uninstall`.

## Brain notes

```bash
claude-manager brain list [--json]                 # every project's notes, then this project's
claude-manager brain search <words...> [--json]    # notes holding every word, archive included
claude-manager brain add "<text>" [--section <s>] [--pin]
claude-manager brain edit <id> "<text>"            # g<n> = global note, b<n> = project note
claude-manager brain rm <id>
claude-manager brain pin <id> [--off]
claude-manager brain move <id> [--section <s>]     # between global and this project
claude-manager brain export                        # every note as JSON (redirect it to a file): section, why, pin, times, source
claude-manager brain import notes.json [--dry-run] # add what is missing; keeps sections, why and pins
```

`--global` limits `list`, `search` and `add` to notes for every project; `--project <dir>` picks the project (default: this directory). Notes are loaded at the start of a session within a budget (Global 1000 and Project 1600 characters); pinned notes always load, and the rest wait in the archive, where `search` finds them. Managers use the same command, and each note records who wrote it. `export` and `import` move notes to another machine: `import` skips notes already present (same layer, section and text), so it is safe to run twice; the importer becomes the writer, and a task marked done is gone from the brain, so only open tasks travel. `doctor` warns when a project's notes no longer fit the budget. See [Project brain](managers.md#project-brain).

Each manager's first message also holds a short map of the other projects on this device (name, last activity, manager and goal; at most 600 characters). Managers can read another project's notes with the MCP tool `brain_recall {query, project?, limit}` (read-only, at most 20 hits, never your own project, never a private or dashboard-hidden one, and it records no use). A manager never acts on another project unasked.

Managers work in the terminals of their project (the Terminal tab) with the MCP tools `terminal_list`, `terminal_read {terminal, lines?}` (the last 80 to 400 lines as plain text), `terminal_open {name?}`, `terminal_run {terminal?, command}`, `terminal_suggest {terminal, command}`, `terminal_interrupt {terminal}` and `terminal_rename {terminal, name}`; a terminal is named by its id (`sh-xxxxxxxx`) or its name. They need the dashboard running and use no extra approval step. A terminal a manager opens is its own: a read-only log tab with the manager's call name (nothing you type there reaches a process). `terminal_run` (default that terminal, opened when the manager has none) judges the command as the one complete Bash command it is, with the same rules as the Bash tool (a push, deploy, secret read or delete is refused with that rule's reason). It then starts a fresh `bash --norc --noprofile -c '<command>'` process of its own, never a keystroke in a shell: UTF-8, no input (stdin is `/dev/null`), a plain environment without the dashboard's variables, output capped, and a timeout (`timeoutSec`, 120 by default, 600 at most) that ends the command and everything it started. Nothing carries over from one run to the next (no function, alias, variable or directory), and one command runs per terminal at a time. Its output streams into the tab, and a run that lasts longer than a few seconds answers `running` and is read with `terminal_read`. In your own terminals a manager can only read (secrets masked), `terminal_suggest` (a chip above the terminal with Run, Copy and a close button; the agent never types it, you decide; the latest three, kept 30 minutes) and `terminal_interrupt` (ctrl-c); it types nothing else there. A manager only reaches terminals of its own project, and the dashboard checks this for every caller. Every call is in the audit log (`manager-change:terminal_run` and so on, with the terminal and the first 80 characters, refusals as `deny`), and you see a short "beo ran: ..." or "beo suggests: ..." note on the Terminal tab.

## Secrets

```bash
claude-manager secret set noc-sudo --note "noc-1 sudo password"   # owner only; the value is typed hidden, or piped on stdin
claude-manager secret list                                        # names, notes, created, last used; never values
claude-manager secret exec noc-sudo --env SUDO_PASS -- ssh noc-1 ./deploy.sh   # value in $SUDO_PASS (default SECRET)
printf %s "$X" | claude-manager secret exec noc-sudo --stdin -- sudo -S true   # value on the child's stdin
claude-manager secret rm noc-sudo                                 # owner only
```

A secret is stored once and used by name, so its value stays out of briefs, prompts, transcripts, logs and command lines. Names are `[a-z0-9][a-z0-9-_.]{0,63}`. On macOS the value lives in the login keychain, named by its path `~/Library/Keychains/login.keychain-db` (service `claude-manager`, passed to `security -i` on stdin, never in argv); when that keychain is locked or can't be written from this session, it goes to the file store below instead, and Settings › Telegram and `doctor` say which store is in use and why (see [Troubleshooting](troubleshooting.md#secrets-are-saved-in-the-file-store-on-macos)); on Linux in `secret-tool` when present, else in `~/.claude-manager/secrets/<name>` (mode 600, folder 700). Windows is not supported yet and says so. `~/.claude-manager/secrets.json` holds names, notes and dates only. There is no `secret get`.

`secret exec` returns the command's exit code and replaces the exact value with `***` in its stdout and stderr, also when a chunk boundary splits it. The value is also replaced in its base64 (standard and URL-safe), hex (either case) and URL-encoded forms, and binary output passes through unchanged. A command that re-encodes it any other way (reversed, split by its own text) is not caught, so run only commands that use the value. Each `exec` adds one line to the audit log (secret name, program name, who; never the value or the arguments). Prefer `--stdin` over `--env`: an environment variable shows in `ps eww` and in `/proc/<pid>/environ` for as long as the command runs, and every child it starts inherits it, while stdin is read once and leaves no trace. Managers and workers may `list` and `exec`; `set` and `rm` are refused for them, and for anyone without a controlling terminal: run them yourself at a terminal (the value may still come from stdin). On Linux the file store never follows a symbolic link: a link at `secrets` or at a secret's name makes the command fail. With protection on, direct reads of the store (`security find-generic-password`, `secret-tool lookup`, files under `~/.claude-manager/secrets/`) count as touching a secret, and `secret set` / `secret rm` from an agent session ask the owner.

## Sounds

```bash
claude-manager sounds                          # the sound of each event, and the volume
claude-manager sounds list                     # sounds you can pick: claude-manager's, the system's and your own
claude-manager sounds set confirm system:Glass # events: see below; "off" turns one off
claude-manager sounds volume 0.5               # 0 to 1, default 0.7
claude-manager sounds test chat                # play an event's sound, or any sound id, now
claude-manager sounds add ./ding.mp3           # copy a file into ~/.claude-manager/sounds/ and print its id
claude-manager sounds adopt                    # move your own afplay/paplay/aplay hooks here
```

Each event has its own sound, or off:

| Event | When | Starts with |
|---|---|---|
| `confirm` | Claude asks for permission | `app:needs-you` |
| `request` | a message needs your yes or no in Inbox | `app:needs-you` |
| `message` | any other message for a manager | `app:message` |
| `chat` | a private chat message | `app:chat` |
| `report` | a report appears: a main session's turn closes with a text | `app:message` |
| `turn_end` | a turn ends while workers still run | off |
| `all_done` | a turn ends and no worker is left running | off |
| `browser_open` | an agent opens a browser | a system sound |

On a machine without a display every event starts off. If `message` was off before `request` and `chat` had a sound of their own, these two stay off until you pick one.

Messages that arrive within 10 seconds ring once; only a `request` still rings after a softer one. A message that a manager answered by itself, or that Central only read, rings `message` at half the volume. The card of one that Central only read stays until you close, open or answer it. Muted people and conversations, quiet hours and sleep mode are silent.

Every event also rings in the dashboard page open on another device (a laptop browser, a phone), with the sound and volume you picked; a sound that browser cannot read is replaced by claude-manager's own. It rings there when the computer the managers run on plays it, or would if it had a player, in one tab per browser, after one click on the page. A closed page or a locked phone stays silent. A page on that computer itself (`localhost` at port 5757) adds no second sound.

A turn end plays one sound: `all_done` if it has a sound of its own and no worker is left running; else `report`, when the turn closed with a text and you are not asleep or in quiet hours; else what follows for `turn_end` and `all_done`. A `turn_end` sound you picked before the `report` sound existed is used for reports too, until you pick one. Short notes between work steps do not ring.

`confirm` comes from the `PermissionRequest` hook, which fires the moment the dialog opens. `turn_end` plays when a main session's turn ends while its workers still run, and `all_done` when it ends and none of its workers is left running (it plays instead of `turn_end`). With no `all_done` sound set, that moment plays the `turn_end` sound, so setting only `turn_end` is heard at every turn end without a report sound; set `all_done` to hear something else when everything is done. A worker's own stop never plays a sound. If the workers cannot be read, the turn counts as `turn_end`. Background shell tasks are not tracked, only workers.

A sound id is `app:<name>` for one of claude-manager's own (`app:chat`, two quick notes; `app:message`, one soft note; `app:needs-you`, three rising notes), `system:<Name>` (macOS `/System/Library/Sounds`, Windows `C:\Windows\Media`, Linux freedesktop sounds when present) or `custom:<file>` for a file in `~/.claude-manager/sounds/` (mp3, wav, aiff, m4a, up to 5 MB). The sound plays on the computer that runs Claude Code: `afplay` on macOS, PowerShell's `MediaPlayer` on Windows, the first of `paplay`, `pw-play`, `aplay` or `ffplay` on Linux (mp3 and m4a need `ffplay`). `install` adds the two hooks (`claude-manager hook sound confirm|stop`, on `PermissionRequest` and `Stop`; an install over an older version replaces the earlier `Notification` one); they start the player in the background and never delay or fail Claude, and do nothing while their events are off. The dashboard's Settings page has the same choices, a test button and an upload.

If you already play sounds from your own hooks in `~/.claude/settings.json` (`afplay ~/.claude/sounds/confirm.mp3` on `Notification` or `Stop`), both would play. `doctor` warns; `sounds adopt` backs up settings.json, copies those files into your sounds, sets `soundConfirm`, `soundTurnEnd` and `soundAllDone` from them (the `Stop` sound is also your report sound, unless you already picked one or turned it off) and removes exactly those hook entries.

## Status line

```bash
claude-manager statusline use standard    # or minimal; "off" hides it and setup never turns it on again
claude-manager statusline status          # what is on, and why it may not show in this folder
claude-manager statusline preview         # both styles with made-up numbers
```

It is the line under the prompt in Claude Code: model, context, limits, sleep, workers, what needs you. In a manager session (`manager` or `<id>-manager`) it adds the division and agent count, e.g. `frontend-manager · Frontend (6 agents)`, and a `Team:` line with the enabled agents in roster order, cut with `+N` to fit (Minimal shows `Frontend (6)` without the Team line). A status line of your own is kept aside and comes back with `use off`. Only the user settings are written, with a backup; `uninstall` restores them. Without a subcommand the command prints the line from Claude Code's JSON on stdin; Claude Code runs that.

## Maintenance

```bash
claude-manager doctor                 # health checks (incl. whether Claude Code is signed in); exits 1 if any check fails
claude-manager update --check         # is a newer release available?
claude-manager update                 # download, verify SHA256, replace the binary
claude-manager update --yes           # when this build is newer than the installed one, run its install
claude-manager whatsnew               # what changed: the latest release plus Unreleased work in this build
claude-manager whatsnew --since 3.20.0  # every change after a version
claude-manager help stats             # show the options for one command
```

`claude-manager <command> --help` shows the same options. `doctor` flags a policy snapshot compiled by another version; run `claude-manager install` to recompile it. It also fixes what belongs to claude-manager itself without asking, including adding `.claude/settings.local.json` to the repository's `.gitignore` (one line, appended) when that file is not ignored.
