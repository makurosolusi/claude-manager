# Plan: hire external agents, and divisions

Status: ready to dispatch once the owner answers D1–D6 in `ecosystem.overview.md`. Input: `research.divisions.md` (code facts with line numbers are there; not repeated here).
Branch: `feature/hire-divisions`. Each task commits under its own scope after review. Workers don't commit, push or switch branches.

## 1. Vocabulary

| Word | Meaning | Applies to |
|---|---|---|
| Pool | Every agent claude-manager owns: presets, custom roles, hired agents | "My team" tab |
| Hire | Copy an external agent (plugin, project/user file; market in `plan.market-client.md`) into the pool | externals |
| Assign / unassign | Add to / remove from a division roster | pool agents, built-in names |
| Fire | Remove a hired or custom agent from the pool and every roster | hired, custom (presets: disable only) |

## 2. Hire

### Data model
`CustomRole` (`src/config/config.store.ts`) gains two optional fields; old configs stay valid.

```ts
export interface RoleOrigin {
  source: "plugin" | "file" | "market";
  ref: string;            // "plugin-name:agent", absolute file path, or "market-host/author/slug"
  version?: string;       // market only
  upstreamSha256: string; // sha256 of the upstream file body at hire / last "keep mine"
  hiredAt: string;        // ISO
}
export interface CustomRole {
  tier: Tier; description: string; tools?: string[]; prompt?: string;
  origin?: RoleOrigin;
  /** Allowlisted frontmatter carried over verbatim: model, effort, color, maxTurns, skills, disallowedTools, memory, isolation. */
  extra?: Record<string, string | number | string[]>;
}
```

The `origin` record is also the market lockfile (one source of truth, already written atomically with the config). No separate lock file.

### Flow
1. Owner clicks **Hire** on a row in "Plugins & projects" (or `claude-manager hire <ref>`).
2. Server parses the file with `agent-frontmatter` (`src/agents/agent.frontmatter.ts`) and returns a **preview**: local name (default: `plugin:agent` → `plugin-agent`; file → its `name`; checked by `assertRoleName` and against built-in names; on clash append `-2`), tier (from `model`: opus→think, sonnet→work, haiku→basic, else work), tools with risk badges (red: Bash, Write, Edit, WebFetch, any `mcp__*`; missing `tools` = "all tools", shown red), dropped keys (`hooks`, `mcpServers`, `permissionMode`, `initialPrompt`, unknown keys), prompt word count.
3. Owner confirms (optionally edits the name and picks divisions to assign to). Server writes `customRoles[name]` with `origin`, then runs the normal install so `<agentsDir>/<name>.md` is written and recorded in the install manifest.
4. The original stays where it was. Its row shows "Hired as <name>" (match on `origin.ref`). The hired row shows a "Hired from X" badge and is editable like any custom role.

### Upstream tracking
On each catalogue build, for hired rows with `source` plugin/file: read the upstream file (cheap: already scanned by `scanExternals` / `pluginAgents`), hash the body, compare to `upstreamSha256`.
- equal → nothing.
- different → `upstream_changed: true` on the row; detail page banner with Compare (`src/web/lib/line.diff.ts`), **Take upstream** (replace description/prompt/tools/extra, re-run hire mapping, re-baseline) and **Keep mine** (re-baseline only).
- missing (plugin removed) → `upstream_gone: true`, grey note "source removed, your copy keeps working".
Never auto-overwrite. If taking upstream grows `tools`, the confirm dialog repeats the risk badges.

### Not hireable
Built-ins (Explore, Plan, general-purpose…) have no file; they can be **assigned** by name to a roster instead. Plugin agents in subfolders are not scanned today (`agents.origin.ts:24`); out of scope for v1.

## 3. Divisions

### Config model (`config.divisions`, absent = implicit Default)

```ts
export interface Division {
  id: string;            // ROLE_NAME rules, not "default"… except the implicit one
  name: string;          // display
  purpose: string;       // ≤ 200 chars, rendered into the manager brief
  manager: string;       // pool role used as the base manager prompt; default "manager"
  roster: string[];      // pool agent names and built-in names (Explore…)
  rules?: string;        // ≤ 1,000 chars of division-specific brief (security colour rules live here)
  template?: string;     // template id it was created from; UI only
  icon?: string; color?: string;
}
export interface DivisionsConfig {
  list: Division[];
  /** Normalized project cwd → division id used when a manager starts there without --division. */
  projectDefaults?: Record<string, string>;
}
```

