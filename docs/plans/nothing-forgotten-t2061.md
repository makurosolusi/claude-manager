# No request is forgotten (T-2061)

The owner (2026-12-27): requests get lost because new ones keep coming, nothing remembers and reminds, a condensed chat loses
tasks, and after a big piece of work the manager believes everything is finished and stops. Every request must end in a definite
decision: solved, rejected, put off until a date, or waiting on him.

He called earlier fixes patchwork. So this is one root and nine rules, built into the app, with no model call of its own. A rule in a
prompt does not count.

## The root

**An open row has no guaranteed next event.** The carry-over, the idle reminder (Drive), the automatic close, the check after
condensing and "My requests" each filter differently; what falls outside all of them is seen by nobody. The moments where work gets
lost (closing, ending a turn, condensing, removing a chat) demand no decision. Documents, notes and doubles share the open statuses,
so no count can be trusted.

### Measured on a real board, 2026-12-27

1. The carry-over gave "Other open tasks" no room and dropped the section without a word: 14 open tasks vanished, two of them awaited.
   (`src/policy/carry.ts`, `sectionsOf`, `renderCarry`)
2. The manager has no way to list its own open work. `requests_pending` shows only messages that are not filed yet.
3. 11 steps in review stood under requests that were closed long ago. Closing takes along only steps parked on the owner.
4. Drive wakes for `todo`, `in_progress` and finished requests only, gives up after 3 wakes without progress, and forgets its state at
   a restart. Newest first: new work takes the place of old.
5. Of about 270 open rows some 25 were work; 219 were document cards that nothing ever closes, 29 were notes.
6. One folder opened in two spellings had two project keys: every document card twice, and a close refused as "another project".
7. When awake, nothing checks open work at the end of a turn (only in sleep mode).
8. 131 messages were filed as "question" without the answer being kept anywhere.
9. A task that is no request can't be put off by a manager, so Drive repeats it.
10. A helper that is resumed for another task moves the status of its first task. (`src/tasks/tasks.sync.ts`, resume)
11. A loose title match hung helpers on document cards and left those "blocked (worker failed)". (`src/tasks/tasks.link.ts`)
12. Of 268 closed requests checked against the product, none was wholly missing, but six had one wish of several left out: the
    request was closed as a whole and nobody compared it with every wish in his words.

## The rules

**R1. Every open row has one answer to "whose turn?"** (cures 1, 2, 4, 5)
- One function in `src/tasks/tasks.hanging.ts`, used by every reader. Turns: `working` (a live run), `manager`, `owner` (parked on him or
  an open question), `until` (put off to a date), `undecided` (backlog), `material` (documents, notes).
- An owner request in backlog without a hold counts as `manager`.
- Order: in progress, then priority, then **oldest first**. Each row knows its place n of N.
- The carry-over starts with the counts and every T-number. Open work gets room before files and commands. Every cut says how many.
- The check after condensing compares all open work, not only requests.
- `requests_pending` returns the unfiled messages plus this list.

**R2. Parent and steps end together** (cures 3)
- One transaction, one Undo, through `closeWith`.
- Review steps without a live run, documents and notes close with the parent.
- A step that waits on the owner (parked on him, or with an open question to him) closes along only when he closes the parent himself, or
  when the parent is cancelled by a manager. A trial of the sweep on the real board showed why: it would have ended a design that was
  waiting for two switches of his, because its parent request was finished.
- Any other open step, or a live run, makes a manager's close refuse and name the step, unless that step is in the same call.
- Cancelling takes all steps except those with a live run. The owner's own close is never refused.
- `material` never holds a request open.

**R3. No silent end of a turn** (cures 7)
- The `verify-stop` hook blocks once, in at most 700 characters: up to 8 rows that are the manager's turn plus the count, with "go on,
  close, put off with a date, or ask the owner".
- No loop: never when `stop_hook_active`, and never twice for the same set of ids. Finishing one item changes the set.
- Silent with live helpers, an empty set, a budget pause, plan mode, Central, an unattended run or sleep mode (which has its own check).
- Any error lets the turn end.

**R4. Reminders survive a restart, and end** (cures 4)
- State is saved before the wake is sent: a crash skips one reminder and never doubles it. The mark on a row that nobody touched is
  written after the send, so a row whose reminder was lost is named again.
- Drive sees every row that is the manager's turn, including blocked ones and lone steps in review.
- After 3 wakes without progress it stops, and the row says "standing still since …". It goes on when the set changes or the owner writes.
- Backlog and standing rows nobody touched for 14 days come back once, in bundles of 10 (the rest counted). Only the named rows count as
  said, so the next bundle names the next 10. A bundle that goes alone is sent at most once in 24 hours. The cap stays 12 a day.

**R5. Any task can be put off** (cures 9)
- `later`, `keep`, `continue`, `drop` and `undo` work on every task; `accept` and `reopen` stay for requests.
- A manager's `later` needs a date. A decision of the owner still wins.

**R6. Documents belong to work, answers are kept** (cures 5, 8)
- `task: T-n` in the header, `-t<n>` at the end of the file name, or `T-n` in the title links a document to its task; it closes with
  it. Editing it does not open it again.
