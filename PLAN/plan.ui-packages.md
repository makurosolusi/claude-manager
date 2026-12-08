# Plan: UI audit packages WP1 to WP4

The owner said "ya" on 2026-12-05 to the four packages from the UI audit. The audit is at `/private/tmp/claude-501/-Users-bip-Documents-makuro-solusi-claude-smart-model/9826750f-d90c-4e46-82cb-fb8ba7acb3f8/scratchpad/ui-audit.md`, with screenshots in `scratchpad/shots/audit/`.

The owner's lens: the manager, its bots and agents, and the divisions must stand out. The bar is industry standard: attractive, interactive, intuitive and imaginative. Every page gets a "showcase" moment.

No release until the owner orders one. Install each merged package on this Mac.

## Order
1. **WP1**, the shared foundations, goes first and alone, so the other packages build on real components rather than stubs.
2. **WP2, WP3 and WP4** then run in parallel. Their file sets are disjoint, as the audit lists them.
3. **WP1 sweep:** replace the remaining toasts and empty states everywhere. This can ride with WP4 or come last.

## WP1: identity and shared primitives (paths under src/web/)
- **BotIdentity** (`components/bot.identity.tsx`): face, nickname, and a muted role/project line. Sizes sm, md and lg, with an optional presence ring (idle, working with a pulse, waiting, offline).
  - It must use the persona helper already in `lib/workspace.persona.ts` (`personaFor`/`speakerOf`, built on `src/roles/roles.persona.ts`). Move it to a neutral `lib/bot.persona.ts` and re-export it from the old path.
  - One name per bot everywhere: the manager of Default and of each division gets its persona nickname, never "manager", a path or a session id.
- **FaceStack** (`components/face.stack.tsx`): overlapping faces, a "+N" popover, accessible names and an optional live pulse.
- **StatusPill**: one status vocabulary for managers (managerStatus) and agents (presence), reusing StatusDot.
- **PageHeader**: add a `tabs` slot so tabs render under the title.
- **KpiCard / StatStrip**: a compact strip variant with an optional sparkline.
- **SidePanel** (`components/side.panel.tsx`): promote the Sheet from job.sheet.tsx and keep job.sheet working.
- **EmptyState** (`components/empty.state.tsx`): one file; a bot face or icon, a title, one line and one CTA.
- **Toaster** (`components/toaster.tsx`): one stack and one API. Migrate job.toast, market.toast, the agent notice and the pack-hire toast.
- **Plain words:**
  - `lib/protection.text.ts` turns rule ids into plain sentences (no raw `managers.start`).
  - `lib/notice.detail.ts`.
  - A shared helper turns jargon (`think · opus`, `inherit`, `waiting`) into words.
- **URL state:** grid/list and the tabs live in the URL (`lib/use.layout.pref.ts`), with localStorage as the fallback.
- Tests for every primitive. Screenshots go in a small gallery in the scratchpad.

## WP2: Managers surface
home.*, managers.* (unified.cells, summary, sections, view), managers.page, live.page, live.outside, manager.session.header/division/worker.list, manager.chat.composer, and the manager-profile route in agent-detail.page (`#/agents/<division>-manager` must resolve).
- Manager detail is titled by the persona, not the path, and its Team tab shows the real roster with presence.
- Home leads with the managers and their live bots.
- A peek SidePanel from lists.

## WP3: Agents, Divisions, Market
agent.card, agent.hero, agent.usedby, agents.team.header, roles.columns, agents.facets, agent.copy, division.card, division.overview, division.member, divisions.page, market.page, market.welcome, market.card.
- A division page for the division manager.
- FaceStack on the division cards.
- A peek panel.
- Market tabs survive the empty state.
- No native selects as primary controls.

## WP4: Usage, Machine, Logs, shell
analytics.page, overview.processes, cost.chart, machine.processes, machine.system, protection.notices, logs.page, palette.sources, command.palette, shell.topbar, shell.breadcrumb, shell.routes, app.tsx, not-found.page.
- **Spend by team:** the owner approved the small server API for it. It must use one aggregate query with no N+1, and stay within the existing pagination rules.
- ⌘K finds agents, managers and divisions by persona name.
- Logs read in plain sentences.
- A topbar presence pill (FaceStack of the working bots).
- Machine: process rows show BotIdentity.

