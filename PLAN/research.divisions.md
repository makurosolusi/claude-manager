# Research: external agents ("hire") and company-style divisions

Author: wkr-rnd-divisions-275. Date: 2026-12-02. Status: research only, no code changed.
Legend: **[V]** verified in code or a fetched page, **[E]** my estimate or inference, **[U]** unverified.

## 1. How agents are catalogued today (code facts)

**One catalogue, two kinds of row.** `build()` in `src/agents/agents.catalog.ts:143` merges everything into `AgentRow[]` with `kind` = `preset | custom | external` and `source` = `file | plugin | builtin | unknown`.

- **Managed rows (editable).** `allRoles(config)` (`agents.catalog.ts:180`) returns the 10 `PRESET_ROLES` (`src/roles/roles.presets.ts:41-141`: manager plus 9 workers: architect, researcher, coder, reviewer, writer, steward, releaser, tester, debugger) and the owner's `customRoles`. Custom roles are stored in the claude-manager config, not as files. The `CustomRole` shape is only `{tier, description, tools?, prompt?}` (`src/config/config.store.ts:14-19`). It has no provenance, no group and no version field.
- **External file agents.** `scanExternals()` (`agents.catalog.ts:97`) reads `*.md` (non-recursive, max 256 KiB) from the cwd `.claude/agents`, every install's `agentsDir`, and `~/.claude/agents`. Files the install manifest owns (`manifest.installs[*].files`, `agents.catalog.ts:153`) are skipped. Whatever is left becomes `kind:"external", source:"file"` (`agents.catalog.ts:206-216`). A name already managed is not shown twice; it surfaces as a `shadowed` scope (`:131`, `:199`).
- **Plugin agents.** `pluginAgents()` (`src/agents/agents.origin.ts:26-49`) scans `<installPath>/agents/*.md` of enabled plugins, top level only (a `ponytail:` comment at `:24` admits subfolders are missed). Names are `plugin:agent` (`:42`). Row built at `agents.catalog.ts:218-227`.
- **Built-ins.** `BUILTIN_AGENT_INFO` (`src/roles/roles.builtins.ts`, 7 entries) plus any role seen only in usage rows (`agents.catalog.ts:229-241`).
- **Tabs.** `AGENT_TABS` in `src/web/lib/agents.owner.ts:12-17` = My team, Claude Code built-in, Plugins & projects, Usage. `agentTab()` (`:21-25`) sends built-ins to "builtin", project files and plugins to "plugins", and user-level files in `~/.claude/agents` to "My team" (still `kind:"external"`).

**Why externals are read-only.**
1. Write path: `assertManagedName()` in `src/server/agents.write.api.ts:36-45` returns 409 `"<name> is not managed by claude-manager; edit <file> directly"` for any `kind:"external"` row on PATCH/DELETE. POST (`addRole`, `src/roles/roles.service.ts:79-97`) only writes `config.customRoles`.
2. Data model: all edits are config overrides (`roleOverrides`, `roleModels`, `disabledRoles`, `customRoles`) applied by `applyOverrides` (`roles.service.ts:130-155`). An external has no config entry and no default to reset to (`extras.defaults = null`, `agents.catalog.ts:215`).
3. Ownership: the install manifest (`src/install/install.manifest.ts:21-36`, `InstallRecord.files` with sha256 per file) is the only proof that claude-manager wrote a file. Anything outside it is "someone else's file" by design.
4. The only thing read from Claude Code settings is the deny list (`deniedAgents()`, `agents.origin.ts:52-58`); the dashboard writes no `permissions` (comment `:12-13`).

**Why the manager does not know them.** The manager's `## Team` section is a static string rendered at install time: `renderRoster()` (`src/roles/roles.render.ts:37-41`) lists `resolveRoles(config)` (every enabled preset and custom role). `install.service.ts:76` writes it into `manager.md`. Externals are never in `installable`, so the manager neither sees nor is told about them. Claude Code itself may still surface them to the main agent through the Agent tool [U: not verified how its agent list is built].