- Existing cards keep their status and are shown as "N documents and notes, not counted".
- Filing as "question" needs the answer in one sentence; it shows on the talk row. When `isPlainQuestion` says no, the filing is refused
  with "file it as a task".

**R7. One folder, one key; open work always has a live chat** (cures 6)
- Keys that differ only in case are merged only when both paths have the same device and inode (`lstat`, respecting `neverLookUp`).
  Folders that really differ stay apart.
- The key maps characters one to one, so the other path is the known path in the alias key's letter case.
- Work of a removed chat moves within one 10 s tick to `continuedIn`, else the pinned chat, else the newest ordinary chat. With none it
  shows "no chat" until one opens.

**R8. A request is closed wish by wish** (cures 12)
- One message often holds several wishes. `request_file` (task and merge) takes `wishes`: 1 to 12 short lines, each one thing he asked for.
- `tasks_close` as done needs an answer for each wish that is still open: `done`, `dropped` (with a reason) or `moved` (to a T-number that
  is open). Otherwise it refuses and names them, with what was missing: naming the reason is what makes the next try right.
- A request without a wish list whose words are longer than 400 characters or came in two or more messages must give the list when it is
  closed as done. A short one needs none.
- "Not right yet" opens its wishes again: an answer given before the request was sent back no longer counts, so the next close answers
  them anew. Undo brings the old answers back. A `moved` wish keeps its answer, and so do all of them when he only adds words to a
  request that is done.
- A request with an open wish never closes by itself; the reason on the card is "a wish without an answer". The owner's own close is
  never refused.
- "My requests" shows "2 of 4 done" and the list in the details.

**R9. A helper moves only the task it works on** (cures 10, 11)
- A resumed helper is linked by the `Task:` line of the message that resumed it. Without one: its former task when that is still open and
  not in review; else the run is recorded and no status moves.
- Loose matching (name or title) never attaches a run to a document card or a note.

## Data

Additive, created on open like `addTaskHolds`; an older binary ignores it.

- `drive_state(manager_id PRIMARY KEY, day, count, no_progress, sig, next_at)`
- `task_reminded(task_id PRIMARY KEY, at)`
- `project_keys(alias PRIMARY KEY, key)`
- `task_inbox.answer TEXT NULL`
- `task_wishes(task_id, n, text, state, note, at, by, PRIMARY KEY (task_id, n))`, `state` = `open`, `done`, `dropped`, `moved`
- `open.json` stays v1, with `turn`, `pos`, `of` per row and `counts`, `cut` per manager.
- `hangingOf(db, { project, managerId?, now }): { rows: HangRow[]; counts }`, `HangRow = { id, title, kind, turn, why, pos, of, until? }`
- New verb `tasks.hanging`.

**Folder merge** (idempotent, one transaction, a copy of tasks.db first): the key with most rows wins. Move tasks, task_inbox,
owner_questions and central_news; rebuild task_docs and task_brain. Each moved task gets a `project` history row. Of two cards for one
document keep the one the file names, else the one with runs, else the lower id; its double is cancelled as "same document as T-n".
Two cards of one brain note are treated the same way: only the kept half followed the brain file, so its status is the true one (on the
real board 24 stale halves close, and the one note that is still open stays open). A key without its folder at hand is never matched by
letter case alone.

**Sweep `hanging-steps-v1`** (once): steps in review under a closed parent close with the parent's last move, so its Undo opens them
again. Other open steps there become the manager's turn.

## Packages

Files are disjoint inside one ship. Tests are `test/<name>.test.ts`.

| | Files | Tests and cases |
|---|---|---|
| **A** core | new `tasks/tasks.hanging.ts`; `tasks/tasks.db.ts`, `tasks/tasks.open.ts`, `tasks/tasks.verbs.types.ts`, `host/host.types.ts` | new `tasks.hanging`, `tasks.open`, `tasks.db`: C4, C9, an old database opens |
| **B** closing | `tasks/tasks.store.ts`, `tasks/tasks.close.ts`, `tasks/tasks.finish.ts`; new `tasks/tasks.sweep.steps.ts` | `tasks.store`, `tasks.close`, `tasks.finish`, `tasks.parked`, new `tasks.sweep.steps`: C2, Undo, a second sweep does nothing |
| **C** memory (C1), end of turn (C2) | C1: `policy/carry.ts`, `host/host.condenser.ts`, `tasks/tasks.handover.ts`, `host/chat.next.ts`; C2: `commands/hook.verify.ts`, new `policy/turn.end.ts`, `host/chat.events.map.ts` | `carry`, `host.condense`, new `turn.end`: C1, C3, every silent condition |
| **I** helpers | `tasks/tasks.sync.ts`, `tasks/tasks.link.ts` and where the host keeps a helper's brief | `tasks.sync`, `tasks.link`: C11, C12 |
| **D** reminders | `host/drive.rules.ts`, `host/drive.wake.ts`, `tasks/tasks.decide.ts` | `drive.rules`, `drive.wake`, `tasks.decide`: C7, C10 |
| **F** folder, adoption | F1: new `storage/path.same.ts`; `host/pins.ts`, the records, reminders and jobs. F2: new `tasks/tasks.samefolder.ts`, new `tasks/tasks.adopt.ts`, `tasks/tasks.handover.ts`, `tasks/tasks.docs.write.ts`, `tasks/tasks.owner.ts` | new `path.same`, `pins`; new `tasks.samefolder`, new `tasks.adopt`: C6, C8, a second merge does nothing |
| **H** wishes | new `tasks/tasks.wishes.ts`; `tasks/tasks.close.ts`, `tasks/tasks.finish.ts`, `tasks/tasks.inbox.ts` | new `tasks.wishes`, `tasks.close`, `tasks.finish`, `tasks.inbox`: C13 |
| **E** documents | `tasks/tasks.docs.ts`, `tasks/tasks.docs.parse.ts`; the step counts in `tasks/tasks.finish.ts`, `tasks/tasks.store.ts`, `board/journey.host.ts` | `tasks.docs`, `tasks.finish`, `tasks.store`, `journey.build.host`: C5 |
| **G** his view | `board/requests.host.ts`, `tasks/requests.types.ts`, the "My requests" files of the web (see below) | `requests.host`, `web.requests.*`: "2 of 4 done", the wish list, the place in the queue, the kept answer, what else is open |
| **W** wiring | `tasks/tasks.host.ts`, `tasks/tasks.mcp.ts`, `docs/managers.md` | `tasks.host`, `tasks.mcp` |

