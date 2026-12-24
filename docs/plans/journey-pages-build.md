# Build plan: Tasks and requests pages with a timeline (T-1322)

Intent: `journey-pages.md`. Changes by the manager: task 1 is split in 1a (host and API) and 1b (pages and menu), built side by side on the same types; `components/timeline.view.tsx` already exists for sessions, so every new web file of the timeline is named `journey.timeline.*` instead of `timeline.*`.

Two thin global pages, `#/tasks` and `#/requests`, plus a full My requests view in the workspace, all reusing `TasksView` and `RequestsView`. The timeline is a third layout, `mode=timeline`. Its past states come from replaying `task_history` through the existing `requestState()` (`src/board/work.state.ts:99`), so there is no second rule for what a state means. All projects shows one summary line per project, and rows are read only for opened projects.

## Decisions
**1. Routes**
- **Main menu:** after Central (`src/web/lib/shell.routes.ts:59`), "Tasks"/"Tugas" and "My requests"/"Permintaan saya". The phone drawer uses the same list.
- **Project:** a "My requests" button beside Tasks opens `#/workspace?root&chat&view=requests` as a full page. The Tasks button still opens its side panel.
- **Back to chat:** the existing `closeHref` (`src/web/lib/tasks.route.ts:29`), because it keeps `chat=`.
- **Already broken today:** `src/web/components/workspace.dock.since.tsx:90` links to `#/tasks`, which does not exist. Step 1 fixes it.

**2. Requests read for all projects**
- Same verb with an explicit `all: true`, so a missing project stays a 400 and never widens the read.
- Paging and masking stay as they are.
- Hidden projects are dropped in the host with `isHidden` (`src/projects/projects.hidden.ts:71`). Private ones stay visible: that list only keeps projects out of the global brain.
- The two spellings are merged on macOS and Windows only, since Linux folders may differ by case.

**3. Timeline read**
- Two host verbs behind GET endpoints; types below.
- Existing indexes cover it: `tasks_project`, `tasks_parent`, `task_history_task`, `task_runs_task`, `owner_questions_task`.

**4. Timeline view**
- Percent-positioned divs, no chart library.

**5. Must not change**
- Layout and polling of the two dock cards; Tasks panel, board and list defaults.
- `checkRead`/`checkWrite`.
- `src/web/lib/drive.guard.ts`.
- **One deliberate exception:** the requests card also shows requests stored under the project's other spelling.

## Interfaces
```ts
// src/tasks/requests.types.ts
export interface ProjectPlace { root: string; name: string }  // root is masked by send()
// RequestRow gains: place?: ProjectPlace   (all-projects read only)

// src/board/project.scope.ts (new)
export interface ProjectScope { keys: string[]; place: ProjectPlace }
export function projectScopes(db: Database, a: { project?: string; all?: true },
  hidden: readonly string[], platform?: string): ProjectScope[];
// root = the stored cwd whose dashed form equals the key, else MIN(cwd); no disk access

// src/tasks/timeline.types.ts (new)
export type TimelineKind = "requests" | "tasks";
export type TimelineState = RequestState | "unknown";
export interface TimelinePiece { from: number; to: number | null; state: TimelineState } // null = now
export interface TimelineMark { at: number; kind: "sent_back" | "put_off" | "decision" | "finished" | "cancelled" }
export interface TimelineBar { id: number; title: string; state: TimelineState; status: TaskStatus;
  askedAt: number; closedAt: number | null; pieces: TimelinePiece[]; marks: TimelineMark[] }
export interface TimelineRow extends TimelineBar { managerId: string | null; steps: TimelineBar[]; moreSteps: number }
export interface TimelinePage { place: ProjectPlace; rows: TimelineRow[]; next: string | null; knownFrom: number | null }
export interface TimelineProject { place: ProjectPlace; asked: number; finished: number; open: number }

// src/tasks/tasks.verbs.types.ts
"tasks.requests": { args: { project?: string; all?: true; tz: string; before?: string }; result: RequestsPage };
"tasks.timeline": { args: { project: string; kind: TimelineKind; from: number; to: number; cursor?: string }; result: TimelinePage };
"tasks.timeline.projects": { args: { kind: TimelineKind; from: number; to: number }; result: { projects: TimelineProject[] } };
// tasks.list args gain visible?: true (drops hidden projects; sent only by #/tasks)
```
**HTTP:** `GET /api/tasks/requests?all=1&tz=`, `/api/tasks/timeline?project&kind&from&to&cursor`, `/api/tasks/timeline/projects?kind&from&to`.

