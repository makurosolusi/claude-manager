# Gantt timeline

Owner request T-1384 (25 Dec 2026): the timeline must look like the Gantt in Jira and monday.com: a table on the left, a scrollable calendar on the right, one bar per task. Bars follow what really happened: no dates to fill in, no dragging. Built in three steps, each installed and shown on its own.

### Recommendation
Replace the drawing and keep the reads. One scroll box holds a sticky header, sticky table cells and one 36 px line per row. Rows already carry their whole life (`timeline.types.ts:34`), so scrolling back in time only widens the range that is read.

### Decisions
| Topic | Choice and reason |
|---|---|
| Chart | Own divs, plus one SVG for arrows. Frappe (MIT, claimed 20–35 KB) and SVAR (MIT, claimed 150–180 KB) bring date editing we would switch off, and lack our masking and words. |
| Two panes | One `overflow-auto` box: header `sticky top-0`, table cell `sticky left-0`. No scroll syncing, so no jitter. |
| Range | Raise `TIMELINE_DAYS_MAX` from 92 to 1100. The count query already checks every task of the project, and pages stay at 100. |
| Continuous scroll | Within one screen of the left edge, `from` moves back one window and `scrollLeft` shifts by the added pixels. It stops at the older of `knownFrom` and the oldest loaded `askedAt`, or at 1100 days. |
| Bar start | Solid from the first `working` or `checking` piece. A thin line runs from asked to that point, so waiting shows but is not called work. |
| Never started | Thin line only; Start says "Not started". |
| Closed, no recorded work | Dashed bar from asked to closed, with the tooltip "Start of work not recorded". |
| Percent | Finished steps / steps that are not cancelled. No steps, or one step with the row's own title: no number and no split. |
| Unfinished end | Runs to now with an open, faded right edge; End says "Not finished". Colour is the state now, so stuck and waiting stand out. |
| Short bars | Drawn at least 8 px wide, inside a click area of at least 24 px. |
| All projects | One chart with project rows as groups. The first five active ones start open, as today. |
| Speed | Memoised rows with `content-visibility: auto` and a fixed height. Header and grid draw only the view plus one screen each side. |
| Details | Requests: a pane docked at the bottom of the chart. Tasks: the existing drawer. Both show the state history. Rows never change height, so arrows stay simple. |
| Phone (box under 640 px) | Keeps the list per day. |
| Default unit | Days, because work here takes minutes to hours. |

### Interfaces
```ts
// src/tasks/timeline.types.ts
export const TIMELINE_DAYS_MAX = 1100;
// TimelineBar gains (optional: an older host omits them)
progress?: { done: number; total: number };
who?: { role: string };
waitsFor?: number[];               // step 3 only

// src/web/lib/gantt.scale.ts (new, pure)
export type GanttUnit = "hour" | "day" | "week" | "month";
export const PX_PER_DAY = { hour: 1440, day: 96, week: 28, month: 8 };
export const WINDOW_DAYS = { hour: 7, day: 60, week: 180, month: 730 };
export const AHEAD_DAYS = { hour: 0.25, day: 3, week: 14, month: 45 }; // empty room after now
export interface Band { from: number; to: number; label: string }
export function xOf(ms: number, from: number, unit: GanttUnit): number;
export function bandsOf(view: Span, unit: GanttUnit, tz: string, locale: string): Band[][];
export function weekendsIn(view: Span, tz: string): Span[];
export function windowOf(unit: GanttUnit, at: number | null, now: number, tz: string): Span;

// src/web/lib/gantt.bar.ts (new, pure)
export interface BarShape { askedAt: number; workFrom: number | null; end: number; open: boolean; recorded: boolean }
export function shapeOf(bar: TimelineBar, now: number): BarShape;
export function percentOf(bar: TimelineBar): number | null;
export function sideOf(s: BarShape, view: Span): "left" | "right" | null;
```
- Header rows: hour = day/hour; day = month/week/day; week = month/week; month = year/month.
- `JourneyRange` stays `{ scale, at }`, and `SCALES` becomes the four units. `at` is the moment at the centre; null means today is in view.
- The exported names and props of `JourneyTimeline` and `JourneyProjects` stay. Only `onOpen` widens, to `(bar: TimelineBar)`, so a step can open too.

### Step 1: the Gantt in both places (one install)
Order: 1A and 1B in parallel, then 1C, then 1D.

