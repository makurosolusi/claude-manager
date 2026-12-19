# Tasks page UX audit and plan (T-122)

Owner order 2026-12-19, laptop manager audit (architect/opus). Board height + inbox fold already done in 4510a973. Owner-proposed defaults: plan/research docs move to a Docs tab; Accept is one click with Undo; owner Send back counts as "sent back".

STATUS: DONE. The audit and a 4-phase plan are below. Phase 1 is web-only, phases 2–3 make small host changes, and nothing needs a schema change or a new dependency.

## 1. Audit

**Information**
1. **Doc cards show file paths as titles.** When a doc has no H1, `src/tasks/tasks.docs.ts:111` uses `rel` as the title, and the card prints it as is (`tasks.board.card.tsx:48`).
2. **Cards don't show what is happening.** The list query (`src/tasks/tasks.store.ts:150-154`) only counts runs, so a card can't show the worker, model, run state, outcome or how long it has run. Fields that exist but are never shown on a card: `assigneeModel`, `startedAt`, `estMin`, `branch`, `origin`, `runs`. With "All projects" selected, no card says which project or manager it belongs to.
3. **The summary and analytics are numbers you can't act on.** `tasks.view.tsx:60` and `tasks.analytics.tsx:42-58` aren't links. "97 tasks" and "1 of 2 runs passed" don't say which task or which run.

**Flow**
4. **Sorting messages is buried.** The inbox sits under four rows of controls, oldest first, with three equal-weight buttons. The API supports Drop but there is no Drop button (`tasks.inbox.tsx:42-47`, `tasks.client.ts:34`).
5. **Review has no review action.** Moving a card to Done takes a drag or Alt+→. The drawer only offers priority and comment (`tasks.drawer.tsx:108-121`), and a stale review only gets a chip.
6. **Backlog (31) is mostly auto-indexed plan/research cards** (`kind` plan/research), mixed in with real work.

**Interaction / visual**
7. **Four stacked control rows push the board down** (`tasks.view.tsx:60-93`). The seven status chips repeat the board's columns.
8. **Keyboard support stops at arrows and Alt+arrows on the board** (`tasks.board.keys.ts`). There is no `/` to search, no `n` for a new task, and no action keys on a focused card.
9. **Cards look flat** (`tasks.board.card.tsx:41-71`). Id and time sit on the top line, then title, then a stack of chips. The blocked reason is small red text at the bottom, and a running card looks the same as a waiting one.

**Smartness**
10. **The app knows things it doesn't surface.** It detects duplicates, but only after you submit, as a 409 (`src/tasks/tasks.inbox.ts:122-125`). It also knows about stale reviews (`mergeNotDetected`), unassigned tasks (`managerId` null), unverified results, and runs whose outcome is `stalled`. None of this turns into a suggested next step.

## 2. Target design

The owner directs several managers. The page should answer one question first: **what needs me, and what is moving?**

- **Top bar (keep):** Tasks · Back to chat.
- **One command row:** view tabs **Needs you (n) · Active · All · Docs**, search (`/`), one **Filters** button with a count (project, manager, agent, machine), and **New task** (`n`). The status chips appear only in List view. Everything stays in the URL, so the tabs work as saved views without any storage.
- **"Needs you" strip:** one row of cards, most urgent first. Each card gives a one-line reason and one main button:
  - **Inbox message.** Run the existing `bestContained` (`src/tasks/tasks.link.ts:56`, no Node imports) against open tasks. A match gives "Looks like T-12 *title*" and **Merge**. A message ending in `?` gives **Just a question**. Otherwise **File**, with the title already filled in. Drop goes in an overflow menu.
  - **Review:** **Accept** (`setStatus(id,"done","review")`) and **Send back** (status to in progress, plus a comment).
  - **Blocked:** shows `why`, with **Open chat** and **Unblock**.
  - **Stuck:** "In progress, no worker for 15 min" leads to **Nudge manager** (`addComment`). Separately, "Over estimate" fires when elapsed time is more than 1.5× `estMin`.
  - **Unassigned:** "Nobody was told" leads to **Assign**.
  - **Empty state:** "Nothing needs you · 3 workers running".
- **Board:** To do · In progress · Review · Blocked · Done, plus Backlog. Doc cards only appear under the Docs view.
  - A card shows: readable title, project/manager chip (when not scoped to one project), worker · model · elapsed against the estimate (coloured with `timeTone` from `worker.watch.badge.tsx`), and outcome/verify state.
  - The reason line goes at the top, styled by tone.
  - A running card gets a quiet pulse that stops under `motion-reduce`.
