# Divisions

A division is a team inside your team: a name, a purpose and a roster of agents. Each division gets its own manager, `<id>-manager`, and that manager can only see and use the agents on its roster (Claude Code's `Agent(...)` allowlist enforces it). Without divisions you have the implicit **Default** division, which is the whole team as before.

An agent may sit in several divisions. Hire agents into your team first (`claude-manager hire`, `claude-manager market hire`), then assign them.

## Dashboard

- **Divisions** page: create a division from a template or blank, edit its purpose, rules and scope, assign and unassign agents, delete it.
- Pick a division when you start a manager.

## CLI

```bash
claude-manager divisions                                   # list divisions, rosters, project defaults
claude-manager divisions add web --template frontend       # or --purpose, --rules, --scope
claude-manager divisions assign web my-plugin-code-reviewer
claude-manager divisions unassign web my-plugin-code-reviewer
claude-manager divisions edit web --purpose "UI work"      # empty text clears a field
claude-manager divisions default web                       # default for this project (--project <dir>)
claude-manager divisions rm web
claude-manager run --division web "fix the layout"
```

Without `--division`, `run` uses the project's default division.

## Templates

software-delivery, frontend, backend, docs, ops-release, rnd and security. If a template names an agent you have not hired, `divisions add` prints `hire to fill: ...`.

The security template has red, blue, purple and white teams. Yellow, green and orange are optional labels only. Red-team work needs a written scope that you approved.

## Limits

A roster over 15 agents shows a warning. Over 30 it is refused.

If you edited a division manager file by hand, `divisions rm` keeps it and tells you where it is.

Run `claude-manager guide divisions` for the full options.