**1A. Host facts**
Files: `src/tasks/timeline.types.ts`, `src/board/timeline.host.ts`, `test/timeline.host.test.ts`
1. Add `progress` and `who`, and raise the day limit.
2. Add `assignee_role` to `TASK_FIELDS` (`:37`) and `role` to `TIMELINE_SQL.runs` (`:43`).
3. In `rowsOf`, count `progress` over all steps, before the cut at 20 (`:125`).
4. `who` is the role of the newest live run of the row or its steps, else of the newest run, else `assignee_role`.
5. Tests: progress with 25 steps and one cancelled; no progress without steps; live run beats a later ended one; 1100 days accepted, 1102 refused.

**1B. Pure maths**
Files: `src/web/lib/gantt.scale.ts`, `src/web/lib/gantt.bar.ts`, `src/web/lib/gantt.table.width.ts`, `test/gantt.scale.test.ts`, `test/gantt.bar.test.ts` (all new); `src/web/lib/journey.timeline.scale.ts` (only export `monthStart`)
1. Build on `dayStart` and `monthStart`, so clock changes stay right.
2. Table width: copy the pattern of `workspace.rail.width.ts`. Key `cm-gantt-table-width`, default 560, minimum 220, maximum 70% of the box.
3. Tests: bands across the Berlin clock change; weekends; each bar rule in the Decisions table.

**1C. Chart parts**
Files: `src/web/components/gantt.{frame,header,row,history}.tsx` (new), `src/web/lib/journey.timeline.words.ts`, `test/web.gantt.test.tsx` (new), `test/web.lang.test.ts` (add the new files)
1. `gantt.frame.tsx`: toolbar, scroll box, divider and docked pane.
   - Toolbar: units, earlier, later, Today, "Open all", "Close all".
   - Earlier and later scroll by 80% of the view.
   - Copy the divider's pointer and key handling from `workspace.rail.resize.tsx:27-49`.
   - Open with now at 80% of the calendar width, or `at` centred.
2. `gantt.header.tsx`: date bands, plus one background layer with weekends, lines and the today line. Never draw these per row.
3. `gantt.row.tsx`, table: arrow, `T-n`, state icon, name with Ask beside it, start, end, status, who.
   - When the table is narrow, hide who, then status, end and start, by container query. Name and Ask always stay.
4. `gantt.row.tsx`, bar:
   - Light tone with a darker part for the percent; one solid tone without steps.
   - Name left of the bar, or right of it when there is no room.
   - `AgentAvatar` (20 px) and percent after the bar's end; a diamond for each `decision` mark.
5. `gantt.history.tsx`: move `STATE_ICON`, `closingOf`, `StateLine`, `drawn` and `Track` here from `journey.timeline.row.tsx`. Export `StateHistory({ bar, now })`: the coloured pieces over the bar's own life, marks and legend. The old file stays until 1D.
6. Keyboard: the name is the button. Up/Down move between rows, Left/Right close and open steps. The bar is `aria-hidden` and mouse-only. `barText` also says percent and who.
7. Mask every title with `taskText`, tooltips too. Positions are plain pixel numbers in `style`; put any `calc` in class names.
8. Tests: label and percent; no percent without steps; minimum width; open end; masked title; EN and ID; 500 rows render.

**1D. Swap it in**
Files: `src/web/components/journey.timeline.{view,projects,days}.tsx`, `src/web/components/{requests.screen,tasks.view,tasks.drawer}.tsx`, `src/web/lib/journey.timeline.{client,scale}.ts`, `src/web/lib/tasks.route.ts`, `docs/dashboard.md`, `changes/timeline.new.md`, `test/web.journey.{timeline,filters,projects}.test.tsx`, `test/web.{requests,tasks}.page.test.tsx`, `test/web.lang.test.ts`. Delete `src/web/components/journey.timeline.row.tsx`.
1. `useTimeline`: add `span.from` to the read key and stop remounting when the range grows. The old rows stay until the new ones land.
2. `JourneyTimeline`: frame plus rows on a wide box, `TimelineDays` on a narrow one.
3. `JourneyProjects`: one frame. Each project is a group row (name, counts, Open project link) whose component calls `useTimeline` while open. One row of filter chips acts on all groups; its counts cover the opened projects, and a line says so.
4. "Open all" opens the steps, and in all projects every project too.
5. Phone stretches in `spanOf` and `step`: hour = 1 day, day = 7 days, week = 28 days, month = calendar month. Remove `ticks`.
6. `rangeOf` and `rangeParams` default to `day`. Write `at` to the address 500 ms after scrolling stops, and do not scroll again on a value the chart wrote itself.
7. `requests.screen.tsx:79`: drop `max-w-5xl` for the timeline. In both callers the chart gets `min-h-96 flex-1`.
8. Requests: the pane shows `StateHistory`, then `renderDetails`. A step shows its history only.
9. Tasks: `onOpen` also remembers the bar. `TaskDrawer` gets `life?: ReactNode`, filled with `StateHistory` when the ids match. A direct link still has the drawer's written History.
10. Keep "Show more", the failed read with Retry, "History exists since" and "not recorded".
11. Tests: rewrite the wide-row cases against the new parts. Keep the poll, paging, phone, Ask and drawer cases. Add: growing the range keeps rows on screen; one time-scale control in all projects.

