# Live card per request (T-1757)

**The choice**
1. Each request gets one card, fixed under his message that started it, in place of today's small fate line.
2. The app draws it from the stored link between message and request, so it costs no tokens and nobody can forget it.
3. It uses the same row and wording code as "Your requests", so the two cannot disagree.
4. The card has no deciding buttons; it says where they are.
5. The strip above the chat stays as the index that leads to each card, and there is no setting, polling or schema change.

**Assumption:** "his message" means the first message filed to the request in this chat.

## 1. Place
| | Under his message (pick) | Moves to the newest place |
|---|---|---|
| Good | Order never changes, no jumps | Always in sight |
| Bad | Scrolls away | Rows jump; five requests shuffle |
| His part | One click in the strip | Find it again each time |

- **Long chat:** the strip row jumps to the card through `locator.locate({kind:"user", uuid})`, which can load earlier messages (`src/web/lib/chat.locate.ts:11,83`).
- **Five at once:** five cards, each under its own message. The strip shows three and "more".

## 2. Trigger
- The app only. `task_inbox` links message to task, and `buildFates` already reads it (`src/board/journey.fate.ts:10`).
- `T-n` pointing by the manager can come later with the same component.

## What it replaces
| Today | Then |
|---|---|
| `FateLine` (`workspace.fate.tsx:10`) | Replaced by the card. Stays for unfiled messages and older hosts |
| Later messages on the same request | "Added to: name", a link to the card, no state |
| Strip (`workspace.journey.tsx:97`) | Stays; slice 2 moves its details into the card |
| "Waiting for helpers" line | Stays: it is about the chat's turn |
| Closing card (`workspace.answer.tsx:100`) | Hidden when the answered message has a card and nothing is unverified |
| Proof in a reply | Stays full size; the card shows it small |

**Buttons:** approvals and questions stay in the chat, "It's done / Not yet" in "Needs you", and "Done / Not right yet" in "Your requests".