## Rules for every package
- No new dependency. English. Components ≤300 lines and under 20k characters.
- Dark and light; 390 px; keyboard and ARIA; reduced motion respected.
- Use the fast loop: targeted tests while iterating, and the full suite once at the end.
- Browser QA in an isolated profile and an isolated HOME, never against the owner's data.
- Review before merge, then install on this Mac.

## WP1 contract
Branch `feat/ui-wp1` (worktree `wt-wp1`). Paths are under `src/web/`. Every prop has a one-line docstring in its file.

- **BotIdentity** (`components/bot.identity.tsx`): `name` (agent/role → face + nickname), `line?` (muted role/project, hidden at sm), `size?: "sm"|"md"|"lg"` (20/32/56 px, default md), `presence?: Presence` (ring; working pulses), `manager?` (`main` → Max), `icon?` (chosen face), `from?: PoolAgent[]|"preset"|"custom"|"external"`, `href?`, `className?`.
- **FaceStack** (`components/face.stack.tsx`): `bots: StackBot[]` (`{ name, icon?, manager?, presence?, from? }`), `label` (group name, spoken and in the popover), `max?` (default 4), `size?` (px, default 24), `live?` (pulse), `className?`. "+N" opens a popover listing everyone.
- **StatusPill** (`components/status.pill.tsx`): `status: RowStatus | Presence` (from `managerStatus()` or a presence), `pending?` (replaces the label), `variant?: "pill"|"dot"` (dot = same look as StatusDot), `className?`.
- **PageHeader** (`components/page.header.tsx`): `title`, `description?`, `actions?`, `icon?`, `tabs?: ReactNode` (rendered under the title).
- **PageTabs** (same file): `tabs: { id, label, count? }[]`, `value`, `onChange`, `label`, `idBase`. Arrow keys, Home and End. The page must render the selected panel with `id="${idBase}-panel-${id}"`, `role="tabpanel"` and `aria-labelledby="${idBase}-tab-${id}"`. With no tabs it renders nothing.
- **StatStrip** (`components/kpi.card.tsx`, beside KpiCard): `label`, `items: StatItem[]` (`{ label, value, hint?, icon?, tone?, spark?: number[] (USD per day), href? }`).
- **SidePanel** (`components/side.panel.tsx`): `open`, `title`, `description?`, `onClose`, `children`. `job.sheet.tsx` re-exports it as `Sheet`.
- **EmptyState** (`components/empty.state.tsx`): `title`, `line?`, `bot?` (face, wins over icon), `icon?: LucideIcon`, `action?: { label, href? | onClick? }`, `size?: "page"|"compact"`, `className?`.
- **Toast** (`components/toaster.tsx`): `tone: "success"|"danger"|"warning"|"info"`, `onClose` (keep it stable), `autoDismissMs?` (success 8 s by default, 0 = stays), `children`, `wide?` (28rem instead of 24rem). Render it while it should show. It portals into one shared stack at the bottom right (`aria-live="polite"`, at most 3 visible), with no provider. job.toast, market.toast, the AgentNotice toast and PackHiredNotice already use it.
- **lib/bot.persona.ts** (old `workspace.persona.ts` re-exports it): `personaFor`, `speakerOf`, `botLabel`, `andList`, plus `botName(name, from?)`, `managerPersona(divisionId | agentId)` → `{ nickname, title, division }` (`frontend-manager` → Max, "frontend manager"; `manager`/`main`/`default` → Max, "Default manager"), `type Presence = "idle"|"working"|"waiting"|"offline"`, `PRESENCE` (label and tone), `presenceOf(statusKey)`.
- **lib/plain.words.ts**: `TIER_WORDS`, `modelWords({ tier?, model? })`, `HOST_STATUS_WORDS`.
- **lib/protection.text.ts**: `changeWords(op, failed?)`, `changeWho(agent?)`. `noticeText` and `whoOf` use persona nicknames. A manager-change row names its manager from `detail.agent` ("Max (frontend manager) started a manager"); older rows without it read "A manager …". Host children now carry `CLAUDE_MANAGER_HOST_AGENT`, and `auditChange` records `detail.agent` and `detail.manager` (an existing JSON column, so no migration).
- **lib/use.layout.pref.ts**: `useUrlPref(key, values, fallback, storageKey?)` keeps a choice in the URL (it rewrites the URL in place, falling back to storage, then to `fallback`). Read the value from the hook, not from the route params. `useLayoutPref(id)` uses `?layout=grid|list`.
