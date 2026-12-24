# Build plan for "Your requests" (T-1275)

Intent: `your-requests.md`. Where the two differ, this file wins.

**Recommendation.** Build the read in the board host, not the task host. `chatNow` (`src/board/board.host.ts:133`) already holds each chat's live state, so the panel and the widget cannot disagree. Stage 1 needs no schema change. The widget sits beside "Tugas", which stays.

## Decisions
1. **State:** no new status, because the CHECK can't widen without a table rebuild (`tasks.db.ts:25`).
   - Put off/kept = `backlog` + a `task_holds` row. Stopped = `cancelled`.
   - Drive never wakes on `backlog` (`drive.wake.ts:24`), and older dashboards still read it.
   - The host tick brings a put-off request back.
2. **Decisions:** one append-only `task_history` row, `kind:'field', field:'decision'`, for owner and manager alike. It can't be `comment`: an owner comment counts as "sent back" (`tasks.finish.ts:54`). The web words it in EN/ID.
3. **Read:** pages of whole days in the browser's time zone, so day counts are right. Details load on open. Masking stays in `send()` (`tasks.api.ts:48`).
4. **Coverage:** the whole project, all its chats, removed ones too.
5. **Actions:** one verb, `tasks.decide`. Only Continue and a due return wake the manager; the rest are notes. None unlocks push, deploy or release (rule at `tasks.owner.ts:10`).
6. **Stage 3:** plain host rules, no model.
7. **UI:** id `requests`, right after `work`, in saved orders too.

**Where the intent plan is wrong**
- Unfiled messages must show in stage 1 ("just received"), or requests still vanish.
- The 30-day prune deletes every inbox row (`tasks.inbox.ts:220`), first about 17 Jan. Fix it in stage 1.
- Hide close reasons until stage 3 (team jargon). Show "done, checked" or "done, not double-checked".
- Ask can ship in stage 1 (`pickTask` exists).

## Shared types (new `src/tasks/requests.types.ts`; A writes it first)
```ts
export type RequestState = JourneyState | "received" | "checking" | "cancelled" | "later" | "kept";
export type DecisionAct = "later" | "keep" | "continue" | "drop" | "reopen";
export interface RequestDecision { act: DecisionAct; by: "owner"|"manager"|"host"; at: number; until?: number; why?: string }
export interface RequestRow {
  key: string; // "T:12", or "M:34" when unfiled
  id: number|null; managerId: string|null; chatOpen: boolean;
  title: string; label: string|null; state: RequestState; status: TaskStatus|null;
  askedAt: number; updatedAt: number; closedAt: number|null;
  done: number; total: number; waiting: number; unverified: boolean;
  last: JourneyEvent|null; decision?: RequestDecision; // stage 2
}
export interface TalkRow { id: number; managerId: string; at: number; text: string } // max 160 chars
export interface RequestDay { day: string; rows: RequestRow[]; talks: TalkRow[] } // YYYY-MM-DD in tz
export interface RequestsPage { days: RequestDay[]; next: string|null; openEarlier?: RequestRow[] } // first page only
export interface RequestDetail { journey: Journey; messages: { managerId: string; at: number; text: string }[]; decisions?: RequestDecision[]; result?: string|null }
```
- `JourneyEvent` gains optional `say?: { key: string; what?: string; who?: string }`, one key per template in `journey.build.ts:24-31`. `text` stays for older clients.
- `tasks.requests {project, tz, before?}` → `RequestsPage`; `tasks.request {id}` → `RequestDetail`.
- HTTP: `GET /api/tasks/requests` and `/api/tasks/requests/:id`. Invalid `tz` or `before` gives 400.

## Stage 1: reading (ship first)
**A. Host and API**
- New: `src/tasks/requests.types.ts`, `src/board/requests.host.ts`, `src/tasks/pointing.line.ts`.
- Edit: `src/board/{board.host,journey.types,journey.build}.ts`, `src/tasks/{tasks.verbs.types,tasks.inbox}.ts`, `src/host/host.types.ts`, `src/server/tasks.api.ts`, `src/web/lib/companion.focus.ts`.
1. Query `source='owner' AND parent_id IS NULL AND (kind='request' OR kind IS NULL)` for the project, plus open and question inbox rows. Add days until there are at least 30 rows; `next` = start of the oldest day sent.
2. State comes from `requestReader` with `chatNow` for a live chat, or an idle `WorkView` for a removed one. `cancelled` must be mapped from the status, since `requestState` calls it done (`work.state.ts:105`).
3. Move `splitPointing` (`companion.focus.ts:111`) to the pure file and re-export it. Strip per message, including a line cut at 2000 characters or sitting mid-text.
4. Add `INBOX_ROW_KEEP_MS` = 365 days for the prune. Leave `INBOX_KEEP_MS`, which habits uses.
5. Register both verbs in `HOST_VERBS` (`host.types.ts:294`) and `SHUTDOWN_SAFE_VERBS` (`:304`).

**B. Rows and details**
- New: `src/web/components/requests.{row,details,day}.tsx`, `src/web/lib/requests.words.ts`.
- Edit: `src/web/components/workspace.journey.timeline.tsx` (word `say`, fall back to `text`).
- Row: name, state, "4 of 7", last event, Ask. Details reuse `JourneyDetails`. Targets are 44 px; the row wraps at 360 px.

