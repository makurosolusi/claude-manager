# Central's own page (#490)

The owner's words (2026-12-24): a page or menu for Central in the sidebar, "just like a manager you can chat and discuss with, but only for Central, so it is more in one place"; the companion may still appear anywhere. He said yes to: the full chat, an overview of all projects, what waits for him, and the work Central handed out.

Rules: one conversation, never a second one. Nothing he sees today is removed. No setting, no first step: the page works on the first click. No model call to build the overview. English and Indonesian from the first version. Usable at 360 px.

## Shape
New page `#/central?chat=<id>` = `WorkspaceFrame` + `ActiveChat`, with the overview in the left rail's place.
- Wide: icon sidebar | Waiting for you, Projects, Handed out | chat.
- 360 px: the chat fills the screen; a header button with the number waiting opens the overview as a drawer, which also holds the app's Menu button (`SHELL_MENU_EVENT`, `app.tsx:68-73`).

Rejected: the overview inside `WorkspacePage` (tied to the last project, `workspace.page.tsx:76,231`); redirecting old links (the Workspace can remember Central as its last chat, so its own icon would throw him to Central). Old links keep working as they do now.

## Data
- Waiting: `NeedsSection` as it is (`needs.list.tsx:165`), answered in the row.
- Projects: GET `/api/central` → `central.overview {}`; live state from `useManagerRows` + `useNeeds` (`stuck`: `manager.record.ts:10`).
- Handed out: `handoffs` of the same GET. `central.delegate` leaves no usable record today: `moveInbox` overwrites where a message came from (`tasks.inbox.move.ts:11-18`) and reports live in memory only (`central.ts:81,149`), hence one small table.
- Polling: `startVisiblePoll`, 60 s (`OVERVIEW_REFRESH_MS`), only while the tab is visible.
- Guard: an agent caller gets 403 through `callerOfRequest(req)?.agent`; answers pass `maskDeep` (as `needs.api.ts:39,69-73`).

## Parts (merge A → B → C → D; files don't overlap)

### A. Host and route
- `src/tasks/tasks.db.ts`: `CREATE TABLE IF NOT EXISTS central_handoffs` at open, no version bump (pattern `:111-131`). Columns: id, at, project, cwd, manager_id, text, inbox_ids, delivered, report_kind, report_title, report_at. No backfill.
- New `src/host/central.handoffs.ts`: `addHandoff`, `stampReport` (that manager's latest handoff), `listHandoffs` (20 newest; rows over 90 days are deleted).
- `src/host/central.ts`: call both in delegate/report inside try/catch with a log line, so a failed record never fails the handoff.
- `src/host/host.types.ts`: `CentralOverview.handoffs?: CentralHandoff[]`, filled only when no `managerId` is given, so the MCP answer does not change.
- `src/server/central.api.ts`: add GET; update the comment at `api.routes.ts:156`.
- Tests: new `test/central.handoffs.test.ts`; `test/central.api.test.ts`, `test/central.verbs.test.ts`, `test/mcp.central.test.ts`. Prove: owner 200; agent 403 without a host call; host down; an old database opens; a failing table does not fail delegate.

```ts
interface CentralHandoff { id: number; at: number; project: string; managerId: string;
  text: string; // masked, at most 140 characters
  delivered: "turn" | "note" | "held"; tasks: { id: number; status: string }[]; // through task_inbox.task_id
  report: { kind: string; title: string; at: number } | null }
```

### B. Overview blocks (not shown yet)
- New `src/web/lib/central.overview.ts`: `useCentralOverview()`; `projectState(p, rows, needs)` → `stuck | needs_you | working | idle | off`; `handoffState(h)` → the task's state, else the report, else sent/held.
- New `src/web/components/central.projects.tsx`, `central.handoffs.tsx`, `central.side.tsx`: `CentralSide({ readOnly, onNavigate })`. Stuck projects first; a row opens that manager's chat.
- Empty: "Nothing handed out yet. Ask Central to pass work to a project." / "Belum ada yang diserahkan. Minta Central meneruskan pekerjaan ke sebuah proyek."
- A report belongs to the manager's latest handoff, which can be the wrong one of several: label it "last report".
- Test: new `test/web.central.overview.test.tsx` (en/id, empty, error, order).

### C. Page and icon
- New `src/web/pages/central.page.tsx`: find `centralOf(rows)`; when absent `ensureCentral()` once, then `location.replace` with its id. A stale id → today's Central. Empty rows also mean the host is down (`managers.list.store.ts:8`): show the error and Try again. Read-only: say so.
- Give `ActiveChat` a root from `pickRoot` as now; without one, uploads other than pictures fail (`workspace.attach.ts:204`). No project side panels. Carry over the sign-in sheet and `handOver` (`workspace.page.tsx:114-123,173-177`).
- `workspace.frame.tsx`: prop `railAs?: { label: string; key: string; count?: number }`, so hiding the chat list does not hide the overview.
- `lib/hash.route.ts`: `isChatPath(path)` for `/workspace` and `/central`.
- `app.tsx:79` (`full`), `app.routes.tsx`, `lib/shell.routes.ts` (Central second, after Workspace), `lib/icon.map.ts` (Compass), `lib/palette.words.ts`, `src/features/features.registry.ts`, `src/control/open.links.ts`.
- To check: file links in the chat without `onOpenFile`; if dead, open them in the Workspace.
- Tests: new `test/web.central.page.test.tsx`; `test/shell.routes.test.ts` (9 → 10), `test/web.workspace.test.ts`, `test/web.nav.sections.test.tsx`, `test/features.map.test.ts`, `test/palette.nav.test.ts`, `test/web.lang.test.ts`.

### D. Ways in
- `lib/central.ts`: `centralHref(id?)` → `#/central`.
- `workspace.central.row.tsx`: straight to the page, which starts Central.
- `presence.menu.tsx:87-100`: the row always shows and leads to the page; "Show the companion" becomes its own button while it is minimised.
- `companion.layer.tsx:413,418`, `lib/needs.jump.ts:31`, `pointing.chip.tsx:36`, `lib/install.app.ts:115`: use `isChatPath`. `companion.layer.tsx` is at 497 lines: no net growth.
- `lib/overview.suggest.ts:139`: Central's items open this page. `docs/managers.md:20`.
- Tests: `test/web.central.row.test.tsx`, `test/web.central.naming.test.tsx`, `test/web.presence.central.test.tsx`, `test/web.overview.suggest.test.ts`, `test/web.install.app.test.tsx`, plus `chatIsOpen` on `/central`.

## Risks
- Handoffs made before part A can't be recovered; the list starts empty.
- Rollback: revert D → C → B → A; an older app ignores the table.