**Limits:** range up to 92 days, 100 rows a page, 20 steps a row (`moreSteps` says the rest).

**Which rows:** top-level tasks created before `to` that are open or closed after `from`; research and plan documents are left out. Order is open first, then newest id. Cursor is `"<0|1>:<id>"`.

**How pieces are derived** (pure function, one pass over status, assignee, run and question events):
- **First message to filing:** `received`.
- **Requests:** at each event, build the facts and call `requestState()`, then `fateOf()`.
- **Steps and plain tasks:** `stepState()`, mapped to the same words.
- **Unknown:** from `created_at` to the first history row when that row is not `created`; also any stretch where a row's `old` differs from the replayed status.
- **Held:** a `decision` row `later` or `keep` gives `later` or `kept` until the next status row (same rule as `heldSql`).
- **Waiting for him:** an `owner_questions` row on the task from `asked_at` to `closed_at`, or the assignee being the owner.
- **Closed and reopened:** done or cancelled ends the bar. A reopen leaves a gap and starts a new piece.
- **Sent back:** `why = BOUNCE_WHY` or decision `reopen`. Skip `ref` starting `decide:` so it is not marked twice.
- **Now:** `state` on an open request comes from the card's own reader. If it differs from the replay, the last piece changes only from a known `since`, otherwise at now.

## Steps
**Task 1: pages, menu, requests for all projects (ships alone)**
- **Host and API:**
  - `src/board/project.scope.ts` (new)
  - `src/board/requests.host.ts`: `project IN (…)`, `all`, `place`; export the state reader
  - `src/tasks/requests.types.ts`, `src/tasks/tasks.verbs.types.ts`, `src/tasks/tasks.store.ts` (`visible`), `src/server/tasks.api.ts`
- **Pages** (all under `src/web/`):
  - `pages/tasks.page.tsx` and `pages/requests.page.tsx` (new)
  - `components/requests.screen.tsx` (new): bar, `RequestsView` and its 30 s read, for both places
  - `components/requests.toggle.tsx` (new)
  - `app.routes.tsx`, `pages/workspace.page.tsx`, `components/workspace.rail.tsx`, `components/workspace.rail.compact.tsx`, `components/tasks.panel.tsx` (title; no "Show beside" for requests)
- **Links and store:**
  - `lib/tasks.route.ts`, `lib/tasks.link.ts`, `components/tasks.view.tsx`: links stay on `/tasks` when opened there
  - `components/tasks.toolbar.tsx`: no "This project" switch without a project
  - `lib/tasks.view.ts`, `lib/tasks.client.ts`: send `visible`
  - `lib/requests.store.ts` (key `"*"` means all), `components/requests.row.tsx` (project name)
- **Menu registries:** `lib/shell.routes.ts`, `lib/icon.map.ts`, `lib/palette.words.ts`, `src/control/open.links.ts`, `src/features/features.registry.ts`
- **Docs:** `docs/dashboard.md`
- **Don't touch:** `workspace.dock.tsx`, `workspace.dock.requests.tsx`, `drive.guard.ts`

**Task 2: timeline reads**
- `src/tasks/timeline.types.ts` (new, commit first), `src/board/timeline.build.ts` (new, pure), `src/board/timeline.host.ts` (new, both verbs)
- Register in `src/board/board.host.ts:254`, `src/host/host.types.ts` (both verb lists, `:309` and `:319`), `src/tasks/tasks.verbs.types.ts` and `src/server/tasks.api.ts` (before the `ITEM` match)
- **Don't touch:** `src/web`, `work.state.ts`, the database schema

