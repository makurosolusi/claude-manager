# Divisions

A division is a team inside your team: a name, a purpose and a roster of agents. Each division gets its own manager, `<id>-manager`, and that manager can only see and use the agents on its roster (Claude Code's `Agent(...)` allowlist enforces it). There is always a **Default** division: the team of the plain `manager`. Its name and manager are fixed and it can't be deleted; its team is yours to change like any other.

When you upgrade, Default keeps the team it had (every agent in your pool), so `manager.md` doesn't change. From then on an agent you create, hire or get from a market is installed (plain Claude can still use it) but joins no team until you put it on one: pick divisions while you add it (`--divisions` on the CLI, "Add to team" in the dashboard) or assign it later. Presets that ship in later releases also start on no team.

An agent may sit in several divisions. Add agents to your pool first (`claude-manager hire`, `claude-manager market hire`, `claude-manager agents create`), then assign them.

## Dashboard

- **Divisions** page (`#/divisions`): one card per division, Default first, with its team size, running managers and the projects that default to it. Click a card to open the division.
- **New division** opens a three-step dialog: pick a template or Blank, set the name, purpose, icon and colour (and, for Security, an optional approved scope), then tick the team. Template agents you have not hired yet are listed under "Suggested to hire" with a link to the market.
- **Division page** (`#/divisions/<id>`): **Start manager** in a project folder; the overview (agents, managers running, projects that default to it, set or remove a project default); the team (Remove applies at once with Undo, Add agents opens a picker); settings (name, purpose, icon, colour, approved scope) and Delete. Default's team is edited here like any other; its name and manager stay fixed.
- Pick a division when you start a manager.

When changes take effect: running Claude Code sessions pick up a changed team within a few seconds, so the next delegation uses it. Subagents already running keep the old one. Sessions started with `--add-dir` agent folders or `--disable-slash-commands` need a restart.

## CLI

```bash
claude-manager divisions                                   # list divisions, rosters, project defaults
claude-manager divisions add web --template frontend       # or --purpose, --rules, --scope
claude-manager divisions assign web my-plugin-code-reviewer
claude-manager divisions unassign web my-plugin-code-reviewer
claude-manager divisions assign default my-plugin-code-reviewer  # Default's team too
claude-manager hire my-plugin:code-reviewer --divisions web,default --yes   # add to the pool and to teams in one step
claude-manager divisions edit web --purpose "UI work"      # empty text clears a field
claude-manager divisions default web                       # default for this project (--project <dir>)
claude-manager divisions rm web
claude-manager run --division web "fix the layout"
```

Without `--division`, `run` uses the project's default division.

`divisions default <id>` also writes `"agent": "<id>-manager"` (`manager` for Default) to `<project>/.claude/settings.local.json`, Claude Code's personal, untracked project settings, so plain `claude` in that project starts as the division's manager. It applies to new sessions; a running one keeps its manager until you type `/restart` in it. Your other keys stay, the first write keeps a backup, and removing the default (or the division, or `uninstall`) puts back what was there. An `agent` you set there yourself is never replaced unless you pass `--force`. The file is meant to stay out of git; `git check-ignore .claude/settings.local.json` tells you whether it is.

## Switching a terminal manager

Start terminal managers with plain `claude`, not `claude --agent manager`. To switch division, ask the manager ("use the frontend division") or run `claude-manager switch frontend`. In the host the manager restarts after its turn. In your terminal the command makes Frontend the project's default and prints the one step left: type `/restart` in that session, and the conversation continues as Frontend's manager with its roster. A session started with `--agent` keeps that agent on `/restart`; type `/exit`, then run `claude --continue`. `/resume` inside the session does not switch.

### /division in Claude Code

`claude-manager install` adds a `/division` command to Claude Code (`~/.claude/commands/division.md`; uninstall removes it, and a copy you edited is left alone). `/division` alone lists the divisions: the manager's name, the division, how many bots it has, and `*` on this project's current one. `/division backend` runs `claude-manager switch backend` and shows its result; an unknown name lists the valid ones. Claude Code can't change a running session's agent from a command or hook, so a switch still ends with "type `/restart`". `/restart` needs a native install on macOS or Linux; elsewhere type `/exit`, then run `claude --continue`. Both use `claude-manager divisions --brief [<name>]`, which always exits 0 so the command never aborts. On Windows the command calls the binary by its full path written with `/`, which Git Bash and PowerShell both run; if that path has a space or a shell character (`$`, `&`, a quote...), it calls `claude-manager` from PATH instead, so that folder must be on PATH (the installer adds it). With more than one division the status line shows a dim `/division` hint after the division name; it is the first item dropped when the line is narrow.

## Templates

software-delivery, frontend, backend, docs, ops-release, rnd and security. If a template names an agent you have not hired, `divisions add` prints `hire to fill: ...`.

The security template has red, blue, purple and white teams. Yellow, green and orange are optional labels only. Red-team work needs a written scope that you approved.

## Limits

A roster over 15 agents shows a warning. Over 30 it is refused.

If you edited a division manager file by hand, `divisions rm` keeps it and tells you where it is.

Run `claude-manager guide divisions` for the full options.
