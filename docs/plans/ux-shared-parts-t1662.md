# Round 1: shared parts (T-1662)

Round 1 of `ux-whole-app-t1662.md`. Tasks A, B, C in parallel, then D, then E.

**Manager's decisions on the plan (they win over the text below):**
- Task B step 4 is dropped: the leftovers bar on Usage stays, moved to the shared `NoticeBar`. He can see it today, so it is not taken away.
- `/live` and `/managers/work` keep their addresses and all their content; only the second row of tabs goes.
- On a phone the current section is always readable on the closed `Select` of Settings.

Paths are relative to the repository; `c/` = `src/web/components/`, `l/` = `src/web/lib/`, `p/` = `src/web/pages/`.

## Recommendation
Flatten the tabs instead of nesting them, extend the parts we already have (`PageHeader`, `StatStrip`, `NoticeBar`, `Select`, `FilterChips`), and delete the variants. Only names, verdict and advice get new files, and the last two are moves. User's part: nothing.

**Header options**
1. Flat strip: every view one tap away. **Chosen.**
2. Sub tabs in a menu: hides Live and Work overview. Rejected.
3. Views in the breadcrumb: easy to miss on a phone. Rejected.

**Rule:** an underline means where you are in the app. A pill group means a view inside this page. Never two underline rows.

| | 1440 | 390 |
|---|---|---|
| Team | One strip: Managers, Live sessions, Work overview, Agents, Divisions, Tools, with Hire at right. Then title and actions on one row, description, content. | Same strip in one sideways-scrolling row, current tab in view. Title and actions share a row. Content starts at about 200 px (about 340 today). |
| Settings > Claude Code | Section list stays at left. Right: title, scope, one pill row (Settings to Hooks). | Search, then one `Select` with all 12 sections (replaces 4 rows), title, scope, one scrolling pill row. |

## Task A: header, shell, tokens
1. `l/shell.routes.ts:76`: make `/live` and `/managers/work` tabs of Team; `/managers/needs-you` stays in `also`. Drop their crumbs (183, 189). Job, manager and session crumbs fall back to "Scheduled job", "Manager", "Chat", never the id; `c/shell.breadcrumb.tsx` still fills in the manager's name. Add both paths to `l/palette.words.ts`.
2. Delete `c/managers.switch.tsx` and its refocus hack. Remove its use and the tabpanel wrappers in `c/managers.view.tsx`, `p/live.page.tsx`, `c/work.overview.page.tsx`. Delete `PageTabs` (`c/page.header.tsx:42-62`), which has no other user.
3. `c/page.header.tsx`: `text-title`; title and actions stay on one row, description below. `src/web/app.tsx:140`: `gap-3 py-3 sm:gap-6 sm:py-6`. Keep the `{!full && <SectionTabs` text, a test matches it.
4. `c/ui/tabs.tsx`: export the pill classes for link rows. Use them in `c/agents.tabs.tsx`, `c/claude.tabs.tsx`, `p/market.page.tsx:119`. They stay links with `aria-current`.
5. `c/settings.nav.tsx`: `Select` below `md`, list from `md`. `c/claude.tabs.tsx:30`: shared `Select`.
6. Titles: visible `PageHeader` in `p/tasks.page.tsx` and `p/requests.page.tsx`; `sr-only` h1 in `p/central.page.tsx` (a chat, needs the height). `p/inbox.page.tsx:200` and `p/brain.page.tsx:52` use `text-title`.
7. Tokens (below), plus `shadow-raised` on `c/panel.tsx`.

**Tests:** `bun test test/shell.routes.test.ts test/web.nav.sections.test.tsx test/web.work.board.test.tsx test/web.shortcuts.test.tsx test/features.map.test.ts test/web.ui.handlers.test.tsx test/web.ui.primitives.test.tsx test/web.ui.tabs.test.tsx test/web.wp2.managers.test.tsx test/web.wp2.review.test.tsx test/web.settings.test.tsx test/web.claude.test.ts`. Change the old expectations on purpose (`shell.routes.test.ts:72,119,167`, `web.nav.sections.test.tsx:36`, `web.work.board.test.tsx:229`).
**Done when:** all old addresses open, each strip page has one underline row, and Tab goes strip, actions, content.

