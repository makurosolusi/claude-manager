STATUS: DONE: backbone plan for one status source, stored questions, one "Needs you" list and finished requests that close themselves. Read-only: nothing was run.

# Backbone of the workspace page

## Summary
1. One pure module, `src/board/work.state.ts`, turns facts into one state plus a reason for a request, a chat and a project. Host and page both import it.
2. Host facts reach the page in the existing `list` and `board` answers. The five current rules are deleted.
3. Questions get their own table, `owner_questions`, in tasks.db, filed with one MCP tool, `owner_question`. A task parked on "owner" still counts and shows in the same list.
4. A question left only in prose is recorded by the host at turn end. It blocks nothing, costs no model turn, and goes away when he next writes in that chat.
5. An answer closes a question once (compare-and-set) and reaches the manager as an app turn, so it can never act as a push, release or permission order.
6. One host-built list, `needs.list`, gives one count for bell, sidebar, tab title, Overview and Tasks.
7. Requests whose steps are all checked and merged close by themselves, with Undo. Unproven ones become one grouped card that asks once.
8. The old pile runs through the same rule once: proven ones close as one line with Undo, the rest join that card.
9. One new broadcast event, `work`, replaces the 5-second inbox poll and the "wait for turn end" refresh.
10. Order: contracts (1 coder), host rules (3 parallel), delivery (2 parallel), page (3 parallel). No new dependency.

## Open decisions (none blocks the start)
| | Question | Recommendation |
|---|---|---|
| D1 | Close fully proven requests without asking? | Yes, Undo for 24 h |
| D2 | Close unproven old requests automatically? | No: one card, "Close all" / "Show" / "Later" |
| D3 | What counts in the number? | Only what waits on him. Team checks, unread chats and reminders do not |
| D4 | Record prose questions without the manager filing them? | Yes |
| D5 | Hold a button answer 5 s before sending, for Undo? | Yes |
| D6 | Snooze times | Tonight 19:00, Tomorrow 09:00, host clock |

## 1. Status

```ts
// src/board/work.state.ts: pure, no node imports; at runtime it reuses only pure helpers (calmError, stoppedExit, isOpen)
export type WorkState = "waiting" | "failed" | "working" | "paused" | "next" | "idle" | "done";
export type WorkReason =
  | "approval" | "question" | "parked"                                  // waiting
  | "crash" | "turn-failed" | "blocked"                                 // failed
  | "turn" | "workers" | "shell" | "switching"                          // working
  | "budget" | "stopped" | "connection" | "resuming" | "asleep" | "check" | "quiet" // paused
  | "not-started" | "ready" | "finished";                               // next, idle, done
export interface WorkView { state: WorkState; reason: WorkReason; since: number | null; workers: number; asks: number; detail?: string }
export interface ChatFacts {
  status: ManagerStatus; exit: ManagerRecord["exit"]; resumeAt?: string; lastTurnOk?: boolean; lastError?: TurnError;
  turnOpen: boolean; workers: number; shells: number; budgetPaused: boolean; ownerStopped: boolean;
  approvals: { kind: ApprovalKind; at: number }[]; asks: number; lastEventAt: number | null;
}
export interface RequestFacts {
  status: TaskStatus; why: string | null; steps: { status: TaskStatus; parked: boolean; liveRun: boolean }[];
  liveRuns: number; endedRuns: number; approvals: number; asks: number;
  current: boolean;   // the chat's turn is open and this is the request of his last filed message
  chat: WorkView;
}
export function chatState(f: ChatFacts, now = Date.now()): WorkView;    // now: is `resumeAt` still ahead
export function requestState(f: RequestFacts): WorkView;
export function projectState(chats: readonly WorkView[]): WorkView;     // waiting > failed > working > paused > idle
export function stepState(t: { status: TaskStatus; parked: boolean }, live: boolean): StepState | "waiting" | null; // waiting = parked on the owner
export function stuckReason(...): string | null;                        // moved from tasks.signals.ts:46
export const factsOfRow: (m: ManagerRow) => ChatFacts;                  // page fallback when a row has no `state`
```

**Chat: first match wins**