**Manager sessions.** Hosted sessions start with `claude --agent <row>` (`src/host/pty.argv.ts:33`, `src/host/chat.argv.ts:60`). So the unit "which manager am I" is already an agent-file name. This matters for section 4.

## 2. "Hire" an external agent

### What Claude Code allows (checked 2026-12-02)
Source: https://code.claude.com/docs/en/sub-agents and https://code.claude.com/docs/en/plugins/components.md and https://code.claude.com/docs/en/plugins/manifest-reference.md.

- **Precedence [V]:** managed settings (1) > `--agents` CLI flag (2) > `.claude/agents/` project (3) > `~/.claude/agents/` user (4) > plugin `agents/` (5). "When multiple subagents share the same name, Claude Code uses the one from the higher-priority location." Project dirs are found walking up from cwd; closest wins. Scanning is recursive; identity comes from the frontmatter `name`, not the filename.
- **Plugin namespacing [V]:** `plugin-name:agent-name`; subfolders add segments (`agents/review/security.md` -> `my-plugin:review:security`). Frontmatter `name` cannot contain `:`. Invoke with `@agent-my-plugin:security-reviewer` or `claude --agent my-plugin:security-reviewer`.
- **Plugin agents are weaker by design [V]:** `hooks`, `mcpServers`, `permissionMode` (and `initialPrompt`) are ignored "for security reasons". The docs' own workaround: "copy the agent file into `.claude/agents/` or `~/.claude/agents/`". That is literally "hiring".
- **Disabling one agent [V]:** `permissions.deny: ["Agent(name)"]` or `--disallowedTools "Agent(name)"`. Disabling the whole plugin is `enabledPlugins` in settings. No per-agent disable inside a plugin other than the deny rule.
- **Restricting what a manager may spawn [V]:** a main-thread agent (`claude --agent`) with `tools: Agent(worker, researcher), Read, Bash` can spawn only those; plain `Agent` allows any; omitting `Agent` forbids spawning. In a subagent definition the list is ignored. This is a hard, native roster limit and the key enabler for divisions.
- **Plugin updates [V]:** each plugin version has its own cache dir; `${CLAUDE_PLUGIN_ROOT}` changes on update. A copy therefore does not follow upstream updates by itself.

### Options

| Option | How | Pros | Cons |
|---|---|---|---|
| A. Copy as custom role with provenance | Parse the external file, create `customRoles[local-name]` (+ new `origin` record: kind, plugin/path, upstream sha256, hired-at). Install writes `<agentsDir>/<local-name>.md` like any managed role. | Fully editable, deletable, tiered, in policy, in manager roster, counted in usage. Fits the existing model (custom roles already render and install). Escapes plugin restrictions (`hooks`/`mcpServers`/`permissionMode` start working if kept; decide policy). | Two copies exist (original and hired). Needs update tracking and a name rule (plugin `a:b` -> local `a-b` because `ROLE_NAME` is `^[a-z][a-z0-9-]{0,39}$`, `roles.registry.ts:9`). `CustomRole` has no `model` alias or `color`/`effort`, so frontmatter must be mapped (color/effort exist as overrides). |
| B. Wrap/override in place | Keep the original file; store overrides keyed by `plugin:name` and layer them on read. | Single source of truth. | Cannot change what Claude Code actually loads (the file is outside our control); an override would not take effect for Claude Code. Rejected. |
| C. Disable original after hiring | Add `permissions.deny: ["Agent(plugin:name)"]` or shadow by name. | Avoids duplicate choices for non-division sessions. | Dashboard has no `permissions` write today (`agents.origin.ts:12`); deny is global, so it hurts other projects. Optional extra, not the core. |