**Task 3: timeline view for one project**
- New under `src/web/`: `lib/timeline.scale.ts`, `lib/timeline.words.ts`, `lib/timeline.client.ts`, `components/timeline.view.tsx`, `components/timeline.row.tsx`, `components/timeline.days.tsx` (phone)
- Edited: `lib/tasks.view.ts` (`TasksMode` gains `"timeline"`), `lib/tasks.route.ts` (keep `scale`, `at`), `components/tasks.toolbar.tsx`, `components/tasks.view.tsx`, `components/requests.screen.tsx`
- **Behaviour:**
  - Day, week and month scale, today line, "Back to today". Default is the last 7 days plus everything unfinished; older starts show an arrow and their date.
  - Existing `FilterChips` and `REQUEST_WORDS`. Chips filter loaded rows, and "Show more" stays while pages remain.
  - Each piece has a colour plus a word or icon. Each row is a button whose accessible name lists its pieces in words with times. Up/Down moves rows, Right/Left opens and closes steps, Enter opens the existing details.
  - Poll every 30 s, page one only, and only when the range includes now.
  - Phone: a vertical list per day.
- **Don't touch:** `src/board`, `src/server`

**Task 4: timeline for all projects**
- `src/web/components/timeline.projects.tsx` (new), `src/web/pages/tasks.page.tsx`, `src/web/pages/requests.page.tsx`, `docs/dashboard.md`
- One line per project: asked, finished, still open. The first five with activity start open, and each reads its own page.
- **Don't touch:** the host, or Task 3's components

## Parallel split
Task 1 goes first. Then 2 and 3 run in parallel with no shared file; 3 starts once 2 has committed the types. Task 4 comes last. Files listed again in a later task pass on only after the earlier one is merged.

## Tests (`bun test <file>`)
| Task | File | Proves |
|---|---|---|
| 1 | `test/requests.host.test.ts` | "all projects page without gap or repeat", "hidden project never appears", "two spellings are one project", "no project and no all is a 400" |
| 1 | `test/tasks.api.test.ts` | "all=1 masks paths in privacy mode"; the existing 403 tests, extended to the new paths |
| 1 | `test/shell.routes.test.ts` | 12 menu items (now 10), both languages |
| 1 | `test/web.tasks.route.test.ts` | "links on /tasks stay there", "requests goes back to the same chat" |
| 2 | `test/timeline.build.test.ts` (new) | one test each: unknown start, broken chain, held, question, parked, reopened, cancelled |
| 2 | `test/timeline.host.test.ts` (new) | "the last state equals the card's", "pages do not repeat", "100 requests with 8 steps under 200 ms", "queries use the indexes" |
| 3 | `test/web.timeline.test.tsx` (new) | scale across a clock change, words without colour, keyboard, phone list, EN and ID |
| 4 | `test/web.timeline.projects.test.tsx` (new) | summary equals the rows; a closed project reads nothing |

After each task also run `claude-manager test --changed`.

## Risks and rollback
- **Bar and card disagree:** caught by the "equals the card's" test.
- **Gaps in the record:** past tool approvals and chat failures are not in `task_history`, and a resumed run loses its earlier end (`src/tasks/tasks.store.ts:196`). Those stretches show the state around them. I propose no new recording; the view should say so in one line.
- **Hidden project leaks:** covered by a test on every all-projects read. The "Needs you" strip on `#/tasks` keeps today's all-projects behaviour.
- **New dashboard with an old host:** the read fails, and the page must show the error, not an empty list. Test this in Task 1.
- **Speed:** the 200 ms is a target, not a measurement.
- **Rollback:** revert the task's merge; no data changes.

## Left out
New task on the global page, dragging bars, export, remote machines in the timeline, server-side chip filters.

## Question for the owner
Q-29, planned as nested. Side by side changes only `timeline.view.tsx` and `timeline.days.tsx`, which would draw `steps` as always-visible rows. The reads stay the same.

## Evidence
- Read: the intent document and the code cited above.
- **Not verified:** that `useRecents(undefined)` returns the chats of all projects (`src/web/lib/workspace.use.ts:50`); Task 1 should check it first.
- **Not verified:** the row counts in the brief, and timings on real data.