| # | Fact | State / reason |
|---|---|---|
| 1 | Pending approval, plan, AskUserQuestion or terminal prompt | waiting / approval or question |
| 2 | Crash and `resumeAt` ahead | paused / resuming |
| 3 | Exit crash, crash-loop, crash-unsafe, startup-failed, missing-transcript, or `problem: "interrupted"` | failed / crash |
| 4 | `lastError.retrying` | working / switching |
| 5 | Turn open or starting | working / turn |
| 6 | Workers or shells running | working / workers or shell |
| 7 | Last turn failed and not `calmError` | failed / turn-failed |
| 8 | Filed question open, nothing running | waiting / question |
| 9 | Exit `budget` and the budget is still paused | paused / budget |
| 10 | Exit `connection` | paused / connection |
| 11 | Stopped by the owner | paused / stopped |
| 12 | Any other suspend | paused / asleep |
| 13 | Else | idle / ready |

While something runs, a filed question does not hide the work: state stays `working` and `asks` is above 0, so the row shows both. Row 9 fixes X14: with the limit off it falls to row 12.

Two exits would never reach their own row, so rows 3 and 7 leave them out:
- The host marks a budget cut mid-work `problem: "interrupted"` with a failed turn of class `interrupted` (`crash.resume.ts`, `alertCut`). Row 3 skips `interrupted` when the exit is `budget`; row 7 skips the class `interrupted`.
- A chat parked with no usable connection always has a failed last turn. Row 7 skips the exit `connection`.

`factsOfRow` cannot know filed questions or shells: it claims none of them. A budget exit is the budget's pause until the host marks it `lifted`. `liveRuns` and `endedRuns` count the runs of the request and its steps together. A step follows the request's order: live run, parked, blocked.

**Request: first match wins**

| # | Fact | State / reason |
|---|---|---|
| 1 | Done or cancelled | done / finished |
| 2 | Approval whose `agentId` is one of this request's runs | waiting / approval |
| 3 | Live run on the request or a step, or `current` | working |
| 4 | Open question on it, or a parked step | waiting / question or parked |
| 5 | Request or a step blocked | failed / blocked |
| 6 | Chat failed or paused for budget, connection or owner stop, and the request has started | that state and reason |
| 7 | In review, or all steps done | paused / check |
| 8 | Started, nothing running | paused / quiet |
| 9 | Never started | next / not-started |

- An approval without `agentId` belongs to the chat, not to a card (B9).
- **Host down or old data is not a state.** The page keeps the last view and marks it "as of 14:02" when the socket is down or the read failed. "All clear" needs a fresh, complete read with count 0.
- **Callers.** `board.host.ts` gathers facts. `summary(id)` adds `state: WorkView`, computed fresh and never from the 10 s memo, so `list` carries it on each row as `board.state` (without `detail`). `Journey.work` is the `requestState` view; `Journey.state` is its word for the card. The open chat calls `chatState` on its live socket data.

**Deleted**

| File | Goes |
|---|---|
| `board/board.build.ts` | `STATE_OF`, `stateOf` (:5, :26) |
| `board/journey.build.ts` | `fallbackSteps`, `stateOf`, the state ternary (:55, :61, :150), approvals added to every card (:140) |
| `web/lib/workspace.sidebar.model.ts` | `WORKING`, own status mapping (:66, :109), the "needs" half of `attentionOf`. `isWorking` stays as a one-line wrapper |
| `web/lib/workspace.turn.ts` | mood guessing in `activityOf` (:83): it takes a `WorkView`; "Planning…" only for working / turn |
| `web/lib/tasks.signals.ts` | `stuckReason`, the "review" kind |

Unfiled, stuck, over-estimate and unassigned tasks stay on the Tasks page under "For the team" and are not counted.

With no steps, a card uses the request's own runs (T1). `etaOf` takes the longest running step plus the waiting ones (T9). `Card.open` is split into `openBy: { next, check, stuck }` (B12).

## 2. Questions to the owner

**Storage.** A separate table: questions as tasks would inflate the board counts this plan repairs. Created on every open like `addRequestsAndDocs` (`tasks.db.ts:90`), with no version bump, so an older binary still opens the file.

