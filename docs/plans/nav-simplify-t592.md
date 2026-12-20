# T-592 Simplify the navigation: 20 sidebar items to about 10, Workspace first

Goal: Workspace is the landing page. 20 sidebar items become 9 items plus Settings. Every old URL, `claude-manager open <page>` and the link map keep working.
Constraints: reuse the existing pages; no new dependencies; a fresh install works with zero setup (anything we can't confirm is empty stays visible); files stay small.
Assumptions:
- The owner's approval covers the new UI (brain rule).
- The Next up widget stays opt-in (`workspace.layout.ts:31`).
- All 3 coders work from main after Phase 1 is merged.

## Recommendation
Tabs are links to the existing paths, shown in a strip above each page. Why:
- About 145 internal links point at today's paths (`/agents`, `/reminders`, ... across 52 files).
- `/agents`, `/market` and `/logs` already use `?tab=` or `?source=` for their own tabs (`agents.page.tsx:132`, `market.page.tsx:74`, `logs.page.tsx:23`). A hub-level `?tab=` would clash with those.
- With path-based tabs, each old URL is its own new home. Only `/` redirects.

## 1. Route mapping (current → new home)
| Current | New home | Redirect |
|---|---|---|
| `/` (Home) | Workspace | `/` → `workspaceNavHref()`, which restores the last project and chat |
| `/workspace` | Work › Workspace (landing) | none |
| `/messages` | Inbox › Messages | none |
| `/contacts` | Inbox › Contacts | none |
| `/telegram` | Inbox › Telegram | none |
| `/reminders` | Schedule › Reminders | none |
| `/jobs`, `/jobs/:id` | Schedule › Jobs | none |
| `/notes` | Knowledge › Notes | none |
| `/memory`, `/memory/:key`, `/managers/brain/:key` | Knowledge › Memory | none (brain highlight moves from Managers to Memory) |
| `/managers`, `/managers/:id`, `/managers/needs-you`, `/managers/work`, `/live` | Team › Managers | none |
| `/agents`, `/agents/:name`, `/roles` | Team › Agents | none |
| `/divisions`, `/divisions/:id` | Team › Divisions | none |
| `/market` | Team, "Hire" action button (not a tab) | none; `/market?tab=markets` → Settings is unchanged |
| `/logs` | Activity | `/activity*` and `/policy/activity\|decisions` redirects are unchanged |
| `/analytics` | Usage › Overview | none |
| `/projects` | Usage › Projects | none |
| `/sessions`, `/sessions/:id` | Usage › Sessions | none |
| `/machine` | Devices › Machine | none |
| `/remotes`, `/nodes` | Devices › Remotes | none |
| `/settings/*` | Settings (footer) | `/policy`, `/claude`, `/managers/budget` are unchanged |
| `/browser` | Work › Browser | none |
| `/faces`, `/whatsnew`, `/bots` | Off-nav, reached from the palette | unchanged |

## 2. Merged sections (each tab is an existing page component, reused as is)
- **Team:** Managers | Agents | Divisions, plus a "Hire" action → `#/market`. The pages keep their own tabs.
- **Schedule:** Reminders | Jobs.
- **Knowledge:** Notes | Memory.
- **Inbox:** Messages | Contacts | Telegram.
- **Usage:** Overview (`/analytics`) | Projects | Sessions. The tab is called "Overview" so the strip doesn't read "Usage › Usage".
- **Devices:** Machine | Remotes.
- **Activity:** a single page (LogsPage, titled "Activity"), keeping its source switch.

When the strip shows:
- On the exact tab paths and on these extra paths: `/live`, `/managers/needs-you`, `/managers/work` (Managers), `/roles` (Agents), `/nodes` (Remotes), `/market` (Team, no tab marked; Hire is marked current).
- Not on record pages (`/x/:id`); those keep their breadcrumbs.
- The strip is a `<nav>` of links with `aria-current`, the same pattern as `LogSources` in `logs.page.tsx:39`. It is not a `role=tablist`, so it never nests inside a page's own tab list.

Dropped as truly redundant:
- **The Home route.** Each part already lives elsewhere:
  - the compose box → the Workspace composer
  - manager cards → the Workspace sidebar and Team › Managers (`managers.view`/`managers.list`)
  - "Needs you" → `/managers/needs-you` and the Workspace chat (`workspace.active.tsx:83,117`) and Next up (`workspace.dock.next.tsx:84`)
  - the feed (`/api/policy/audit`) → Activity
  - the usage strip → Usage
  - the host start button → `HostDownCard` (`workspace.states.tsx:46`)

  The files stay in place until Phase 3.
- **Market as a menu item** (the route stays).
- **The sidebar notices badge.** It is "information, not a request for action" (`notices.badge.tsx:4`).
- **The Managers "running" and Jobs "active" counts** (`nav.live.ts:24,26`).

Not dropped: `/managers/brain/:key` looks like a duplicate of `/memory/:key` (the same text at `open.links.ts:31,42`), but it has the `?m=` checkpoint retry (`brain.page.tsx:82`). That is a follow-up.

## 3. Hide-empty and badge rules
- Hide a tab only when it fills from outside (a remote machine, a friend's device) or its setup lives elsewhere (Settings, the palette, the CLI):
  - **Remotes:** `fetchNodes().nodes` is empty.
  - **Contacts and Messages:** `fetchPeers()` has no contacts and no invites, and no messages are waiting.
  - **Telegram:** `status.owner` is null. Setup lives in Settings (`TELEGRAM_SETTINGS_HREF`, `telegram.page.tsx:18`).
- An item hides when all of its tabs are hidden. Inbox is hidden on a fresh install; Devices never is.
- Never hide: Reminders, Jobs, Notes, Memory, Agents, Divisions. Their empty states teach.
- Safety:
  - unknown, loading or error → shown
  - the current page is always shown
  - the last known result is cached in localStorage `cm-nav-presence` to avoid flicker
  - hidden pages stay reachable from the palette and by URL
- Badges (numbers) only for things that need the owner:
  - Team: `needs`
  - Schedule: `reminders` (due)
  - Inbox: messages waiting for review (the existing `navLive "/messages"` entry, since the Inbox path is `/messages`)
  - The item's badge also shows on its first tab in the strip.
  - Workspace and Browser keep their live dot (`NavLiveBadge`); it shows running work, not a to-do.
- The sidebar link of a tabbed item goes to its first shown tab. Workspace keeps `workspaceNavHref`.

## 4. Palette
`palette.sources.ts:56` `pageItems`:
- one row per section, with the tab labels as keywords
- one row per tab, with a hint naming its section (e.g. Agents, hint "Team")
- hidden tabs are listed too
- old names as keywords: Workspace "home beranda", Activity "logs", Overview "analytics", and a "Hire agents" row (hint Team, keywords "market marketplace hire")
- Roles hint becomes "Team"

⌘K as the main way to navigate: a "Search ⌘K" row at the top of the sidebar and drawer, icon only in rail mode, which opens the palette.

## 5. CLI, link map, guide
- `open.links.ts:69-76`: `side()` returns `<Section> › <Tab>` (e.g. "Team › Agents", "Schedule › Reminders"); untabbed items stay `<Group> › <Item>`.
- `linkFor`:
  - the default page becomes `workspace`
  - aliases taken from the nav labels: `team`, `schedule`, `knowledge`, `inbox`, `usage`, `devices`, `hire` → their first tab or `/market`
  - the `/` row stays as page `home`, "Home: opens Workspace"
- `open.command.ts:22` help: "none = Workspace".
- `features.registry.ts:50`: workspace pages `["/workspace"]`; add the words "inbox"/"kotak masuk" to peers and "knowledge"/"pengetahuan" to notes.
- `features.map.test.ts:30` uses the new `NAV_PAGES`.
- The guide code has no page links (grep of `src/guide` found none), so no change.
- `control.parity` and `guide.examples` need no edits; run them anyway.

## 6. Phases (no file is in two groups within a phase)
**Phase 1, one coder (A): model plus everything that keeps the suite green.**
- Files:
  - `src/web/lib/shell.routes.ts`
  - `src/web/app.routes.tsx`: `/` renders `SettingsRedirect to={workspaceNavHref()}`; keep the `path === "/"` literal; drop the HomePage import
  - `src/control/open.links.ts`: `side()` only
  - `src/features/features.registry.ts`
  - `src/web/components/workspace.rail.tsx:207`: interim href `#/managers` (on phones `#/` would now loop)
  - tests: `shell.routes`, `web.workspace`, `web.divisions`, `web.division.detail`, `web.market`, `web.telegram.page`, `messages.page`, `web.browser.page`, `open.command` (sidebar strings, lines 81 and 84), `features.map`
- Interface:
  ```ts
  export type PresenceKey = "remotes" | "peers" | "telegram";
  export type NavPresence = Partial<Record<PresenceKey, boolean>>; // undefined = unknown → shown
  export interface NavTab { path: string; label: string; also?: string[]; hideWhenEmpty?: PresenceKey }
  export interface NavItem { path: string; label: string; icon: LucideIcon; badge?: "needs" | "notices" | "reminders"; tabs?: NavTab[]; action?: { label: string; path: string } }
  export function navPlace(path: string): { group: NavGroup; item: NavItem; tab?: NavTab } | undefined; // exact `also` beats prefix
  export function stripFor(path: string): { item: NavItem; tab?: NavTab } | undefined; // undefined on record pages
  export function shownTabs(item: NavItem, p: NavPresence, path: string): NavTab[];
  export const itemShown: (item: NavItem, p: NavPresence, path: string) => boolean;
  export const NAV_PAGES: { path: string; label: string }[]; // items + tabs
  ```
  - `activeNav` returns `navPlace(path)?.item.path`; `activeNav("/")` is `/workspace`.
  - `crumbs` looks up labels in `NAV_PAGES`; the brain crumb becomes Memory › Brain.
  - `"notices"` stays in the badge union until B removes it.
- Test: `bun test test/shell.routes.test.ts test/web.workspace.test.ts test/web.divisions.test.tsx test/web.division.detail.test.tsx test/web.market.test.tsx test/web.telegram.page.test.tsx test/messages.page.test.tsx test/web.browser.page.test.tsx test/open.command.test.ts test/features.map.test.ts && bunx tsc --noEmit`

**Phase 2, three parallel groups:**
- **B, shell UI**
  - Files:
    - `src/web/components/shell.section.tabs.tsx` (new)
    - `src/web/lib/use.nav.presence.ts` (new)
    - `shell.sidebar.tsx`: hide items, search row, logo link → `workspaceNavHref`, remove the notices badge
    - `shell.drawer.tsx`
    - `nav.live.ts`: drop `/managers` and `/jobs`
    - `use.nav.live.ts`: drop the jobs fetch
    - `app.tsx`: mount the strip; listen for the `shell:menu` event
    - `workspace.rail.tsx`: a "Menu" button that dispatches `shell:menu`
    - `not-found.page.tsx`: "Back to Workspace"
    - delete `notices.badge.tsx` if nothing else imports it
  - Tests: new `test/web.nav.sections.test.tsx`, plus `web.shell`, `web.live.working`, `web.qc.live.working`, `tab.status.messages`
- **C, palette and titles**
  - Files: `src/web/lib/palette.sources.ts`; `logs.page.tsx` title "Activity"; `market.page.tsx` title "Hire agents"
  - Tests: new `test/palette.nav.test.ts`, plus `palette.match`, `palette.verbs`, and grep the tests for the "Logs" title
- **D, CLI and docs**
  - Files: `src/control/open.links.ts` (aliases, default page, `what` texts), `src/commands/open.command.ts`, `test/open.command.test.ts`, `docs/dashboard.md` (lines 11-32, 96-98), `CHANGELOG.md`. README Home screenshot: not verified.
  - Test: `bun test test/open.command.test.ts test/control.parity.test.ts test/guide.examples.test.ts`

**Phase 3, optional, after the owner answers:**
- Activity "All" merged feed (`logs.page.tsx` plus a new lib)
- Inbox unified conversations
- Dead-code sweep: `home.page.tsx`, `home.view.tsx`, `test/web.home.test.ts`

## 7. Risks and rollback
- Between Phase 1 and Phase 2 the palette can't find tab pages by name. Release only after Phase 2.
- A tab hidden by mistake: unknown means shown, the current page is never hidden, and the palette still lists it. Roll back by deleting the `hideWhenEmpty` fields.
- Two strips on Agents, Messages and Contacts: the section strip is a links nav, styled differently from the page's own tabs.
- On phones, Workspace has no top bar; B's Menu button is the way out.
- Rollback: every phase is one revert. The nav is data in `shell.routes.ts`; Home comes back by restoring one line in `app.routes.tsx`.

## 8. Questions for the owner
1. Activity "one timeline": ship Phase 1 with the source switch, and build the merged feed in Phase 3? Recommend yes.
2. Inbox "chat-app style": tabs now, unified list later? Recommend yes.