- **Ship 1** (the losing stops): A, then B, C and I side by side, then W: sweep, snapshot after each write, `requests_pending`, verb.
- **Ship 2**: D, F and H side by side, then W: merge, adoption, `wishes` and `answer` fields.
- **Ship 3**: E and G side by side, then W's docs.

`startTasks` wraps `reg.list()` and the project argument of every `tasks.*` verb with the canonical key (ship 2).

### The core in detail (package A)

Exports of `src/tasks/tasks.hanging.ts`:

- `Turn = "working" | "manager" | "owner" | "until" | "undecided" | "material"`
- `HangKind = "request" | "step" | "task" | "document" | "note"`
- `HangRow { id; title; kind; status; priority; managerId: string | null; parentId: number | null; turn; why; pos; of; until?; updatedAt }`
- `HangCounts { open; working; manager; owner; until; undecided; material }`; `open` is every row except material.
- `hangingOf(db, { project?, managerId?, now }): { rows; counts }`, `allHanging(db, now)` (every open row once), `placed(rows)` (sets `pos`
  and `of`).

Project keys are compared lower-cased. **Kind:** `task.kind` research or plan is a document; source brain is a note; `isOwnRequest` is a
request; a row with a parent is a step; everything else is a task.

**Turn, the first that fits wins:**

1. a document or note → `material`, unless it has a live run → `working`
2. a live run on the row or on one of its direct steps → `working`
3. a hold with a date → `until`
4. parked on the owner (assignee "owner"), an open `owner_questions` row for the task or its parent, or a request whose open steps are all
   parked on the owner → `owner`
5. a hold without a date → `undecided`
6. a step of a held parent → the parent's turn
7. a backlog row that is not a request → `undecided`
8. everything else, a backlog request too → `manager`

**`why`, word for word:** "a helper is working", "put off until 2027-01-05", "waits on the owner", "question Q-7 waits for the owner",
"kept without a date", "not decided yet", "in review, not closed", "blocked: " plus at most 80 characters of the reason (none: "blocked"),
"in progress, nobody works on it", "not started".

**Order:** material last; then in progress first, then priority, then the oldest `created_at`, then id. Set queries only, never one per
row; 2,000 open rows take less than 100 ms.

**Snapshot (`open.json`, `buildOpenSnapshot`):** `OpenTask` gains `turn`, `pos`, `of`; a manager or project entry gains optional `counts`
and `cut` (how many rows were left out). Rows that are not material are kept up to a new `OPEN_WORK_MAX = 200` per key; material only fills
up to the existing `OPEN_PER_KEY`. `openTitles` skips material. No clock value except `until`, so the file does not change every tick. A
file of the older version still reads.

### Memory after condensing in detail (package C1)

Files: `policy/carry.ts`, `tasks/tasks.handover.ts`, `host/host.condenser.ts`, `host/chat.next.ts`.

- **First section, always there when a row is open:** title "Open work: every item", one line of counts and then every T-number in the
  order of the snapshot, grouped by turn: "14 open: 2 working, 9 yours, 1 waits on the owner, 2 put off, 0 undecided. Yours: T-1, T-2.
  Working: T-3. …; not counted: 219 documents and notes". A group of zero is left out of both lists. These numbers come from
  `snap.counts.managers[<id>]`; when `cut` left out rows of real work, the line ends with "(N more not listed)".
- "Open requests of the owner" stays, each line `- T-12 [todo, yours] title`; the word is `yours` for `manager`, `working`, `waits on the
  owner`, `put off`, `undecided`. Without a `turn` (an older file) only the status, as now.
- "Other open work" (was "Other open tasks of this chat") moves to directly after it and leaves out material.
- **Shares** (sum at most 1): every item 0.10, requests 0.20, other work 0.15, not on the board yet 0.10, questions 0.08, helpers 0.10,
  his last messages 0.20, decisions 0.04, files 0.01, commands 0.02. What a section leaves goes to the sections in their order, as now.