**C. Store and wiring**
- New: `src/web/lib/requests.store.ts`, `src/web/components/workspace.dock.requests.tsx`.
- Edit: `src/web/lib/{workspace.layout,workspace.dock.order}.ts`, `src/web/components/{workspace.dock,dock.expanded.body,workspace.active}.tsx`, `docs/dashboard.md`, `test/web.dock.work.test.tsx` and other dock tests that break.
- Use `useDockRead` (it keeps old data on failure), every 30 s, keyed on the board's journey states. Refetch page one only and merge by `key`; older pages and open details stay.
- Copy the `since`-after-`needs` rule in `orderCards` (`workspace.dock.order.ts:19`) for `requests` after `work`.
- Pass `onAsk={data.fold.write}` to both `ChatDock`s (`workspace.active.tsx:88,91`). In the drawer, close it first.

**Words**

| EN | ID |
|---|---|
| Your requests | Permintaan Anda |
| 4 still open from earlier days | 4 dari hari sebelumnya belum selesai |
| just received | baru diterima |
| 5 questions and talks | 5 pertanyaan dan obrolan |
| No requests yet. What you ask in the chat appears here. | Belum ada permintaan. Yang Anda minta di chat muncul di sini. |

**Tests:** `bun test test/requests.host.test.ts test/web.requests.test.tsx test/web.dock.work.test.tsx`, then `bunx tsc --noEmit`.
- Host: day edge in Asia/Makassar and across DST; no gap or repeat between pages; removed chat shown; other project absent; pointing line never sent; privacy masks; a 31-day-old question survives.
- Web: a refresh keeps an open row; read-only has no Ask; empty and error states; saved order.

**Leave out:** actions, results, search, filters, jump to the exact message.

## Stage 2: actions
Schema, created on open with no version bump: `task_holds(task_id INTEGER PRIMARY KEY, until INTEGER, from_status TEXT NOT NULL, by TEXT NOT NULL, why TEXT, at INTEGER NOT NULL)`. Null `until` = kept. A hold counts only while the task is `backlog`.

Verb: `tasks.decide {id, act: DecisionAct|"undo", from: TaskStatus, until?, why?, by}` → `{task, decision}`.

**A. Host**
- New: `src/tasks/tasks.decide.ts`.
- Edit: `src/tasks/{tasks.db,tasks.host,tasks.finish,tasks.verbs.types}.ts`, `src/host/{drive.wake,host.types}.ts`, `src/board/requests.host.ts`.
1. Write status, hold and decision in one transaction. A stale `from` gives 409.
2. Give the status row `ref='decide:<act>'` and skip it in `SENT_BACK`, or a put-off request would look sent back.
3. Skip held requests in closing and in `asks()` (`tasks.finish.ts:340`).
4. Exclude steps from Drive when their parent is held or cancelled.
5. Undo reverses the last decision only if nothing moved since.
6. Stop doesn't kill running helpers: it notes the manager and shows how many are still finishing.

**B. API and manager tool:** `src/server/{tasks.api,tasks.api.write}.ts`, `src/tasks/tasks.mcp.ts` (`request_decide`, same verb).

**C. Web**
- New: `src/web/components/requests.actions.tsx`.
- Edit: `src/web/components/requests.{row,details}.tsx`, `src/web/lib/requests.{words,store}.ts`.
- Two buttons on the row, the rest in a menu. "Do first" reuses `tasks.priority`. On 409, reload the row and say it changed meanwhile.

**Tests:** return at `until`, once, also after a host restart; budget paused gives a note, not a wake; undo after a move gives 409; Drive skips held steps; an older binary moving the task voids the hold.

## Stage 3: nothing evaporates
**A. Host**
- New: `src/tasks/tasks.autofile.ts`.
- Edit: `src/tasks/{tasks.db,tasks.types,tasks.store,tasks.host,tasks.inbox,tasks.close,tasks.finish,tasks.verbs.types}.ts`, `src/host/host.types.ts`, `src/board/requests.host.ts`.
1. When a chat is idle after a turn, file its open rows: question, exact duplicate (merge), else a `backlog` task titled from his first sentence, `filed_by:'host'`.
2. Add a nullable `tasks.result`. Automatic closes store a code (`merged`, `answered`, `closed_by_you`) that the web words.
3. `tasks.rename {id, title, label?, by}` keeps the old title in history and leaves `updated_at` alone, so old tasks don't jump up the list.

**B. Manager tools:** `src/tasks/tasks.mcp.ts`. `tasks_close` requires `result` for owner requests. `request_file` may rename or merge host-filed rows.

**C. Web:** `src/web/components/requests.details.tsx`, `src/web/lib/requests.words.ts`.

**Tests:** filing twice creates one task; no send to the manager; rename keeps `updated_at`; every close path has a result.

## Risks and rollback
- **Read cost:** several small queries per request. Measure page one on a copy of real data; if slow, reuse the memo pattern.
- **Wrong auto-filing:** low harm, because the row is visible, renameable and in `backlog`.
- **Rollback:** revert the stage's commits. New tables and columns are ignored by older code; held tasks stay as ordinary `backlog`.

## Claims
- The design rests on code I read; no tests, typecheck or build were run.
- Files marked new are proposals. Every cited line was read or grepped.

## Open (not read, check first)
- `tasks.api.write.ts` guards, before stage 2 B.
- Whether older drawers accept a `field:'decision'` row, before stage 2.
- Whether other dock tests hold the widget list (stage 1 C).

**Questions for the owner:** none. Default to confirm in passing: messages are kept 365 days instead of 30.
**Next:** start stage 1 A with the types file, then B and C in parallel.