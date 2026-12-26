# Controlling the app from the command line

Everything the dashboard shows or changes has a command. The commands run the same code as the pages, inside their own process, so the dashboard does not have to run. `claude-manager <command> --help` prints the exact syntax, generated from the same table the parser uses.

```bash
claude-manager app list                                     # every operation with its inputs
claude-manager agents create --name ui-ux --description "Designs layouts" --tier work
claude-manager agents edit coder --tier basic
claude-manager agents create --name shot --description "Takes screenshots" --skills screenshot,pdf
claude-manager agents edit shot --skills none               # clear the preloaded skills
claude-manager managers list
claude-manager managers message <id> --text "Run the tests again"
claude-manager claude set --key language --value Indonesian --scope user
claude-manager machine cleanup --item plans --dry-run       # shows what would move to the trash
claude-manager app change sessions.forget --ids <id> --yes
claude-manager config list                                  # every setting: value, range, default, meaning
claude-manager config set hostMaxManagers 8
claude-manager usage                                        # this project, last 30 days
claude-manager usage --since today --by agent --json
claude-manager open claude --tab memory                     # open the dashboard there
claude-manager open --app                                   # the whole dashboard as an app (docs/app-window.md)
claude-manager open --list                                  # every page, where it is, which command does the same
```

`agents create --prompt` also takes an agent `.md` file: its front matter gives the description, tools, skills and model unless a flag sets them.

## Commands

| Command | What it covers |
| --- | --- |
| `agents` | list, show, create, edit, enable, disable, delete |
| `managers` | list, show, transcript, start, continue, message, interrupt, stop, resume, forget, rename, default, mode, model, checkpoint, host-start, approvals |
| `claude` | settings, env names, skills, commands, plugins, MCP, hooks, CLAUDE.md |
| `machine` | system, processes, disk use, cleanup, trash, kill |
| `privacy` | privacy mode of the running dashboard (the one command that needs it running) |
| `app read`, `app change` | every operation above, and tiers, budget, projects, sessions, usage, devices, service, workers, brain, decisions, audit, one task by its number (`app read tasks.show T-12`), and the task inbox: `tasks.inbox`, `tasks.file`, `tasks.doc-new`, `tasks.promote`, `tasks.close` |
| `config` | list, get, set, reset any setting |
| `usage` | tokens, requests, estimated cost and top consumers |
| `open` | the address of any page, tab or record |

## Rules

- A command that is hard to undo prints what it changes first and needs `--yes` (on a terminal it asks). `--dry-run` checks and shows, and changes nothing.
- `--json` answers one line: `{"ok":true,"op":...,"result":...}`, or `{"ok":false,"error":...}`. Exit codes: 0 done, 1 failed or refused, 2 wrong usage or `--yes` missing.
- A change made from an agent session is one notice under "What happened" on the Protection page (`app read audit.list`), rule `manager-change:<operation>`. The host records the same sender.
- A message or start prompt sent through a command carries its sender and is never read as the owner's order.
- `managers start` in a project that already has a live manager (running, waiting or suspended) starts nothing: it prints one line naming that manager ("office · shop is already running in this project.") and exits 1. Add `--new` (or `--yes`) to start another one anyway. Archived chats don't count. A start that continues the project's default manager is not refused.
- These stay with the owner: answering approvals and permission requests, the "Needs you" list (`/api/needs`: reading it, answering a question, Undo, putting something off, closing finished requests; a manager uses its `owner_question` tool, which takes a question only with a reason, `because`: `money`, `cannot-undo`, `only-you-know` or `your-taste`, and what it `tried` first; for a choice between designs it may add `pictures`, one picture file per option, 2 to 4, from the folders a proof picture may come from), what happened while you were away (`/api/since`), the Overview's suggestion and its answer (`/api/habits`), pairing a phone, the values of environment variables, skip permissions, a new `allow`, weakening a cell, and uninstalling while cells are set or protection is on. The owner's own command asks in the terminal before it loosens anything. Everything else a manager may change. Protection and sleep mode keep their own commands (`protect`, `policy set`, `sleep`).

## Usage numbers

`usage` imports new transcript lines first, then uses the dashboard's own queries. A project counts its folder and everything under it, worktrees included. Costs are estimates at API list prices. The report says when the data was imported and when the last request was; if the import fails, it answers from the data it has and says so.

## From a host manager (MCP)

A manager the host started has four tools: `app_read`, `app_change`, `usage` and `open_link`. `app_read` with `op: "list"` lists the operations. A destructive `app_change` only shows what it would do until `confirm: true`.