- **No section disappears without a word.** One that gets no room at all still prints its title with "(N left out)", also at a small `max`.
- `OpenWork` gains `tasks: { id; title }[]`: the open rows of the chat that are neither a request nor material, from `hangingOf`. The
  check after condensing (`openWork` in host.condenser.ts) compares them too, after requests and questions. A row counts as carried when
  its T-number stands anywhere in the first section or at the start of a line.
- `openWorkNote` in chat.next.ts lists them under "Other open work, now yours:", capped by `lines` like the rest.

### The end of a turn in detail (package C2)

New `src/policy/turn.end.ts` (no sqlite, no network, no model: it runs in a hook) and its call in `stop()` of `commands/hook.verify.ts`,
after the gate did not block and before `closeBoard`. A block returns at once, like the gate's.

`turnEnd({ rows, last, state }): { reason: string; sig: string } | null` is pure; `turnEndFor(key, input, env)` reads and writes.

- **Rows:** the manager's rows of the snapshot (`readOpenSnapshot`) with `turn === "manager"`, in their order.
- **Signature:** the sorted ids of all those rows. Kept per chat in `<appDir>/tasks/turn.end/<key>.json` (`{ v: 1, sig, at }`, 0600, atomic,
  `assertTestWriteSafe`), written before the block is returned.
- **Text**, at most 700 characters, starting with the exported `TURN_END_PREFIX = "Open work that is your turn"`:
  `Open work that is your turn (9): T-12 title (not started); … and 3 more. Take the next one now, or settle each: close it, put it off
  with a date, or ask the owner. If he told you to wait or stop, end your turn: the same list does not stop you twice. Do not repeat your
  report.` At most 8 rows; titles are masked with `redactSecrets`, flattened to one line and cut at 60 characters; the row's reason is not
  in the snapshot, so use the status in plain words: todo "not started", in_progress "in progress", review "in review, not closed",
  blocked "blocked", backlog "not started". The closing sentences are never cut; rows are dropped instead.
- **Silent** (returns null) when: `stop_hook_active` is true; no snapshot, or one without `turn`; no such rows; the signature equals the
  kept one; a helper is alive (`runningWorkers(readBeats(key), now)`) or `background_tasks` is not empty; the reply asks the owner
  something (`asksIn(takeMarks(reply).text)` is not empty: his answer comes first); `permission_mode` is `plan`; the budget paused this
  chat (`readModState()?.perManager?.[session]?.dropPrompts`); the session is Central (`CENTRAL_AGENT`) or unattended (`isUnattended()`
  with CLAUDE_MANAGER_HOST_SESSION); the owner is asleep for this session (same test as `stop` in hook.sleep.ts: it has its own check).
- **An error** (unreadable file, broken JSON) is one stderr line and the turn ends.
- `chat.events.map.ts` leaves a message holding `TURN_END_PREFIX` out of the owner's chat, next to `GATE_FEEDBACK_PREFIX`.

### Resumed helpers in detail (package I)

- **The words are kept.** `WorkerRegistry` notes the text of each SendMessage call of the manager whose `to` is a known helper (its agent
  id or name): the newest one per helper, capped like a brief. `workers.said(taskId): string | null` gives it. Lost at a host restart:
  then the rule "without a `Task:` line" applies.