```sql
CREATE TABLE IF NOT EXISTS owner_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, manager_id TEXT NOT NULL, project TEXT NOT NULL,
  task_id INTEGER REFERENCES tasks(id), text TEXT NOT NULL, recommend TEXT, options TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'tool', asked_at INTEGER NOT NULL, passed INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'open', answer TEXT, by TEXT, closed_at INTEGER, why TEXT,
  delivery_uuid TEXT, delivered_at INTEGER);
CREATE INDEX IF NOT EXISTS owner_questions_open ON owner_questions(state, manager_id, asked_at);
CREATE TABLE IF NOT EXISTS needs_snooze (key TEXT PRIMARY KEY, until INTEGER NOT NULL, by TEXT NOT NULL);
```

**Filing.** `owner_question { action: "ask" | "close" | "list", question, recommend?, options?, task?, id?, why? }`.
- Limits: question 300 characters, recommendation 80, four options of 60, ten open per chat. Text goes through `redactSecrets`.
- An open question with the same words beside the polite ones (`sameQuestion`) returns the existing Q-n; a word more is another question. One whose answer is on its way counts only when the text is the same but for case, spaces and punctuation (`exactQuestion`).
- AskUserQuestion stays for "I cannot continue now". A parked task with no linked question shows as a question with its title.

**Prose check.** `asksIn(reply)` in `questions.detect.ts` is pure and runs in the `verify-stop` hook. Its result travels in the existing `board.close` call as `asks`, so there is no second call and no block.
- It skips code blocks and quotes, and takes at most 5: items under a heading such as "Masih menunggu Bapak", "Menunggu Bapak" or "Waiting on you", or a last-paragraph sentence that ends in "?" and holds "boleh saya", "apakah saya", "mau saya", "may I", "shall I" or "do you want me".
- It reads the advice from "saran saya: …" or "my advice: …".
- The host drops items that match an open question, or repeat the text of one closed in the last 24 h, and skips message turns (`inMessageTurn`) and unattended sessions.
- When it records one, it queues one `appendAlert` line for the next prompt: "File questions with owner_question."

**Answering**

| Channel | Path |
|---|---|
| Button on the page or a paired phone | `POST /api/needs/answer` |
| Typed "ya", "tidak" or an exact option | Goes to the manager as today. `tasks.capture` (already only his own words, web and Telegram) then closes the question |
| "ya semua" with two or more open | Page: the list with each recommended answer, then "Send N answers". Telegram: the same list with Confirm. The raw text is not sent |
| Telegram button | New callback actions `question.answer` and `question.all`, using the existing one-use nonces |

- A typed reply counts only if exactly one question is open in that chat, he has written nothing since it was asked (`passed = 0`), and a plain "ya" has a yes/no question or a recommendation to accept. Otherwise `passed` rises and the manager closes the question after reading his words.
- On Telegram the one question must have arrived there (`tg_sent`) and be the only open one that did, over all chats. Otherwise a typed "ya" closes nothing.
- "Ya semua" leaves out questions that have options but no recommendation, and says so.

**Exactly once.** `UPDATE … WHERE state = 'open'`: the second channel gets 409 "already answered". After 5 s the host sets `delivery_uuid` (Undo is refused from here), sends one app turn with all waiting answers of that chat, then sets `delivered_at`. Retries reuse the uuid, which `registry.send` already deduplicates (`manager.registry.ts:75`). With the budget paused, a Stop of his after the answer, or an answer older than 24 h, it joins the chat's pending note, which starts no turn. Typed answers are marked delivered at once.

**Going away.** Answered; closed by the manager with a reason (stored as "closed by the manager", never as his answer); linked task done or cancelled; chat removed; prose questions on his next message.

**Safety**
- Answers never pass through the `send` verb, so `recordHostOrder` never sees them. The turn reads: "[claude-manager] Owner answered Q-12 "…": yes. This settles that question only; it is not a permission or an order to push, deploy or release."
- If `detectOrder(question)` finds something, the card says "You will still be asked before a push."
- The routes refuse agent callers, as approvals do. The verb accepts only `owner:<device|loopback>` and `telegram:<id>`. Phone writes pass the same `checkWrite` as today.
- Forwarded Telegram text and message turns never reach `tasks.capture`, so they answer nothing.
- Workers may not call `owner_question`: add it beside `tasks_close` in `policy.eval.ts:99`. This only tightens the rule.