Implicit **Default** division: roster = `resolveRoles(config)` (all enabled presets and custom roles, today's list), manager = `manager`, file = `manager.md`. Its rendered output must stay byte-identical to today; a test pins that.

Pool agents hired after divisions exist are added to Default unless the owner unticks "also in Default" in the hire dialog. Firing removes the name from every roster. Disabling a role (`disabledRoles`) hides it from every roster render but keeps the membership.

### Manager binding: per-division file (recommended, D3)
For every explicit division, install writes `<agentsDir>/<id>-manager.md` = `renderRole(manager, roster)` with:
- `## Team` lists only the roster (plus built-ins named in it);
- `## Division` section: name, purpose, rules;
- frontmatter `tools`: the base manager tools with `Agent` replaced by `Agent(<roster…>)`.

Why a file and not a runtime setting: only the agent file lets Claude Code itself block out-of-roster spawns; hosted sessions already start with `--agent <name>` (`pty.argv.ts`, `chat.argv.ts`) and `run --agent` exists, so `run --division frontend` is sugar for `--agent frontend-manager`. Install removes stale `<id>-manager.md` files it owns (manifest sha check, so hand-edited ones are kept and reported as conflicts, as today).

Starting a manager: `--division <id>` > `projectDefaults[cwd]` > Default. The manager header and Managers page show the division chip.

### Spike S1 (before T2 merges; tester, 30 min, isolated `CLAUDE_CONFIG_DIR`)
1. A `--agent x` main agent with `tools: Agent(researcher), Read` asked to spawn `coder`: refused? (expected yes, per docs)
2. Does the refused agent still appear in the Agent tool description? (decides whether we can claim token savings from the restriction; the roster-only `## Team` saves tokens either way)
3. A roster name whose file is missing: what error does the manager see?
4. `Agent(plugin:agent)` with a colon: accepted? (only matters for unhired plugin agents; v1 rosters use hired names)
Write results to `PLAN/spike.divisions-roster.md`. If (1) fails, fall back to prompt-only rosters and say so in the UI ("advisory roster").

### Roster limits
Warn at 15 agents, refuse above 30 (constants `ROSTER_WARN = 15`, `ROSTER_MAX = 30` in `config.divisions.ts`). Reason: every roster line costs ~60–90 tokens per manager turn and selection quality drops with overlapping descriptions.

### Starter templates (`src/divisions/divisions.templates.ts`)
Working with presets only (ship enabled):

| Template | Roster |
|---|---|
| Software delivery | architect, researcher, coder, reviewer, writer, tester, debugger, steward, releaser (= Default) |
| Frontend | architect, coder, tester, reviewer, writer, Explore |
| Backend | architect, coder, debugger, tester, reviewer, Explore |
| Docs | writer, researcher, reviewer |
| Ops / Release | releaser, steward, debugger, reviewer |

Suggested (shipped as templates whose missing agents show as "hire to fill" slots; creating one creates the division with the presets that exist):

| Template | Roster | Rules text (summary) |
|---|---|---|
| Security | slots: red (pentester), blue (detection-engineer, incident-responder), purple (purple-coordinator), white (reviewer as referee, compliance-auditor) | Red work only inside an owner-approved written scope; red and blue never review their own output; purple coordinates, does not attack or defend; white approves scope and closes findings. Yellow/green/orange are optional labels the owner can add (D5). |
| R&D | researcher, architect, writer; slots: prototyper, literature-scout | Spikes are throwaway and labelled; findings go to a written note. |

Roster entries in templates may carry a colour/label (`roster` stays `string[]`; labels live in `Division.labels?: Record<name, string>`), shown as chips in the UI. No other Team Topologies/RACI fields in v1.

## 4. UI

- **Agents → My team (pool)**: hired badge, upstream banner, "In divisions: Frontend, Default" line on the card. Plugins & projects tab: **Hire** button per row, "Hired as X" marker.
- **Hire dialog** (`agent.hire.dialog.tsx`): preview from §2, risk badges, dropped keys, name field, division checkboxes, Confirm.
- **Divisions page** `#/divisions` (sidebar entry under Agents): one card per division (icon, name, purpose, roster avatars, roster count vs limit, project defaults). "New division" → pick template or blank. Division detail: roster list with Unassign, "Assign" picker over the pool (search), rules editor, manager picker, delete (Default cannot be deleted).
- **Start a manager** (Home, Managers): division dropdown, default from `projectDefaults`; "Make default for this project" checkbox.
- States: empty, loading, error, read-only mode (`useWriteMode` false hides writes), phone width.

## 5. CLI

```
claude-manager hire <plugin:agent | path> [--as <name>] [--division <id>…] [--yes]
claude-manager fire <name> [--yes]
claude-manager divisions [list]
claude-manager divisions add <id> [--template <t>] [--name …] [--purpose …]
claude-manager divisions rm <id>
claude-manager divisions assign <id> <agent…> | unassign <id> <agent…>
claude-manager divisions default <id> [--project <path>]
claude-manager run [--division <id>] …
```
Every write ends by re-running install for the changed files (same as `roles add` today) and prints the files changed.

## 6. Tasks

Waves: **Wave 1** T1, T2 (parallel). **Wave 2** T3, T4 (parallel, after wave 1 merged). **Wave 3** T5 docs. S1 runs alongside wave 1.

### T1 hire core (coder, sonnet)
**Owns** `src/config/config.store.ts` (types only), `src/agents/agents.hire.ts` (new: parse, map, preview, name rules), `src/agents/agents.upstream.ts` (new), `src/agents/agents.catalog.ts`, `src/roles/roles.service.ts` (accept `origin`/`extra`; `fireRole`), `src/roles/roles.render.ts` (render `extra` keys), `src/server/agents.hire.api.ts` (new: `POST /api/agents/hire` with `dryRun`, `POST /api/agents/:name/upstream {action}`, `DELETE` reuse for fire), `src/server/agents.types.ts`, `src/commands/hire.command.ts` (new: hire, fire), `src/commands/commands.registry.ts`.
**Tests** `test/agents.hire.test.ts`, `test/agents.upstream.test.ts`, `test/hire.command.test.ts`:
- plugin `p:a` previews as `p-a`, tier from `model`, `hooks`/`mcpServers`/`permissionMode` listed as dropped and absent from the rendered file;
- clash with a preset name → `-2`; invalid name → 400 with message naming the field;
- hire writes `customRoles[name].origin` with the upstream sha and the installed file appears in the manifest;
- upstream edited → `upstream_changed`; keep mine clears it; take upstream replaces the prompt; upstream deleted → `upstream_gone`;
- fire removes config entry, file and roster memberships; firing a preset → 409.

### T2 divisions core (coder, sonnet)
**Owns** `src/config/config.divisions.ts` (new: types, validation, limits, implicit Default), `src/divisions/divisions.service.ts` (new: CRUD, assign, defaults), `src/divisions/divisions.templates.ts` (new), `src/install/install.divisions.ts` (new: render + write/remove division manager files; called from `install.service.ts`, one call line added there), `src/commands/divisions.command.ts` (new), `src/commands/run.command.ts` (`--division`), `src/host/manager.spawn.ts` (resolve division → agent name).
**Tests** `test/divisions.test.ts`, `test/install.divisions.test.ts`, `test/divisions.command.test.ts`:
- no `divisions` key → `manager.md` byte-identical to the current snapshot;
- Frontend template renders `Agent(architect, coder, tester, reviewer, writer, Explore)` and a Team section with exactly those names;
- roster 31 → CliError; 16 → warning in output;
- disabled role absent from every rendered roster;
- removing a division deletes its unedited manager file, keeps an edited one and reports it;
- `run --division x` resolves to `--agent x-manager`; unknown id → error listing ids; project default used when no flag.

### T3 divisions + hire API and UI (coder, sonnet; wave 2)
**Owns** `src/server/divisions.api.ts`, `src/server/divisions.types.ts`, `src/server/api.routes.ts` (register), `src/web/pages/divisions.page.tsx`, `src/web/components/division.card.tsx`, `division.detail.tsx`, `division.assign.picker.tsx`, `agent.hire.dialog.tsx`, `src/web/app.routes.tsx`, `src/web/components/shell.sidebar.tsx`.
**Tests** `test/dashboard.divisions.test.ts` (API: list includes implicit Default; assign/unassign; write guard returns 403 in read-only), `test/web.divisions.test.tsx` (card renders roster count and limit; Default has no delete; hire dialog shows red badge for Bash and the dropped-keys list).

### T4 pool rows and start-manager dropdown (coder, sonnet; wave 2)
**Owns** `src/web/components/agent.card.tsx`, `agents.tabs.tsx`, `agent.actions.tsx`, `agent.default.banner.tsx` (upstream variant), `src/web/lib/agents.owner.ts`, the start-manager form component on Home/Managers (whichever file holds it; T4 owns it).
**Tests** extend `test/web.agents.owner.test.tsx` (hired row stays in My team with badge; original shows "Hired as"), new `test/web.start.division.test.tsx`.

### T5 docs (writer; wave 3)
**Owns** `README.md` (Team section: one paragraph + commands), `docs/agents.md` or the closest existing doc, `CHANGELOG.md` entry.

## 7. QA (tester, isolated `CLAUDE_CONFIG_DIR` and browser profile)
1. Install a test plugin with one agent carrying `hooks`; hire it from the UI; check the dropped-key notice, the written file, the badge, "Hired as" on the original.
2. Edit the plugin file; reload; banner + diff; Keep mine; Take upstream.
3. Create Frontend from the template; `claude-manager run --division frontend "list your team"`; the reply names only the roster; ask it to spawn `releaser` → refused (S1).
4. Set Frontend as project default; start from Home without choosing → Frontend chip.
5. Fire the hired agent → gone from pool, rosters and disk.
6. Light/dark, 375 px, keyboard, read-only mode. Close the browser afterwards.

## 8. Risks

| Risk | Mitigation |
|---|---|
| `Agent(...)` does not restrict as documented | S1 first; fall back to advisory roster with a UI label |
| Hired agent gains owner trust | Dropped keys, risk badges, confirm step; policy per role name starts at the restrictive default |
| Manager-file sprawl | Files only for explicit divisions; stale files removed through the manifest |
| Default output drifts and every install shows `update` | Byte-identical snapshot test |
| Name clash with owner files of the same name | Existing `skipped` logic; hire refuses names already on disk unless managed |
| Template agents that don't exist yet | "Hire to fill" slots; never silently create agents |