### Step 2: comfort (after step 1)
Files: `src/web/components/gantt.{frame,row}.tsx`, `src/web/lib/journey.timeline.words.ts`, `test/web.gantt.test.tsx`
1. A bar outside the view shows an arrow at that edge; pressing it scrolls there. Pass only `side` to the memoised row, so scrolling redraws only rows that change.
2. Full screen button, as in `browser.canvas.tsx:92`. Hide it where the browser lacks it.
3. "Show more" loads by itself when it scrolls into view; the button stays for keyboard and failures.

### Step 3: dependencies (last; adds a table)
3A and 3B run in parallel once `waitsFor` is committed to the types file (3A does that first).

**3A. Record and read**
Files: `src/tasks/{timeline.types,tasks.mirror,tasks.db,tasks.host}.ts`, `src/board/timeline.host.ts`, `test/tasks.{mirror,db,host}.test.ts`, `test/timeline.host.test.ts`
1. On every open, like `addTaskHolds` (`tasks.db.ts:138`), with no version bump:
```sql
CREATE TABLE IF NOT EXISTS task_links (task_id INTEGER NOT NULL, waits_for INTEGER NOT NULL,
  at INTEGER NOT NULL, PRIMARY KEY (task_id, waits_for)) WITHOUT ROWID
```
2. New mirror op `{ op: "link"; scope; extId; waitsFor }`. `addBlockedBy` gives one per entry; `addBlocks` gives the reverse.
3. `applyOp` finds both tasks with `mirrored()`, skips unknown numbers and self-links, and uses `INSERT OR IGNORE`.
4. `rowsOf` reads the links in one batch for rows and steps. No backfill: old relations are unknown.

**3B. Draw**
Files: `src/web/components/gantt.arrows.tsx` (new), `src/web/components/journey.timeline.{view,projects}.tsx`, `test/web.gantt.arrows.test.tsx` (new), `test/web.lang.test.ts`
1. One SVG per project group: an elbow line from the end of the awaited bar to the start of the waiting one. Vertical position is row index × 36.
2. Draw only when both rows are on the chart. The row's spoken text says "Waits for T-n".

### Checks
Run `bunx tsc --noEmit` after every part.
- 1A: `bun test test/timeline.host.test.ts`
- 1B: `bun test test/gantt.scale.test.ts test/gantt.bar.test.ts test/web.journey.timeline.test.tsx`
- 1C: `bun test test/web.gantt.test.tsx test/web.lang.test.ts`
- 1D: `bun test test/web.journey.timeline.test.tsx test/web.journey.filters.test.tsx test/web.journey.projects.test.tsx test/web.requests.page.test.tsx test/web.tasks.page.test.tsx test/web.gantt.test.tsx test/web.lang.test.ts`
- 2: as 1C
- 3A: `bun test test/tasks.mirror.test.ts test/tasks.db.test.ts test/tasks.host.test.ts test/timeline.host.test.ts`
- 3B: `bun test test/web.gantt.arrows.test.tsx test/web.lang.test.ts`

The test DOM has no layout, so sticky panes, dragging and both themes need one look in a real browser before step 1 is installed.

### Other risks and rollback
- "Open all" with many projects starts one read per project, each polled every 30 s. If that is slow, load groups as they scroll into view.
- Old links with `scale=day` now mean the unit days, not one single day.
- Rollback: revert the step's merge. Steps 1 and 2 store only a table width in the browser. An older binary ignores `task_links`.