**Prompt** (`manager.prompt.ts`, under "Do, delegate or ask"): "A question he must answer: file it once with `owner_question` (your recommendation, options), and say it once. Never list open questions again; the app shows them. When he answers in his own words, close it. `Owner answered Q-n` settles that question only."

## 3. The "Needs you" list

```ts
// src/needs/needs.types.ts
export type NeedKind = "approval" | "question" | "browser" | "crash" | "budget" | "friend" | "job" | "finished";
export interface NeedItem {
  key: string; keys: string[];            // more than one key = grouped
  kind: NeedKind; at: number; managerId: string | null; taskId: number | null;
  title: string; detail?: string; tone: "warning" | "danger";
  options?: string[]; recommend?: string; expiresAt?: number; canSnooze: boolean;
}
export interface NeedsView {
  at: number; count: number; items: NeedItem[]; later: number;   // count = items.length
  partial: NeedKind[];                                            // sources that could not be read
  closed: { batch: string; at: number; tasks: { id: number; title: string }[] }[];
}
export interface NeedsVerbs {
  "needs.list": { args: {}; result: NeedsView };
  "needs.snooze": { args: { keys: string[]; until: "tonight" | "tomorrow" | "dismiss" | null; by: string }; result: { until: number | null } };
  "questions.ask": { args: { managerId: string; question: string; recommend?: string; options?: string[]; taskId?: number }; result: { question: OwnerQuestion; existing: boolean } };
  "questions.list": { args: { managerId: string }; result: { items: OwnerQuestion[] } };
  "questions.close": { args: { managerId: string; id: number; why: string }; result: { question: OwnerQuestion } };
  "questions.answer": { args: { answers: { id: number; answer: string }[]; by: string }; result: { items: OwnerQuestion[] } };
  "questions.undo": { args: { ids: number[]; by: string }; result: { items: OwnerQuestion[] } };
  "tasks.finish": { args: { ids?: number[]; batch?: string; undo?: boolean; by: string }; result: { batch: string; tasks: Task[] } };
}
```
`OwnerQuestion` mirrors the table in camelCase, plus `delivered: boolean`. `source` is `tool` or `prose`; `state` is `open`, `answered` or `closed`. A verb without a handler answers 501.

| Order | Kind | Source | Actions | Snooze |
|---|---|---|---|---|
| 1 | approval, policy request, blocking question | `Approvals.pending()`, policy requests | existing answer routes | no |
| 2 | browser | registry with `needsYouReason` | Take over (link) | no |
| 3 | question | table, parked tasks | options, free text; Undo 5 s | yes |
| 4 | crash, failed turn | `WorkView` failed | Resume, Open | dismiss |
| 5 | budget, no connection | `WorkView` paused | Open budget or Connections | yes |
| 6 | friend's request | peers review rows, same `asksWork` test as the Inbox | Open | yes |
| 7 | failed job | last run failed or timed out | Run again, Open | dismiss |
| 8 | finished | section 4 | Close (Undo), Show | yes |

- Inside an order: oldest first. A blocked request is the manager's job, so it appears only if he files a question.
- Grouping: approvals of the same chat, tool and input become one card whose button answers each approval separately, never with "always". All finished requests form one card. Questions are never merged.
- Dismiss lasts until the thing changes, because the key holds the run id, exit time or `updatedAt`.
- At zero there is no badge and no card. Snoozed items show only as "2 later", which opens their names (`laterItems`).
- Unread finished chats stay in the bell below the list, without a number. Reminders keep their own widget.
- `nextUp` in `overview.suggest.ts` becomes the mapping from `NeedItem` to row and buttons. "Open" on a question jumps to the chat (X20).

## 4. Finished requests close by themselves

`src/tasks/tasks.finish.ts`, run after `syncReview` in the 10 s tick. A request closes when all of these hold:
1. `kind = request`, `source = owner`, still open.
2. At least one linked run, and every step not cancelled is done.
3. `completeGuard` passes over all runs of the request and its steps, and not as `unverified`: ended, checked, merged.
4. Every done step has a run. A step closed only on the manager's word is not proof.
5. No open question or parked step, no open turn, and 10 minutes without a change.
6. A run ended after he last sent it back: any move of his on it or a step (but to done or cancelled), a comment of his, or a message of his merged into it. Undo of a Close he asked for is none: the request is back in the list as it was. A message of his in its chat that nobody filed yet holds it for 24 h at most.