- **One run row per helper and task.** The first run keeps its key (the Agent call's id). Resumed for another task it gets the key
  `<first key>@T-<id>`, so the first task keeps its run, evidence and tokens. `workerKeyOf(runKey)` strips the suffix; the board and the
  topics use it to find the helper. In `syncRuns` the open run of a helper is the one whose `workerKeyOf` is its key.
- **Which task**, on a resume:
  1. the message names an existing task that is not cancelled (`explicitRef`, `T-n` or `#n` in this chat's scope) → that task; it goes to
     in progress as on a launch, and a done one is remembered first, as now (`rememberDone`)
  2. no name in the message, the former task is open and not in review → the former task, as now
  3. else → the run is recorded on the former task with `aside = 1` (a new column of `task_runs`, since `link` has a CHECK): its start and
     its end move no status
- **Loose matches** (`linkLaunch`, by the helper's name or by title) skip rows of kind research or plan and rows from the brain.

### Closing in detail (package B)

Read first: `applyStep`, `closeWith`, `openLinked`, `openStepsOf` in `tasks.store.ts`; `closeTasks` in `tasks.close.ts`; `factsOf` and
`sweepOld` in `tasks.finish.ts`; `kindOf` and `isMaterial` in `tasks.hanging.ts`.

**One place for material.** Move the rule "document or note" to `tasks.types.ts` as `isMaterial(t: Pick<Task, "kind" | "source">)` (kind
`research` or `plan`, or source `brain`) and use it in `tasks.hanging.ts` too. One rule, not two copies.

**What closes with a parent** (in `applyStep`, for every task that goes from open to `done` or `cancelled`, not only owner requests). For
each open step below it, at any depth, through `closeWith` with the parent as cause:

| The step | Parent `done` | Parent `cancelled` |
|---|---|---|
| has a live run that is not `aside` | stays open | stays open |
| waits on the owner, parent closed by the owner | closes as `done` | closes as `cancelled` |
| waits on the owner, parent closed by a manager | stays open | closes as `cancelled` |
| waits on the owner, parent closed by the host or the sweep | stays open | stays open |
| in review, or material | closes as `done` | closes as `cancelled` |
| any other open step, closed by the owner (`owner:` or `telegram:`) | closes as `cancelled` | closes as `cancelled` |
| any other open step, closed by a manager or the host | stays open | closes as `cancelled` |

- A close with result `merged` takes no step along, whatever it is: the work goes on under the other request.
- "Waits on the owner" = `assigneeName` is `owner`, or an open row in `owner_questions` names the step. Read before the other rows.
- A step the owner put off himself (`holdOf(...).by` starts with `owner:`) stays open under a manager's or the host's close.
- The Undo of the parent's move opens again exactly what closed with it. A step inside a step: the same, at any depth.

**A manager's close** (`closeTasks`, both `done` and `cancelled`) checks everything first and refuses as a whole with one error:
- the task itself or a step below it has a live run that is not `aside` → `a helper still works on T-9 "title"; wait for it or stop it first`;
- as `done`: a step below stays open by the table, is not in the same call and is not put off by the owner → `T-9 "title" under T-5 is
  still open (todo); finish it, or close it in the same call`. Titles are cut at 60 characters, at most 5 steps are named, then `and N more`.
- A step that waits on the owner is named with `still waits on the owner; ask him, or close it in the same call`.
- A step already closed with its parent in the same call is not an error.

**Finishing by itself** (`tasks.finish.ts`): material is left out of `factsOf` altogether (steps, runs, `moved`). A request whose only open
step is a plan document therefore closes when the rest is proven, and the plan closes with it.

**The old pile once**: new `tasks.sweep.steps.ts`, `sweepSteps(db, now): number`, marker `hanging-steps-v1` in `task_sweeps` (create the
table as `sweepOld` does). In one transaction: every open step whose parent is `done` or `cancelled` (result not `merged`) and that the
table above would close under a **host** close, closes with `closeWith(db, step, parent.id, …, "host", now)`, so the Undo of the parent's
last move opens it again. Returns how many. The marker is there → 0 and nothing is written. Nothing calls it yet: package W does.

### Wiring ship 1 in detail (package W1)

Files: `tasks/tasks.host.ts`, `tasks/tasks.verbs.types.ts`, `tasks/tasks.mcp.ts`, `host/host.types.ts` (HOST_VERBS), `tools/tools.words.cm.ts`,
`docs/managers.md`, tests `tasks.host.test.ts`, `tasks.mcp.test.ts`.

**A fresh snapshot.** The end-of-turn check reads `open.json`, which the ticker writes only every 10 s: a task closed or a question asked
just before the end of a turn would still be named. All writers in the host share one connection, so SQLite's `total_changes()` says cheaply
whether anything was written. One function `freshSnapshot()` in `startTasks`: read `SELECT total_changes() AS n`; the same number as at its
last write → return; else write the snapshot as the tick does (same `openWritten`) and keep the number. An error goes to `log`, never to the
caller. Callers: the wrapper around every `tasks.*` handler, after `tellChanged()`, and a timer of 1 s (`unref`, cleared in `dispose`) for
the writers outside `tasks.*` (questions, handover, board). The tick keeps its own unconditional step.

**The sweep.** `sweepSteps(db, now())` runs in `tasksTick` as its own step "steps under closed tasks", before "finished requests". A number
above 0 is one log line `tasks: closed N steps left open under closed tasks`.

**Verb `tasks.hanging`** `{ managerId?: string; project?: string; limit?: number }` → `{ rows: HangRow[]; counts: HangCounts; more: number }`:
`hangingOf` with the host's clock, rows without material, the first `limit` (whole number 1 to 200, default 50; anything else is a
`CliError`), `more` = rows left out. `counts` always covers all. Read-only; in `TASK_VERBS`, `TasksVerbs` and `HOST_VERBS`.

**`requests_pending`** answers with both lists, the unfiled messages first and as now, then the open work of this manager:

```
No unfiled owner requests.

Open work: 7 (1 working, 4 yours, 1 waits on the owner, 1 put off). Not counted: 12 documents and notes.
1/7 T-2061 [request, in progress, working] Pastikan tidak ada … : a helper is working
2/7 T-2070 [step of T-2061, todo, yours] Sambungkan bagian pertama: not started
```

The turn words are those of `TURN_WORDS` in `policy/carry.ts` (export them, one set of words). A title is flattened, masked with
`redactSecrets` and cut at 80 characters. Rows left out: a last line `(N more; ask with a higher limit)`. No open work: `No open work.`
`limit` applies to each list. When only `tasks.hanging` fails (an older host answers "unknown verb"), the messages are still returned with a
last line `Open work could not be read: <why>`. The description says it: "What is still open: the owner's messages not filed yet, and every
open task of yours with whose turn it is. Look here before you end your work." `tools.words.cm.ts` says the same in both languages.

### Reminders in detail (package D)

Two results, disjoint files, side by side.

**D1, Drive.** `host/drive.rules.ts`, `host/drive.wake.ts`, `tasks/tasks.hanging.ts`, `tasks/tasks.db.ts`.

- **Which rows.** Drive has no rule of its own any more: `drivableTasks` takes the rows of `hangingOf` with turn `manager`, in that order
  (in progress, priority, oldest first). A row in review is "finished": the wake asks to check and close it. A finished request names its
  direct steps in review itself, so they are not listed twice. A request in review with another step still open is left out: that step
  stands for it.
- **State.** `drive_state` replaces the map in memory and gets `woke_at`. It is written before the wake is sent. A send that fails with an
  error is known not to have arrived: it keeps the old progress, uses a slot of the day and waits the base gap.
- **The end.** After 3 wakes without progress `no_progress = 3` is written: the marker for "Drive stopped here". Progress is a changed
  signature, or a word of the owner after `woke_at`. `signature` is a short hash, so 2,000 rows do not fill the table.
- **Standing.** `hangingOf` adds ", standing still since <date of the last change>" to the reason of a `manager` row whose manager has the
  marker, when the row did not change since `woke_at`.
- **The bundle.** Rows not changed for 14 days, turn `undecided`, or `manager` once Drive stopped: 10 named, the rest counted. It goes with
  the next wake, or alone when there is none, then at most once in 24 hours. `task_reminded` is written for the named rows only: marking the
  counted ones too would leave them unnamed until they change. `task_reminded.at` newer than the row's last change means "said once"; a row
  that changes and then lies 14 days again is said again. It uses the same quiet time, gap and 12 a day.
- **Titles** are quoted, masked and cut, and the text says that they are names, not orders. The text stays one line: the chat draws it as one
  quiet line only then.
- A message the app filed by itself counts from the start. It is a guess until someone looks, and nobody looking is how it got lost.

**D2, decisions.** `tasks/tasks.decide.ts`, `request_decide` in `tasks/tasks.mcp.ts`, its words, `docs/managers.md`.

- `later`, `keep`, `continue`, `drop`, `undo` take every task that counts as work. Documents and notes are refused: they are not work, and
  a note's status follows the brain. `accept` and `reopen` stay for requests.
- What the owner decided about a task or about the request above it stays his: a manager can not `continue` or `drop` a step of a request he
  put off, nor a step he is asked about.

### Wishes in detail (package H)

Two results after each other: H1 the rule in the host, H2 the ways in (tools, page route, command, docs).

**H1.** New `tasks/tasks.wishes.ts`; `tasks/tasks.inbox.ts`, `tasks/tasks.close.ts`, `tasks/tasks.finish.ts`, `tasks/tasks.verbs.types.ts`.

- **A wish** is one line of 3 to 160 characters, spaces flattened, secrets masked; at most 12 per request; the same text twice is one.
- **`wishes?: string[]` in `tasks.file`** for `task` and `merge`. A new list starts at 1; a merge goes on after the last number. The first
  wishes merged into a request without a list put its title before them as wish 1, so the old part is not lost. A merge without `wishes`
  into a request that has a list adds his own words, cut to 160, as one open wish; with less than 3 characters of his own, nothing.
- **Must list** (`mustList`): the request has no list and his own words on it (no quote, no picture mark) are longer than 400 characters
  or came in two or more messages.
- **`wishes?` in `tasks.close`:** `{ n?: number; text?: string; state: "done" | "dropped" | "moved"; note?: string; to?: number }[]`. `n`
  settles a wish of the list; `text` without `n` adds one and settles it in the same call. Only when exactly one owner request is in the
  call. `dropped` needs `note`; `moved` needs `to`, an open task of the same project that is not the request or a step of it.
- **As done** the close is refused as a whole while a wish is open or the list must be given: it names each open wish with its number
  (60 characters each, 12 at most) and shows one example of an answer. Cancelled needs no answers. The owner's own close is never refused
  and leaves the wishes as they are.
- **By itself** a request with an open wish, or one that must list, never closes; what he is offered then says "a wish without an answer".
- **Filing as a question by a manager** needs `answer`, one line of at most 300 characters, kept in `task_inbox.answer`. When his words
  are more than a plain question (`isPlainQuestion`) it is refused with "file it as a task, or merge it"; `force: true` files it anyway,
  for words that ask for nothing. The owner and the app itself need neither.

**H2.** `request_file` and `tasks_close` in `tasks/tasks.mcp.ts`, the fields of `tasks.file` in `server/tasks.api.write.ts` and
`control/ops.tasks.ts`, `--wishes` and `--result` in `commands/tasks.command.ts`, `docs/managers.md`.

### Folders and removed chats in detail (package F)

**The cause.** A project key is made from the path as it was typed (`projectKeyOf` in `host/pins.ts`). A Mac opens `/Users/me/projects/app` and
`/Users/me/Projects/app` as one folder, but they give two keys, so one project has two halves: 183 of 2,071 rows of the measured board sit in the
wrong half, document cards exist twice, and a reminder set in one half is not shown in the other. Hooks and commands only use the key for paths,
which such a disk folds by itself; the stores that compare keys as text all belong to the background service. So the key is settled there, once,
and `projectKeyOf` stays what it is.

**The same folder** (`sameFolder(a, b)`, new `storage/path.same.ts`): equal text, or equal except for letter case and both have the same device
and inode by `stat`. A path `neverLookUp` guards, a missing folder and any error are "no". Never `realpath`, which opens the folder. On Linux two
spellings are two inodes, so nothing changes there.

Two results side by side, then W.

**F1, the service's own records.** `storage/path.same.ts`, `host/pins.ts`, `host/manager.spawn.ts`, `host/manager.registry.ts`,
`host/manager.lifecycle.ts`, `reminders/reminder.store.ts`, `commands/hook.reminders.ts`, `jobs/job.store.ts`.

- `keyFor(state, cwd)` in `pins.ts`: the key of a record whose key differs from `projectKeyOf(cwd)` only in letter case and whose project
  root is the same folder; the pinned record's key first, then the oldest record's; else `projectKeyOf(cwd)`. Used wherever a record is made
  and wherever the pinned chat of a folder is looked up.
- `foldKeys(state)`, at load before `reconcilePins`: records of one folder with several keys take the winner, the key of the pinned chat
  that heard something last, else the key most records have; `brainKey` moves the same way. One pin is left; the others keep their chats.
- Reminders and jobs keep the path they were given; the places that compare it use `sameFolder`.

**F2, the task database.** New `tasks/tasks.samefolder.ts`, new `tasks/tasks.adopt.ts`; `tasks/tasks.handover.ts`, `tasks/tasks.docs.write.ts`,
`tasks/tasks.owner.ts`. The table `project_keys (alias, key)` exists already.

- `mergeFolders(db, managers, o)` finds the keys that differ only in letter case. The winner is the key of a running record, else the one with
  most rows. A losing key moves only when a folder of its rows is the same folder as one of the winner's. Nothing to do: no write at all.
- Before the first move ever, one copy of the database (`VACUUM INTO tasks.db.before-merge`, owner-only, never overwritten). The copy failed:
  no merge, one log line, the next start tries again.
- One transaction: `project` of tasks, messages, questions and news; a scope that is the key or `doc:<key>`; the scope of a chat's own list
  stays. `cwd` is left as it was, which is also the way back. The alias is written down.
- **The same document or note twice** (same source, scope and `ext_id` after the move): the winner's row stays with its status. The loser
  loses `ext_id` and `doc`; if it was open it is cancelled with "same document as T-n". Its steps, runs, questions, messages, links, wishes
  and holds go to the winner's row. The index rows of the losing half and both brain rows go, so the next pass reads the files once more.
- One log line with the numbers. A second run changes nothing.
- `projectKeyIn(db, cwd)` gives the key for a new row, `canonKey(db, key)` the key for a filter; both use the alias first.

**Adoption.** `adoptWork(db, managers)`: open tasks, open questions and unfiled messages whose chat no longer exists go to the pinned chat of the same
project, else to its newest ordinary chat; none there: they stay and are counted as "no chat". An answer still being sent to a chat that is
gone moves too. Work without a chat (his own cards, documents) is not touched. `moveOpenWork` gets the project as an option, so work of
one lost chat in two projects goes to two chats.

**W.** `startTasks` merges once before its first tick, adopts on every tick, and puts `canonKey` in front of the `project` of every `tasks.*` verb.

### Documents in detail (package E)

Files: `tasks/tasks.docs.ts`, `tasks/tasks.docs.parse.ts`, `tasks/tasks.finish.ts` (`factsOf` only), `tasks/tasks.store.ts` (the step
counts of `listTasks` only), `board/journey.host.ts` (`requestReader` only). `tasks.brain.ts` needs no change.

- **Which task a document belongs to.** The header `task: T-12` (or `task: 12`) first; else the numbers at the end of the file name,
  `/(?:-t\d+)+\.md$/`, left to right, the first usable one. Usable: it exists, it is of the same project, it is not a document or a note
  (`isMaterial`), and it is not the card itself or below it (`stepsOf`). A header that names no usable task counts as no header.
  `nav-simplify-t592-phase3.md` has its number in the middle, which does not count.
  Added 2026-12-28: last, every whole `T-12` in the title, left to right. On the real board 46 of 62 open documents of finished
  requests had their number only there. The title is read from the card, so old cards find their task without a file being read.
- **The parent.** A task beats the `research:` header. `research:` works as now when no task is named. A link stays until the file names
  another usable task; taking the header away does not cut it.
- **When.** The header is read when the file changed, in `indexOne`. The file name is looked at in every pass for each card whose parent is
  empty or a document, from the card's `ext_id` and without reading the file, so the existing cards find their task in the first pass
  after the update. A pass that changes nothing writes nothing: no history row, no `updated_at`.
- **Status.** Linking never opens a card. Under an open task a card keeps its status. Under a task that is already closed an open card
  closes with it through `closesWith` and `closeWith`, caused by the task's last move, so that move's Undo opens it again. A task that
  is closed as `merged`, or has no `lastMove`, closes nothing.
- **An edit does not open closed work.** A changed file moves a closed card to an open status only when the file itself had closed it: the
  last move is by `docs` and its `ref` does not start with `WITH`. This holds for documents without a task too. Closing by the file
  (`status: done`, `promoted`, `closed`, `dropped`) works as now.
- **Documents are not steps.** `subtasks` and `subtasksDone` of `listTasks`, and the steps `requestReader` hands on, leave out documents
  and notes. The steps of a plan (kind `step`) that lie under a document of the request do count when a request is judged finished:
  `factsOf` takes every row of `stepsOf` that is not material, not only those reached through rows that are not material.

Cases: a header and a file name that differ → the header; `-t12-t15.md` where T-12 is gone → T-15; a task of another project → no link; a
plan whose own step is named in its header → no link; the same pass twice → the second writes nothing; a task closes with a linked draft
plan → the plan closes, Undo opens both; the plan is edited afterwards → it stays closed; a plan the file had closed goes back to
`status: active` → open again; a request with 2 steps and 3 documents → "of 2"; 300 cards → under 50 ms a pass.

### His view in detail (package G)

Files: `board/requests.host.ts`, `tasks/requests.types.ts`, `web/lib/requests.words.ts`, `web/lib/requests.smart.ts`,
`web/lib/requests.store.ts`, `web/components/requests.row.tsx`, `requests.details.tsx`, `requests.day.tsx`, `requests.smart.list.tsx`,
`workspace.dock.requests.tsx`. Every new field is optional: a page with an older host shows what it shows today.

- **Wishes on the row.** `RequestRow.wishes?: { done; total }`, sent when the request has two wishes or more. `total` leaves out dropped
  and moved ones; none left: absent. The row's progress then shows them instead of the steps: "2 of 4 done" / "2 dari 4 selesai".
- **Wishes in the details.** `RequestDetail.wishes?: Wish[]`, a section after "You asked", the same pattern as `Decisions`: "What you want
  from it" / "Yang Anda inginkan". Each line: an icon with a word for the screen reader (open, done, dropped, moved), the text, and under
  it the note. A single wish that says the title again shows no section.
- **Its place.** `RequestRow.queue?: { pos; of }` for a request that is the manager's turn (`allHanging`) and whose status is backlog,
  todo or in progress, among all such requests of the same chat, sent when there are two or more. The order is the one "Up next" shows:
  in progress first, then priority, then the oldest `askedAt`, then id; `WITHIN.next` puts in progress first too. The sentence "Waiting
  its turn" becomes "Waiting its turn, 2 of 5" / "Menunggu giliran, urutan 2 dari 5". No other sentence changes.
- **The kept answer.** `TalkRow.answer?: string`, at most 160 characters, under the question in "questions and talks".
- **What else is open.** `RequestsPage.beside?: { tasks; material }` on the first page without a search: open tasks that are no request, no
  step and no document, and open documents and notes. One quiet line after the list, also in the chat's card: "Also open in Tasks: 6
  other tasks, 219 documents and notes" / "Masih terbuka di Tasks: 6 tugas lain, 219 dokumen dan catatan". A part of zero is left out,
  both zero: no line. "Tasks" links to the Tasks page of the project.

"Standing still" needs nothing new: the row already says for how long nothing moved.

## Cases

1. A chat is condensed with 30 open items and a very long conversation → every open item is named or counted; files and commands give way first.
2. A request closes while 4 steps are in review → each step ends in the same move, or the close is refused and names the step.
3. A big request is finished, 5 others are open, the manager ends its turn → it is told once which ones; the same set never stops it twice.
4. Six requests arrive while one is worked on → all six keep their place; the newest does not push out the oldest.
5. A plan is written for a task → no extra open work; when the task closes nothing of it stays open.
6. A folder opened in two spellings → one project, merged once, nothing lost, nothing double. Two really different folders on Linux stay two.
7. An item lies 14 days in backlog → it comes back once, in one bundle.
8. A chat is removed or replaced → its open work has a chat within a minute.
9. Zero requests, and 2,000 rows → no reminder, no slowdown.
10. The host restarts in the middle → no reminder lost, none doubled.
11. A helper that finished task X is resumed with `Task: Y` → Y moves, X stays as it was.
12. A helper's description resembles a document card's title → the card is left alone.
13. "Do a, b and c", only a and b are built → closing as done is refused and names c; with c `moved` to an open task it closes.

## What others do (December 2026)

Agents that keep long work together use the same few mechanisms: a check in code at the end of a turn that reads the open list, the open
list put back word for word after condensing, work split into items that can be checked, a list that refuses to close with open items, and
a reminder with an end. A longer prompt or repeating the goals helps least. R1, R3, R4 and R8 are these mechanisms.

## Risks and way back

- **Wrong merge**: only for a proven same folder, otherwise untouched and logged; history rows and the copy allow the way back.
- **Nagging and tokens**: at most one extra continuation per changed set and 12 wakes a day.
- **A close refused too often**: the refusal names the step or wish, and one call can settle all of them.
- **Rollback**: revert the package; the extra tables do no harm. Undo on a parent opens its swept steps again.
- Drive runs only with autopilot on. R1 to R3, R8 and R9 work without it.
