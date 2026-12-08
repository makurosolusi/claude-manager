# Plan: Default division gets a real roster

Owner's report (2026-12-05): creating or downloading an agent puts it on Default automatically, even when nobody hired it, so Default fills up with agents that aren't needed.

## Root cause
Default has no stored roster. Its team is worked out on every read as "every enabled pool role" (`divisions.api.ts:59` `resolveRoles`). Custom and hired roles can't be disabled, so they are on Default from the moment they exist. The same rule is repeated in `install.service.ts:75`, `statusline.team.ts:14`, `divisions.command.ts:41`, `manager.switch.ts:39` and `DEFAULT_NOTE`.

## Decisions (manager, routine calls)
- New config key `divisions.defaultRoster: string[]`.
  - When the key is missing, Default works as before (derived).
  - The first `applyConfig` snapshots the current list: every pool role except `manager`, disabled ones included. It's idempotent, and `[]` stays `[]`.
  - Default's `manager.md` stays byte-identical at migration.
- Created, hired, market and plugin agents are installed (plain Claude can still use them) but join no team unless the flow's "Add to team" picker ticks one. Nothing is ticked by default.
- **Hire** means putting an agent on a roster.
  - **My team** = on any roster, or a division's manager.
  - **Available** = everything else.
- The Default manager's `Agent` tool stays unrestricted; the roster limits only its team brief. *(Open question 1: recommend not now.)*
- UI copy for adding an agent to the pool: "Install". CLI command names don't change.
- Presets shipped in future releases land in Available, not on Default.
- API: `POST /api/agents`, `/api/agents/hire` and `/api/market/hire` accept an optional `divisions: string[]` in the same config write; an unknown id returns 404 and nothing is created.
- CLI: `--divisions a,b` on `hire`, `market hire` and `agents create`. `divisions assign|unassign default <agent>` works.

## Tasks
Full file list: the architect's report, saved in the manager's notes. Two coders, disjoint files:
- **A, server/CLI:**
  - config.divisions, divisions.service, config.apply:151, install.service:75, statusline.team, manager.switch, divisions.command, divisions.api (net change ≤2 lines; the file is already over the route limit);
  - the agents/market hire APIs and CLI flags;
  - docs/divisions.md and docs/dashboard.md;
  - tests.
- **B, web:**
  - agents.owner (tabs by `onTeam`), agents.page, agents.facets, agent.division.dialog, agent.overview.panels, divisions.view, division-detail.page (Team editable for Default), market.hire.flow, agent.hire.dialog, agent.form (DivisionChoice with nothing ticked);
  - web tests.

## Sequencing
Starts after the Settings hub wave merges: agents.owner.ts and docs/dashboard.md overlap with it.

## Acceptance
- Full `bun test` 0 fail and `tsc` clean.
- A legacy config migrates with Default unchanged.
- A new agent lands in Available.
- Screenshots of the Agents tabs, the Default team editor and the hire flow.
- No release; install locally.