It writes a normal status row: by `host`, why "every step checked and merged", ref `auto:<batch>`. Undo restores the `old` status from that row. At most 5 git checks per tick, each request at most every 10 minutes.

**Asks once** when nothing runs and either the work looks done but rule 3 or 4 fails and it has been quiet for 24 h, or nothing has moved for 14 days. "Not yet" dismisses it until it changes. `running` and `uncommitted` never ask.

**Reopening:** Undo for 24 h, or a move on the Tasks page at any time.

**Old pile:** one pass recorded as `finished-requests-v1` in `task_sweeps`, without the 10-minute wait, as one batch: "Closed 9 finished requests · Undo". The rest fall into the "asks once" card.

## 5. "Since you left"
Built in `src/since/`. It reads `task_history` (indexed by kind and time), `task_runs`, the Needs you list and `requests.cost_usd`. One mark for all devices in `since_state` (tasks.db) says when he was last here, from the pages' own `voice.seen` ping (a click, key or scroll); before the first one it is the newest `seen` in the sidebar document. The absence stays open until one device says he saw the card, so it is told once, also across a restart. The same facts make the morning summary on Telegram (`telegram.morning`).

## 6. Events

`{ type: "work"; id: string; managerIds: string[] }`: broadcast, no texts, collected for 250 ms.

| Cause | How the host knows |
|---|---|
| Task change | `MAX(task_history.id)` moved after a tick or a `tasks.*` write |
| Worker ended, turn ended | `onEvent` starts `tasks.tick()` early |
| Approval, status, budget | `onEvent` |
| Question or snooze | their verbs |
| Jobs, friends, browser, snooze over | the needs view is compared on each 10 s host tick |

A second event, `{ type: "question"; managerId; question }`, goes through `onEvent` so Telegram can send it. Prose questions are not sent: he already gets that reply.

`managers.hub.ts` forwards `work` only from the global feed and outside `voiceSeen`; its 50-id memory would otherwise push out voice ids. The page rereads on `work`, on reconnect, on becoming visible and on `bevent`. Polling stays only while the socket is down or the dashboard is read-only, which gets no broadcasts.

## 7. Build plan

**P0. Contracts (1 coder, merged first)**
1. New `src/board/work.state.ts`, `test/work.state.test.ts`.
2. New `src/needs/needs.types.ts`. Register its verbs in `src/host/host.types.ts` and both events in `src/host/host.event.types.ts`. Add `asks?: { text: string; recommend?: string }[]` to `board.close`.
3. `src/tasks/tasks.db.ts`: both tables. Test in `test/tasks.db.test.ts`.

**P1. Host rules (3 parallel)**

| Group | Owns | Work |
|---|---|---|
| A State | `src/board/*` except `work.state.ts`; `test/board.*`, `test/journey.*` | Section 1 on the host. `startBoard` also returns `state(id)` and calls `onAsks(id, asks)` |
| B Questions | new `src/tasks/questions.{store,detect,host}.ts`; `tasks.mcp.ts`, `commands/hook.verify.ts`, `hook.verify.record.ts`, `policy/policy.eval.ts`, `roles/prompts/manager.prompt.ts`; `test/questions.*`, `test/mcp.server.test.ts`, `test/hook.verify*`, `test/policy.tasks.close.test.ts` | Section 2. `startQuestions(d)` returns `{ handlers, typed(args), fileProse(id, asks), tick() }` |
| C Finish | new `src/tasks/tasks.finish.ts`; `tasks.sync.ts` (export `guardRuns`), `tasks.host.ts`; `test/tasks.finish.test.ts`, `test/tasks.host.test.ts` | Section 4, verb `tasks.finish`, new deps `onOwnerText` (from `tasks.capture`) and `onChanged` |

**P2. Delivery (2 parallel, after P1)**