### Recommendation: A, plus update tracking, no automatic disable
1. "Hire" = copy into `customRoles` with a new `origin` field `{source: "plugin"|"file"|"builtin"-no, ref, path, upstreamSha256, hiredAt}` (plus an optional `division` list, see section 4). Local name defaults to `plugin-agent` and is editable.
2. Never touch the original. A hired agent has `kind:"custom"` and a "hired from X" badge. The original stays listed under "Plugins & projects" with a "Hired as <name>" marker (match by `origin.ref`).
3. Update tracking: on each catalogue build compare the upstream file's sha256 with `origin.upstreamSha256`. If it differs, show "upstream changed" with a diff and two actions: "Take upstream" (replaces prompt/description/tools, keeps local overrides if the owner agrees) or "Keep mine" (re-baseline the sha). This reuses the existing `basedOn` / `default_changed` idea (`agents.catalog.ts:186-187`), which already tracks "default prompt changed under my override". Upstream missing (plugin uninstalled) shows "source gone"; the hired copy keeps working.
4. Do not hire built-ins (Explore, Plan, ...): they have no file and Claude Code owns them. Keep them referenced by name in a roster (`Agent(Explore)` works natively).
5. Security: a hired plugin agent becomes owner-trusted code that runs with the owner's tools. Show tools, `hooks`/`mcpServers` presence, and require a confirm step. Drop `hooks`/`mcpServers`/`permissionMode` on hire by default (they were ignored as a plugin agent anyway; keeping the same behaviour is the least surprising). [E]

## 3. Organisational models

### Multi-agent systems (industry/research)
- **Orchestrator-worker (Anthropic).** Lead agent plans and spawns parallel subagents, each briefed with "an objective, an output format, guidance on the tools and sources to use, and clear task boundaries"; multi-agent runs use about 15x the tokens of a chat and token use explained ~80% of BrowseComp variance; prompts carry explicit scaling rules (simple fact-finding: 1 agent; complex: 10+). https://www.anthropic.com/engineering/multi-agent-research-system [V]. This is exactly claude-manager's current shape; it argues for small, bounded teams per task.
- **CrewAI.** A crew = agents (`role`, `goal`, `backstory`) + tasks + `process`; `Process.hierarchical` adds a manager (`manager_llm` or `manager_agent`) who "delegates tasks, and validates outcomes"; delegation is off by default "to give users explicit control". https://docs.crewai.com/en/learn/hierarchical-process [V]. A crew is the closest analogue of a division roster. CrewAI has no manager-of-managers inside one crew [U].
- **AutoGen (AgentChat).** "A team is a group of agents that work together to achieve a common goal": RoundRobinGroupChat, SelectorGroupChat (model picks next speaker), MagenticOneGroupChat, Swarm (handoffs), GraphFlow (workflows); termination conditions. https://microsoft.github.io/autogen/stable/user-guide/agentchat-user-guide/tutorial/teams.html [V]. Teams are peer-chat patterns, not departments.
- **MetaGPT.** Encodes human workflows as Standardized Operating Procedures with an "assembly-line paradigm" that assigns roles and splits tasks. https://arxiv.org/abs/2308.00352 [V abstract]. The concrete roles (product manager, architect, project manager, engineer, QA) are from the paper body, not re-checked here [U].
- **ChatDev.** Specialised LLM agents follow a "chat chain" through design, coding and testing, with "communicative dehallucination". https://arxiv.org/abs/2307.07924 [V abstract]. The virtual-company framing and the documenting phase are from memory [U].
- **Pattern:** every system maps roles onto a software-company workflow (SOPs, phases). None has a first-class "department roster bound to a manager"; that is closer to the human-org literature below, so it would be a differentiator rather than an imitation.