## Task B: one fact tile
1. `c/kpi.card.tsx`: extend `StatStrip`, delete `KpiCard`, make the delta text bilingual.
2. Convert the insides, keeping exported names and props: `c/managers.summary.tsx` (budget meter and override stay), `c/project.summary.tsx`, `c/tools.summary.tsx`, `c/sessions.summary.strip.tsx` (line 57: no id), `c/remotes.summary.tsx`, `c/session.summary.tsx`, `p/analytics.page.tsx`.
3. Every caller passes `empty` when all its numbers are zero, e.g. "Nothing ran in this period."
4. Delete `c/overview.processes.tsx`: Machine already shows this advice with the Stop buttons. Update `test/web.usage.shell.test.tsx` and `test/web.lang.test.ts:254`.

**Tests:** `bun test test/web.ui.rows.test.tsx test/web.ui.primitives.test.tsx test/web.managers.fixes.test.tsx test/web.wp2.managers.test.tsx test/web.tools.test.tsx test/web.remotes.test.tsx test/web.usage.shell.test.tsx test/web.lang.test.ts`
**Done when:** no `KpiCard`, `Cell` or `Stat` tile is left, and every fact and filter still works.

A and B both touch `web.ui.primitives` and `web.wp2.managers` tests: A owns those files, B sends its assertions to A or adds them to `web.ui.rows.test.tsx`.

## Task C: plain names, one notice
1. New `l/plain.names.ts` and `test/plain.names.test.ts`. Reuse `callNameOf`, `useManagerNames` (`c/notes.author.tsx:28`), `jobSubject`, `fmtProject`, `l/session.title.ts`.
2. Replace raw output:
   - **Managers:** `l/reminders.client.ts:46`, `l/authority.client.ts:66`, `l/policy.status.ts:113`, `l/brain.global.model.ts:48`, `l/decisions.client.ts:42`, `l/needs.group.ts:67`, `l/work.overview.ts:47`, `c/tasks.view.tsx:118`, `c/budget.limits.tsx:49`
   - **Chats:** `c/project.detail.sections.tsx:73`, `c/session.row.actions.tsx:41,48`, `c/session.side.panel.tsx:46,53`, `p/sessions.columns.tsx:30`, `l/managers.unified.ts:96`, `l/palette.found.ts:48`, `l/workspace.recents.ts:24`
   - **Jobs:** `p/job-detail.page.tsx:80,100`
   - **Reminders:** `c/reminder.history.tsx:11,22` ("r5:")
   - **Stop codes:** `c/status.badge.tsx:32`
   - Project keys on Notes and in the Brain title are known from pictures only: find the line first (`projectNamer`, `l/notes.view.ts:176`; `p/brain.page.tsx:52`, owned by A, so report it).
   - Two unnamed chats: add their start time. The id stays in the tooltip and copy action.
3. `c/notice.bar.tsx`: add `action`, bilingual close label. `c/managers.host.health.tsx` renders `NoticeBar`; tone follows `severity`.
4. Job notice at its source. `src/commands/job.format.ts:98` takes the manager's name, passed through `src/host/job.tick.ts:64` and `src/host/host.timers.ts:109`. `notice()` in `src/host/host.wiring.ts:295` gains optional `facts`. Dashboard: "Parrot started a scheduled job: *subject*, every day at 09:00." + **Open job**. Caps stay on the job page; Telegram keeps the full text and pause command. `l/host.say.ts:194` looks codes up by the part before ":".

**Tests:** `bun test test/plain.names.test.ts test/job.tick.test.ts test/host.say.test.ts test/needs.lang.test.tsx test/web.ui.toast.test.tsx test/web.reminders.test.ts test/web.budget.test.ts`
**Done when:** a missing name gives "a manager that is gone", "Untitled chat" or "Scheduled job", and never an id or path.