## 3. Data
- **Exists:** `GET /api/managers/:id/board`, re-read on the `work` event, turn end and helper change. `rowsOf` (`src/board/requests.host.ts:167`) already gives state, next, result, decision, checked and closed time, also for closed requests.
- **Missing:** the first message, who runs now and since when (`stepOf` carries the task's start, `journey.build.ts:74`), and the newest proof.
- **Proof delay:** I found no event when a proof is shared, so it shows at the next board read, normally the turn's end.

```ts
// src/board/request.card.types.ts (new)
export const CARDS_MAX = 20;
export interface RequestCard {
  row: RequestRow;
  anchor: string;            // uuid of his first message on it in this chat
  runs: { who: string; step: string; since: number }[]; // open runs, oldest first, max 3
  running: number;           // all open runs
  proof?: Proof;             // newest of the request or its steps
}
// Board gains: cards?: RequestCard[]
```
Absent `cards` (older host, failed part) means today's `FateLine`. No migration.

## 4. States
Header: name, state, age. Body: one sentence from `sentenceText(row, sentenceOf(row, now))`.

| State | Body |
|---|---|
| Just filed, not linked | No card: today's line, "Not picked up yet" after 10 min |
| Planned | "Waiting its turn" |
| Working, waiting on a helper | "Builder is on: step · 12 min", "+2 more" |
| Working, chat's own turn | "Being worked on", no invented time |
| Waiting on him | The question and "Go to it"; for a parked step, "Answer under Needs you" |
| Stuck, paused, put off | The existing sentences |
| In review | "Finished, for you to check", and that the buttons are in "Your requests" |
| Done | Result (max 3 lines), checked or not, time taken, cost, small picture |
| Reopened | Current state plus "Opened again 14:02", from `row.decision` |
| Dropped | Who dropped it |
| Restored or read failed | "Not checked yet · last read 14:02", never "Working" |

- **Several requests in one message:** `msg_uuid` is unique (`tasks.db.ts:98`), so a message links to one request. The others show in the strip only.
- **Merged:** the card follows the message's current `task_id`.
- **Old messages:** they get a card if the request is among the newest 20 and the message was filed live. Backfilled ones claim nothing.

## 5. Height
- Header one line, sentence at most two lines with that space reserved, picture box fixed by setting `--picture-h: 6rem` (`chat.preview.tsx:73`).
- Cards are held per chat with `useHeld("card:request.cards/<id>")`, so a reload draws them at once.
- `contain-intrinsic-size:auto` and `useStickToEnd` cover the one real growth, from working to done.
- Compare each card with `keepRef` (`api.client.ts:139`), else every board read redraws all his messages.

## 6. Plain text and screen readers
- `cardLines()` returns the card's text and the component draws only that. Joined, it is the fallback and is ready for Telegram, which does not change now.
- `<section aria-label="Your request: name">` with state in words and no live region, so changes do not interrupt.

## 7. Tasks
Commit the type file first. **A, B and C run together and are the first installable slice.** D follows.

**A. Host**
- Own: `src/board/request.card.types.ts` (new), `src/board/request.card.ts` (new), `src/board/requests.host.ts`, `src/board/board.types.ts`, `src/board/board.host.ts`, `src/proofs/proofs.store.ts`, `test/request.card.test.ts` (new), `test/proofs.test.ts`
1. Export `rowsOf`; add `newestProof(db, taskIds): Proof | null`.
2. `buildCards(db, managerId, chat, now)`: the 20 requests he wrote about last, skipping `backfill`.
3. Add `part("cards", …)` in `requestsOf` (`board.host.ts:230`).
- Tests: each state, two messages on one request, merged, reopened, a failing read leaves the board intact, state equals `tasks.requests`.
- `bun test test/request.card.test.ts test/proofs.test.ts test/requests.host.test.ts`

**B. Card**
- Own: `src/web/lib/request.card.ts` (new), `src/web/components/request.card.tsx` (new), `test/web.request.card.test.tsx` (new)
1. `cardLines(card, { now, unreadSince?, cost? })`, in both languages.
2. `RequestCardView({ card, unreadSince?, cost?, hidePaths, onGo?, details? })` and `AddedTo({ name, onShow })`. Root has `data-request-card`; tone difference only, no coloured edge; 44 px touch targets.
- Tests: every row of the state table, no deciding button, privacy masking, restored never says "Working".
- `bun test test/web.request.card.test.tsx`

**C. Chat**
- Own: `src/web/lib/request.cards.use.ts` (new), `src/web/components/workspace.chat.tsx`, `src/web/components/workspace.active.body.tsx`, `src/web/lib/view.tab.allow.ts`, `src/web/lib/needs.jump.ts`, `test/web.workspace.chat.test.tsx`, `test/web.workspace.light.test.tsx`, `test/view.tab.test.ts`, `test/needs.jump.test.ts` (new)
1. The hook holds cards, keeps references, and sets `unreadSince` when restored or `board.error` is set.
2. In `fate(id)` (`workspace.chat.tsx:291`) choose card, "Added to" or `FateLine`. Add the card to `hisOf` (:295). Cost comes from the request's fate.
3. Hide the closing card as in the table (:417).
4. Tab rule: drop `runs`, turn "working" into "next".
5. `needs.jump.ts:27` must ignore text inside `[data-request-card]`, or "Go to it" finds the card itself.
- `bun test test/web.workspace.chat.test.tsx test/web.workspace.light.test.tsx test/view.tab.test.ts test/needs.jump.test.ts test/web.workspace.fate.test.tsx`

**D. Strip and docs (after C)**
- Own: `src/web/components/workspace.journey.tsx`, `src/web/lib/workspace.journey.ts`, `src/web/components/workspace.active.tsx`, `src/web/components/workspace.active.body.tsx` (from C), `test/web.journey.card.test.tsx`, `docs/managers.md`, `docs/dashboard.md`
1. The chevron jumps to the card if there is one, else opens details as today. `JourneyDetails` goes into the card's `details`, without its answer button.
2. "Waiting on you" becomes "Waiting for you" (:13), as in "Your requests".
- `bun test test/web.journey.card.test.tsx test/web.journey.card.fold.test.tsx`

## Risks and rollback
- **Board read cost:** up to 20 more request reads each time. A measures before and after; if slow, lower `CARDS_MAX`.
- **Card leaves the newest 20:** it falls back to the fate line, or to nothing beyond 50 messages.
- **"Go to it" with no match:** lands on the last message, as today.
- **Rollback:** remove `part("cards")`; the page returns to `FateLine`. No stored data changes.

**Questions for the owner:** none.