### Human-org standards
- **Security colour teams.** Informal, not standardised; sources are vendor blogs and agree on core colours and disagree on the rest (https://swisscyberinstitute.com/blog/unveiling-seven-cybersecurity-teams-their-colors/, https://www.makeuseof.com/what-is-the-cybersecurity-color-wheel/, https://en.wikipedia.org/wiki/Red_team, https://www.cybersics.com/blog/cybersecurity-color-wheel/):
  - **Red:** offence; ethical hackers who find vulnerabilities by attacking (agreed).
  - **Blue:** defence; protect networks and systems, detect and respond (agreed).
  - **Purple:** collaboration between red and blue; a standing team or a working mode in which members alternate (agreed, form varies).
  - **White:** governance and oversight; referee between red and blue, rules of engagement, compliance, logistics (agreed).
  - **Yellow:** builders; develop secure software and applications (common).
  - **Green:** disputed: structured interaction between blue and yellow, or secure-development specialists working with them.
  - **Orange:** disputed: improves yellow's security awareness, or evaluates how well red and blue perform.
  Treat only red/blue/purple/white as stable; give yellow/green/orange a one-line definition in the UI and let the owner rename. NIST's glossary page for red/blue/purple/white (csrc.nist.gov/glossary) returned HTTP 503, so the NIST wording was not verified [U].
- **NIST NICE Workforce Framework (SP 800-181 rev 1, Nov 2020).** NIST's resource pages group 42 work roles into 5 categories: Oversight and Governance (17), Design and Development (9), Implementation and Operation (7), Protection and Defense (7), Investigation (2). https://www.nist.gov/itl/applied-cybersecurity/nice/nice-framework-resource-center/getting-started [V via search summary]. Rev 1 text says categories were simplified/deprecated as a fixed construct, while NIST still maintains them as a component (https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-181r1.pdf [V via search summary]; counts may change). Useful as a role taxonomy to name security roles, not as a division list.
- **RACI.** Responsible does the work, Accountable signs off, Consulted gives input, Informed gets updates; "exactly one Accountable" is a project-management convention, not universal. https://en.wikipedia.org/wiki/Responsibility_assignment_matrix [V]. Maps to: worker = R, division manager = A, reviewer/architect = C, owner = I.
- **Team Topologies.** Four team types: stream-aligned (end-to-end flow of work), enabling (helps others overcome obstacles), complicated-subsystem (deep specialist knowledge), platform (internal product that speeds stream-aligned teams); three interaction modes: collaboration, X-as-a-Service, facilitation. https://teamtopologies.com/key-concepts [V].

### Which map well to agent divisions
| Model | Fit | Use as |
|---|---|---|
| Team Topologies | High | Division *kinds*: stream-aligned = Software delivery / Frontend / Backend; platform = Ops/Release; enabling = QA, Docs; complicated-subsystem = Security, R&D. Interaction modes become cross-division rules (a stream-aligned manager consumes Security "as a service" by asking, instead of owning its agents). |
| Security colour teams | High, but only *inside* the Security division | Role tags (offence/defence/...) so a security manager never mixes red and blue in one task unintentionally; white = the approver/referee. |
| RACI | Medium | A one-line rule in each division brief and a column in the Team UI: who is accountable. Cheap and prompt-friendly. |
| NICE | Low-medium | Vocabulary for security role names; do not model as a hierarchy. |
| CrewAI crew / Anthropic orchestrator-worker | High | The runtime behaviour of one division (a manager plus a bounded roster). |
| AutoGen teams / MetaGPT SOP / ChatDev | Low | Inspiration for SOP text in templates; the group-chat topologies don't fit Claude Code's one-way Agent tool. |

## 4. Proposed model for claude-manager

### Division
```
Division {
  id: "frontend"                     // slug, like role names
  name: "Frontend"                   // display
  purpose: "UI work for React/Tailwind projects"   // one line, goes into the manager brief
  icon, color                        // UI only
  manager: "manager"                 // role used as the division manager (default: the preset)
  roster: [ { agent: "coder", title?: "UI coder" }, ... ]   // hired agents (preset | custom | hired-external | built-in name)
  defaults: { tools?, disallowedTools?, tier?, effortFloor? }   // optional, applied to the division manager only
  policy: { grants preset?, budget: { perSessionUsd?, perDayUsd? } }
  tags: { kind: "stream-aligned|platform|enabling|subsystem", raci?: ... }   // Team Topologies label, optional
}
```
Divisions live in config (`config.divisions`) next to `customRoles`; an agent may sit in several rosters (hiring is a membership, not a copy).

### Binding a manager session to a division
- **Mechanism (cheap, uses existing parts).** For each division with a non-empty roster, install writes an agent file `<division-id>-manager.md` (or `manager.md` for the default division). It is `renderRole(manager, roster)` (`roles.render.ts:44`) with two changes: the `## Team` section lists only the roster, and the frontmatter `tools` carries `Agent(coder, tester, ...)` instead of plain `Agent` so Claude Code itself refuses other spawns [V per docs, section 2]. Sessions then start with `--agent <division>-manager` (already how hosts start managers, `pty.argv.ts:33`).
- **Which division:** default per project (stored with the pinned manager per project, as the Managers page already pins one per project), overridable at start (`claude-manager run --division frontend`, a dropdown in "start a manager"). A project may run several managers, one per division, each its own session.
- **Roster agents must be installed** (workers are written to the same `agentsDir` as today); only the manager files multiply, so the extra disk/prompt footprint is small.
- **Built-ins** (Explore, general-purpose) are allowed only if listed in the roster as a name (`Agent(Explore)`); default templates include Explore. [E]
- **Caveat [U]:** whether `Agent(a, b)` also hides the other agents from the manager's tool description (saving tokens) or only blocks spawning was not verified; test it in a spike before promising token savings from the restriction itself. The roster-in-prompt saving (below) holds regardless.

### Hiring and firing
- **Hire** = add to `roster` from: (1) the 9 presets, (2) custom roles, (3) externals via the section-2 copy, (4) later the agent-market. UI: Division page -> "Hire" picker with search, plus "Hire" on every row in the Plugins & projects tab (creates the copy, then adds to a division of choice).
- **Fire** = remove from the roster only. The agent stays in "My team" (pool). Deleting an agent (custom only) removes it from every roster. Presets cannot be deleted (existing rule, `roles.service.ts:191`), only un-hired or disabled.
- Pool vs roster: "My team" tab becomes the pool; Divisions page shows rosters. A pool agent in no division is available only to the default division if the owner ticks "also in Default".

### Cost of large rosters and why rosters help [E]
- Each roster line is `- **name** (model): description` (`roles.render.ts:39`). Preset descriptions are ~250-350 characters, i.e. roughly 60-90 tokens per agent. 9 workers is under 1k tokens; 100 agents is roughly 6-9k tokens in every manager turn's cached prefix, plus worse selection (the model must discriminate among many overlapping descriptions), and the Anthropic write-up shows vague delegation causing duplicated work. A 5-agent frontend roster is about 0.4k tokens.
- Rosters also bound blast radius (a frontend manager cannot spawn `releaser`) and make policy per division simple. Cap suggestion: warn at 15 agents, hard-limit 30 per roster in v1. [E]

### Starter division templates (existing presets in **bold**, suggested new agents in italics)
| Division | Kind | Manager | Roster |
|---|---|---|---|
| Software delivery (= today's default) | stream-aligned | manager | **architect, researcher, coder, reviewer, writer, tester, debugger, steward, releaser** |
| Frontend | stream-aligned | manager | **architect**, **coder** (UI), *ui-designer*, *a11y-auditor*, **tester** (browser QA), **reviewer** |
| Backend | stream-aligned | manager | **architect, coder, debugger, tester, reviewer**, *db-migration* |
| QA | enabling | manager | **tester, debugger, reviewer**, *test-writer*, *perf-tester* |
| Security | subsystem | manager (security-flavoured brief) | Red: *pentester*, *exploit-researcher*. Blue: *detection-engineer*, *incident-responder*. Purple: *purple-coordinator*. White: **reviewer** as referee plus *compliance-auditor*. Yellow: *secure-code-reviewer*. Enforce one-colour-per-task rule in the brief. |
| R&D | subsystem | manager | **researcher, architect**, *prototyper (spike coder)*, *literature-scout*, **writer** (findings) |
| Docs / Content | enabling | manager | **writer, researcher, reviewer**, *editor*, *translator* |
| Ops / Release | platform | manager | **releaser, steward, debugger**, *ci-watcher*, *infra-auditor* |

Security colour rules for the template: red tasks need an explicit owner-approved scope (white-team style); red and blue never review their own output; purple only coordinates. [E, derived from the sources in section 3]. Only presets exist today, so most non-preset names above are new agents to author or to hire from the market/plugins; v1 should ship templates that work with the 9 presets and mark the rest as "suggested".

## 5. Risks, migration, v1 scope

### Risks
1. **Prompt/file sprawl:** N divisions x manager file. Mitigation: only generate files for divisions with a roster, regenerate on every roster change (the install flow already detects hand-edits via sha256, `install.service.ts:66`).
2. **Name clash:** hired `plugin:agent` vs project file of the same name (precedence in section 2). Local names are normalised and checked against the registry (`assertRoleName`, `roles.registry.ts:14`) and built-in names (`roles.service.ts:83`).
3. **Stale copies:** hired agent diverges from upstream. Mitigated by upstream sha tracking; never auto-overwrite.
4. **Security of hired code:** a plugin agent hired into a trusted manager gains owner-level trust; drop hooks/mcpServers/permissionMode by default and show a hire confirmation. Policy rows are per role name (`policy.overrides[name]`), so a hired agent starts with default (restrictive) policy, not the plugin's.
5. **Division manager sprawl vs owner confusion:** many managers per project. Keep one default division per project and make the active division visible in the manager header.
6. **Unverified Claude Code behaviours:** whether `Agent(a, b)` filters the visible agent list; behaviour when a roster agent file is missing at runtime (spawn error expected [U]); `--agent` with names containing `-manager` fine since file name = name [E].
7. **Over-engineering:** Team Topologies tags, RACI columns, and per-division budgets are optional metadata; ship text fields first.

### Migration
- No config change needed for existing users: absent `divisions` = one implicit **Default division** whose roster is today's `resolveRoles(config)` (all enabled presets and customs) and whose manager is plain `manager`. Rendered output is byte-identical to today, so the sha check does not flag edits.
- Adding a division is additive. Removing all divisions returns to today's behaviour. `disabledRoles` keeps meaning "removed from the Default roster and every other roster".
- Usage, policy and cost keys stay per role name, so no analytics migration.

### v1 scope (recommended)
1. **Hire external -> custom role** with `origin` provenance, upstream-change detection and the hire confirmation (section 2, option A). Standalone value even without divisions.
2. **Divisions as config + one page:** create/rename a division, pick a roster from the pool, choose its manager preset, optional one-line purpose. Implicit Default division for compatibility.
3. **Per-division manager file with `Agent(roster)` allowlist and a roster-only Team section**; start via `run --division` and a dropdown; per-project default.
4. **Templates:** Software delivery, Frontend, Backend, Docs, Ops/Release using only existing presets (plus Explore). Security/R&D templates ship as "suggested roster" text with colour definitions, hireable once the owner adds the agents.
5. **Not in v1:** manager-of-managers (a super-manager spawning division managers; a main agent cannot spawn another main agent through `Agent(...)` restrictions the same way [U], and the cost is 15x-class [V Anthropic figure]); budgets per division; Team Topologies/RACI tagging; market hiring; plugin-subfolder scanning (needed only if a hired plugin uses folders, `agents.origin.ts:24`).

## Owner decisions needed
1. Hire = copy (option A) with upstream tracking, no automatic disable of the original: agree?
2. Should hired agents keep a plugin agent's `hooks`/`mcpServers` (drop by default is recommended)?
3. Division manager = generated agent file per division (recommended) vs a runtime setting on the single `manager`?
4. Is one shared pool plus per-division rosters (an agent can be in many) acceptable, or must each agent belong to exactly one division?
5. Security colours: ship only red/blue/purple/white as defined, with yellow/green/orange as optional labels?
6. Allow a super-manager over division managers in v2, or keep the owner as the only cross-division coordinator?