| Group | Owns | Work |
|---|---|---|
| D Needs | new `src/needs/needs.{build,host}.ts`, `src/server/needs.api.ts`, `src/web/lib/needs.store.ts`; `host.wiring.ts`, `host.dispatch.ts`, `host.budget.ts`, `managers.hub.ts`, `api.routes.ts`, `control/ops.catalog.ts`, `docs/control.md`; `test/needs.*` | Pure `buildNeeds(sources, snoozes, now)`, wiring, events. Routes: GET `/api/needs`, POST `answer`, `undo`, `snooze`, `finish`, listed in `EXEMPT` with the consent reason. `budgetHealth` takes the live pause. The store exports `useNeeds()`, `refreshNeeds()`, `onWork(fn)` |
| E Telegram | `telegram.{contracts,callbacks,notify,inbound}.ts` and their tests | Question message with buttons, "ya semua" with Confirm |

**P3. Page (3 parallel, after P2)**

| Group | Owns | Work |
|---|---|---|
| F Counts | `web/lib/use.managers.ts`, `managers.inbox.ts`, `managers.attention.ts`, `tab.status.ts`, `tab.status.use.ts`, `use.nav.live.ts`, `components/needs.badge.tsx` | Every count reads `useNeeds().count`; delete `countNeedsYou` and the 5 s poll. Unread messages stay separate |
| G Status | `web/lib/workspace.sidebar.model.ts`, `workspace.turn.ts`, `workspace.journey.ts`, `board.client.ts`; `components/workspace.projects*.tsx`, `workspace.journey.tsx`, `workspace.active.tsx`, `work.card.debt.tsx` | Show `WorkView` ("2 working", "Stopped by an error"); reread the board on `work` |
| H List | `web/lib/overview.suggest.ts`, `tasks.signals.ts`; `components/workspace.dock.next.tsx`, `workspace.dock.work.tsx`, `tasks.attention.tsx`, `tasks.view.tsx`, `workspace.composer.tsx` | Rows, actions, Undo, snooze, "ya semua" list, honest "All clear" |

P0 to P2, F and G are wave 1. H may ship with wave 3, but its "All clear" fix (X6) belongs in wave 1. Each group adds its `changes/` line.

## 8. Tests that prove it
Run one file per call, for example `bun test test/work.state.test.ts`, then `bunx tsc --noEmit`.
- **State:** one case per table row, plus each neighbouring pair to pin which wins; X7, X9, X13, X14, B9 and B16 by name.
- **Detect:** Indonesian and English hits; no hit on code, quotes, "nothing needed from you" or an ordinary question.
- **Questions:** two channels at once give one 409; Undo before and after 5 s; a failed send retries under one uuid; "ya" with 0, 1 and 2 open; "ya" after another message; a message turn records nothing.
- **Safety:** an answer "push now" writes no order; an agent caller gets 403; a worker's `owner_question` is refused.
- **Finish:** each of the six rules failing alone keeps it open; Undo restores the old status and it never closes again; the sweep runs once.
- **Needs:** order, grouping, snooze end, `partial`, and one fixture read by badge, tab, sidebar and Tasks with the same number.
- **Events:** a task change emits one `work`; 60 of them do not repeat a voice clip. `test/control.parity.test.ts` stays green.

## 9. Risks and rollback
- **Wrong close:** strict proof plus Undo. Turn it off by removing one call in the tick.
- **Wrong prose question:** gone on his next message; one click dismisses it.
- **Host crash between sending and marking:** the answer can arrive twice, with the same Q-n. Preferred over losing it.
- **Git cost of closing:** capped per tick.
- **Older host during an update:** rows without `state` use `factsOfRow`.
- **Rollback:** revert the merge. Tables are additive and ignored by older code; closed requests stay reopenable.

## 10. Not to build
- A generic rules engine, a second event bus, a state library, or a stored copy of any status.
- Blocking the Stop hook for questions, or a model that detects them.
- Snooze for approvals, "always allow" from a group, or closing on the manager's word alone.
- A table for "Since you left", or migrating existing owner-parked tasks.

## Not verified
- That `sendLedger` retries a failed send under the same uuid (group B checks first; else it clears the uuid on a definite failure).
- The six pictured bugs were read in code, not reproduced.
- `asksWork` lives in web code; group D checks it is importable by the host, else moves it to `src/peers/`.