## Task D (after A to C): one select, one chip
1. Raw `<select>` becomes `Select` in `c/`: agent.form.model, budget.routing, claude.connections.form, claude.marketplaces, claude.md.new, division.select, managers.new.form, market.publish.dialog, policy.authority.scope, preset.editor, protection.cells, range.picker, settings.generic, settings.sounds, speech.realtime.try, storage.clean.dialog, table.pagination, tasks.create, tasks.drawer, tasks.inbox, telegram.prefs, voice.settings, voice.step.try; and `p/faces.page.tsx`.
2. Delete `c/requests.chips.tsx`; both `c/journey.timeline.*` files import `FilterChips`. `c/facet.filter.tsx` takes the chip shape and keeps multi-choice.
3. The four tiles in `c/tasks.drawer.tsx` become `StatStrip`.

**Tests:** `claude-manager test --changed`. **Done when:** a search for `<select` finds only `ui/select.tsx` and Task E's files.

## Task E (last, when others are done there)
1. New `c/verdict.line.tsx` from `c/browser.head.tsx:25` and `c/machine.head.tsx:132`; move `AdviceRow` (`c/machine.advice.tsx:19`) to new `c/advice.row.tsx`. Delete the originals.
2. Pill variant for Browser's tabs (`p/browser.page.tsx:184`). `Select` in `c/browser.record.tsx:71`, `c/machine.cleanup.dialog.tsx:38`, `c/workspace.preview.tsx:102`, `c/workspace.projects.header.tsx:113,119`.

**Tests:** `claude-manager test --changed`. **Done when:** both pages look the same as before, apart from the pills and selects.

## Interfaces
```ts
StatItem += { onClick?(): void; pressed?: boolean; delta?: KpiDelta; meter?: number; extra?: ReactNode }
StatStrip({ items, label, empty?: string })   // empty: a sentence instead of tiles
NoticeBar += { action?: { label: string; href?: string; onClick?(): void } }
VerdictLine({ level: "good"|"warn"|"bad"|"unknown", title, line, action? })
AdviceRow // signature unchanged
managerName(id, nameOf): string; chatName(title, startedAt?): string
jobName(job?): string; stopWords(code): string
jobNotice(job, kind, who): { title; body; short }
```
No schema, config key or migration.

## Character: three token changes
1. **Type** (`ui.tokens.css`): `--text-title` 20 to 22px with -0.02em tracking; new `--text-figure` 22px replaces three number sizes. Clear hierarchy, one voice.
2. **Surface** (`index.css:140,251,354`): light `--background` 0.99 to 0.975, dark `--card` 0.175 to 0.19 in both dark blocks. Cards separate without heavier lines.
3. **Depth and rhythm:** a softer `--shadow-raised` on `Panel` and `StatStrip` only, with the tighter phone gap from A3. Content reads as one layer.

## Risks and rollback
- `cn()` may treat `text-figure` as a colour and drop it: check `l/cn.ts` first.
- Lower contrast of muted text on the new background: must stay at least 4.5:1.
- `web.lang` and `features.map` tests may need list or doc entries.
- Whether other code acts on `primaryAction.verb` is not verified: check before adding `open`.
- Each task is its own commit; revert E, D, then any of A to C.

## Look at on screen (1440 and 390, light and dark)
Managers, Live, Work overview, Agents, Settings > Claude Code, Usage (with and without data), Projects, Tools, Tasks, Requests, a job notice, Activity > Reminders.

## Do not do
- Delete `activity.chips.tsx` or `tools.chips.tsx`: they are not filters, despite the audit. Tools tiles already filter, too.
- Restyle detail-page tabs or `ChoiceMenu`.

**Docs:** `docs/ux.md` section 5, `docs/dashboard.md`, one `changes/` entry per task.
**Questions for the owner:** none.