- **Drawer:** its header shows the same main action as the strip.
- **Missing data:** the live "last activity" line (NowRow) only exists in each manager's board (`/api/managers/:id/board`). It is not in the task data, so it is left for phase 4.

## 3. Phased plan

**Phase 1 (M, web only, highest visible value)**
- New `src/web/lib/tasks.signals.ts` (pure, about 120 lines): `attention(items, inbox, now)` returns `{kind, id, reason, action}`, and `inboxSuggestion(text, openTasks)`. It reuses `bestContained`, `mergeNotDetected` and `isOpen`.
- New `src/web/components/tasks.attention.tsx` (under 200 lines): the "Needs you" strip. Its actions call the existing `setStatus`, `addComment` and `fileInbox`. The inbox row moves into it, so `tasks.inbox.tsx` is reused or slimmed.
- `src/web/lib/tasks.docs.ts`: add `cardTitle(t)`. If the title equals the doc path, turn the file name into words; then apply `stripTaskId`. Use it in `tasks.board.card.tsx`, `tasks.list.tsx` and `tasks.drawer.tsx`.
- `tasks.view.tsx`: remove the summary line, show status chips only in List view, and pass full `TaskListItem[]` as the open tasks.
- Tests: new `test/web.tasks.signals.test.ts`, extend `test/web.tasks.ui.test.tsx`, run `bun test test/web.tasks.*`.

**Phase 2 (M, live cards)**
- `src/tasks/tasks.store.ts` `listTasks`: add the latest run through a correlated subquery. It uses the existing index `task_runs_task` (`tasks.db.ts:47`), so there is no migration.
- `tasks.types.ts`: `TaskListItem.lastRun?: {name, role, model, wstatus, startedAt, endedAt, outcome}`.
- Card: add the worker/model/elapsed line and the outcome chip.
- `tasks.signals.ts`: add the stuck and over-estimate rules.
- Tests: `test/tasks.store.test.ts`, `test/web.tasks.ui.test.tsx`.

**Phase 3 (S-M, views and keyboard)**
- `tasks.view.ts`: add `filtersOf`/`paramsOf` `view` + `kind`.
- `src/server/tasks.api.ts` `listArgs` and `tasks.store.ts` `filters()`: add a `docs=only|hide` clause.
- `tasks.view.tsx`: the command row and Filters popover. Reuse `SidePanel` or a native `<details>`.
- `tasks.board.tsx` `onKey`: `/`, `n`, `a` (accept), `b` (send back), with `aria-keyshortcuts`.
- Tests: `test/web.tasks.view.test.ts`, `test/tasks.api.test.ts`.

**Phase 4 (M, optional)**
- Group Done into Today / This week.
- Make analytics numbers links to filters ("1 failed run → T-n").
- Show "Last activity" from each live manager's `fetchBoard`.
- Files: `tasks.analytics.tsx`, `tasks.board.tsx`, `src/web/lib/board.client.ts` (reuse).

**For every phase:** run the targeted tests with `claude-manager test --changed`. A tester then checks the page in a browser at 1440 px and 390 px: keyboard only, 44 px touch targets on phones, reduced motion on. Every touched file stays under 300 lines. The largest are the board at 167 and the store at about 205.

## 4. Risks and questions for the owner

Risks:
- The latest-run subquery adds work to every 10-second poll. It is cheap with the existing index, and a store test covers it.
- Accept and Send back already notify the manager (`tasks.owner.ts:121`), so a misclick sends a note. An Undo toast mitigates this.

Questions:
1. Hide plan/research doc cards from the board by default and show them under **Docs**? **Recommend yes.**
2. Should Send back count as a "sent back" in analytics? That needs a small host change so the owner's status change records `why=bounce` (`tasks.owner.ts:118`). **Recommend yes.**
3. Should Accept move to Done in one click with Undo, rather than asking for confirmation? **Recommend yes.**

Key files:
- /Users/bip/Documents/makuro-solusi/claude-smart-model/src/web/components/tasks.view.tsx
- /Users/bip/Documents/makuro-solusi/claude-smart-model/src/web/components/tasks.board.card.tsx
- /Users/bip/Documents/makuro-solusi/claude-smart-model/src/web/components/tasks.inbox.tsx
- /Users/bip/Documents/makuro-solusi/claude-smart-model/src/tasks/tasks.store.ts
- /Users/bip/Documents/makuro-solusi/claude-smart-model/src/tasks/tasks.link.ts
- /Users/bip/Documents/makuro-solusi/claude-smart-model/src/tasks/tasks.docs.ts