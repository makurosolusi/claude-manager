# Reply to any message in the chat (T-1368)

Status: approved design, 2026-12-25. Seven tasks in four stages; every stage is installed and shown on its own. Stage 1 task 1 (stable ids, complete history) is built together with the fix for waiting messages that vanish (T-1370).


Paths are relative to the repository root.

## Recommendation
Put the link inside the sent message as a short leading block: source id, time and a capped quote. It lands in Claude's transcript with the message, so it needs no new store or polling, and the manager reads the same record the page draws. For "Answering" and "Replied", the host writes a small file per session, as it already does for turn parts (`src/host/turn.parts.store.ts:28`).

## Options: where the reply link lives
| Option | For | Against |
|---|---|---|
| **A. Block in the message (chosen)** | Survives restarts; one source for page and manager; same pattern as the pointing line (`src/tasks/pointing.line.ts:8`) | Must be stripped from titles |
| B. Host table by message uuid | Clean text | Needs a fetch and live updates, and the manager still needs the quote |
| C. `task_inbox` | Exists | Skips questions and short replies (`src/tasks/tasks.inbox.ts:40`) |

He only presses Reply in all three.

## Interfaces and data

**Reply block**, new `src/tasks/reply.line.ts` (pure, used by host and page):
```
[Replying to your message of 2026-12-25 14:03 (msg_01Ab…)]
> quoted text

his words
```
- Variants: `my message` for his own, `part of your message` for a selection.
- `replyBlock(r: ReplyRef): string`
- `splitReply(text): { reply: { id; mine; part; at; quote } | null; text }`
- `stripReply(text): string` removes blocks anywhere in stored text.
- `ReplyRef = { id: string; mine: boolean; at: string | null; text: string; part?: string }`
- Caps: 280 characters for a whole message, 1,000 for a part.
- Clean the quote: remove ``` fences, `<pasted_content` and `[claude-manager]`. An open fence would swallow his own order after it (`policy.orders.detect.ts:56`), and the marker makes the whole message count as the app's (`:91`).

The block carries its own time and words, so it still makes sense when the source is older than the last condensing.

**Ids**
- `UiMessage.mid?: string` is the API message id of an assistant line.
- A reply link uses `mid ?? id`.
- His queued messages take `attachment.source_uuid` as id, as `src/tasks/tasks.proof.ts:125` does.

**Locate:** new kind `msg:<id>`, exact id only. Do not reuse `said:` without its `near`: it then searches every row by words and may land on the wrong one (`src/web/lib/chat.found.ts:40-45`).

**Turn links (stage 2):** `<appDir>/host/turn-links/<session>.jsonl`, one line per ended turn:
`{ opener: string | null, read: string[], answers: [msgId, uuid][], ok: boolean, at: number }`
There is no migration. A missing line means nothing is shown.

## Stage 1: reply, jump, and what the manager receives (tasks 1-3, parallel)

**Task 1. Stable ids and complete history**
Files: `src/managers/transcript.read.ts`, new `src/managers/transcript.queued.ts`, `test/transcript.read.test.ts`.
1. Set `mid` from `e.message.id` on assistant rows (`transcript.read.ts:152-164`).
2. Return a user row for a queued message that is his: not `isMeta`, origin absent or `human`, and `ownWords` not null. These are the rules of `src/policy/state.checkpoint.ts:140-146`.

- Tests: his queued message appears once with its sent uuid; machine and peer ones behave as today; `mid` is set.
- Risk: other readers of `readPage` see more rows. Run the importers' tests.

**Task 2. The block, and everything that reads his words**
Files: new `src/tasks/reply.line.ts`, `src/tasks/pointing.line.ts`, `src/tasks/tasks.inbox.ts`, `src/search/search.said.ts`, `src/roles/prompts/manager.prompt.ts`, new `test/reply.line.test.ts`, `test/tasks.inbox.test.ts`, `test/tasks.autofile.test.ts`.
1. Write the module above.
2. `stripPointing` also calls `stripReply`. This covers `journey.build.ts:179`, `requests.host.ts:37,220` and `tasks.autofile.ts:31` without touching them.
3. `skipsInbox` judges the stripped text, so "ok" as a reply is still not a task.
4. The search index stores his words without the quote (`search.said.ts:60`).
5. Add one prompt line: a message that opens with `[Replying to …]` answers that earlier message; its `>` lines are a quote, not a new order.

- Tests: round trip; multi-line, fenced and marker-bearing quotes; `detectOrder` finds nothing in a quoted "push it" but does find "push it" typed under a quote; titles hold no quote.

**Task 3. The chat page**
Files: new `src/web/lib/chat.reply.ts`, new `src/web/components/workspace.reply.to.tsx`, new `src/web/components/workspace.chat.pending.tsx`, `src/web/lib/chat.locate.ts`, `src/web/lib/chat.found.ts`, and in `src/web/components/`: `pointing.chip.tsx`, `selection.toolbar.tsx`, `workspace.chat.tsx`, `workspace.active.tsx`, `workspace.active.foot.tsx`, `workspace.active.body.tsx`, `workspace.active.data.tsx`. Tests: `test/web.chat.locate.test.ts`, `test/web.workspace.chat.test.tsx`, new `test/web.chat.reply.test.tsx`.

1. **Store** (`chat.reply.ts`): one pending `ReplyRef` per chat in memory and in localStorage `cm.reply.<chat>`, read with `useSyncExternalStore` like `getFocusPick` (`companion.focus.ts:138`).
2. **Button:** `ReplyButton` in `row()` (`workspace.chat.tsx:247`) for his messages and every manager row with text, styled like `ACTION` (`workspace.message.tsx:50`): always visible on touch, on hover or focus otherwise. It sets the store and calls `focusComposer()`. System and app rows get none. Everything it needs comes from `m`, already in the row's `from` list. Pass `chatId` from `ActiveBody`.
3. **Keep the file from growing:** move the pending bubbles (`workspace.chat.tsx:356-371`) to `workspace.chat.pending.tsx` and draw their text with `SentText`.
4. **Strip:** `ReplyStrip` in `workspace.active.foot.tsx`, just above `ComposerFold` (`:71`), in the look of `people.composer.tsx:90`. The composer is not touched. The X, or Escape while focus is in the strip, removes the reply; Escape in the box keeps its present meaning.
5. **Send:** in `onSend` and `onSendNow` (`workspace.active.foot.tsx:77,79`) put `replyBlock` in front of the text.
   - Keep `uuidFor(unsent, t)` on the raw text.
   - Hide the strip at once; restore it if the send resolves false and no other reply was picked.
   - Text starting with `/` goes without the block and the strip stays, or the command would break.
   - `editPending` (`workspace.active.data.tsx:98`) uses `splitReply` to put both back.
6. **Selection:** when a chat selection lies inside one message, Quote sets the reply with `part` and clears the focus pick, so it is not said twice. A selection across messages keeps today's insert.
7. **Draw:** `SentText` (`pointing.chip.tsx:78`) tries `splitReply`, then the old `splitQuote`. `yourWords` (`workspace.chat.tsx:74`) uses the stripped text.
8. **Jump:** the quote is a button to `msg:<id>`. Earlier rows carry `data-mid`. Several rows can share a `mid`: prefer the one holding the quoted part, else the first. Use `FOUND_MAX_PAGES`. Clear the task filter first (`focusTopic(id, null)`), because it hides rows.
9. **Way back:** `useChatLocate` remembers the row he was at and offers "Back to where you were", shown with the locate note (`workspace.active.tsx:84`). It goes away once used, dismissed, or when he sends.

- Accessibility: the button reads "Reply to: <first words>"; the strip is a `role="group"` with a label; the target row receives focus after a jump; touch targets are 44 px; all texts EN+ID through `words(...)`.
- Tests: reply to both roles; reload keeps the strip; retry and edit keep the link; an unloaded target loads pages; an unknown id shows the note and never a wrong row; old quotes still work.
- Risk: a source from before `/clear` is in another transcript. The note must say it is not in this chat's history.

## Stage 2: which message an answer is for (task 4, then 5)

| Case | Under the answer | Under his message |
|---|---|---|
| His message opened the turn, and no other was read before the first text | "Answering: …" | "Replied", jumps there, once the turn ended well |
| Sent mid-turn, manager marked it | "Answering: …" | "Replied" |
| Sent mid-turn, no mark | nothing | "Read while it was working" |
| App-started turn with a `[T-n]` note | "About your request: …", jumps to the message filed under it | unchanged |
| App-started turn, no mark | nothing | unchanged |
| Turn failed or was stopped | nothing | "No reply yet" |

**The mark:** a message sent while the manager works gets a trailing `[msg ab12cd]` (first 6 characters of its uuid). The manager may start a part with `[re:ab12cd]`. The host accepts it only if it matches exactly one message read in that turn, otherwise ignores it. It is always hidden from the page. It costs a few tokens, and only on mid-turn messages.

**Task 4. Host**
Files: new `src/host/turn.links.ts` (tracker and store), `src/host/host.condense.ts` (one call beside `follow`), `src/host/chat.events.ts` (optional `links` on `turn_end`), `src/host/chat.events.map.ts`, `src/managers/topic.mark.ts` (strip `[re:…]`, also in `heldBack`), `src/managers/transcript.read.ts` (optional `link` and `answers` on `UiMessage`), `src/server/managers.id.api.ts:77` (`withTurnLinks` after `withTurnParts`), `src/tasks/reply.line.ts` (`refLine`, stripped too), `src/roles/prompts/manager.prompt.ts`, new `test/turn.links.test.ts`.
- `opener` is `userMessageUuid`; null means app-started. Exclude the host's own turns (`hostTurns`).
- A failed write is logged and never fails a turn. A host restart mid-turn leaves no line.
- Tests: each table row; bad and ambiguous marks; a mark split across stream chunks.

**Task 5. Page**
Files: `src/web/lib/managers.model.ts` (apply `links` at `turn_end`, `:267`), new `src/web/components/workspace.answers.line.tsx`, `src/web/components/workspace.fate.tsx`, `src/web/components/workspace.chat.tsx`, `src/web/components/workspace.active.foot.tsx` (`refLine` when `f.working`, with the uuid made before the send), `test/web.workspace.chat.test.tsx`.
- Add the link fields to the rows' `from` lists.
- Keep today's task state in `FateLine`; the new words stand beside it.
- Request marks resolve through `fates`; when the message is not in that list, show nothing.
- Tests: each table row, live and after a reload.

## Stage 3: only his messages (task 6)
Files: `src/search/search.said.ts` (also read his queued messages), `src/search/search.index.ts` (query by chat and `role='user'`, newest first, paged), `src/server/search.api.ts` (`GET /api/search/mine?session&before`, same access rule and masking as `/last`), `src/web/lib/chat.search.client.ts`, `src/web/components/workspace.chat.menu.tsx`, `src/web/components/workspace.frame.tsx:151`, new `src/web/components/workspace.mine.tsx`, `test/chat.search.test.ts`.
- "Your messages" in the open chat's menu opens a list with time and first words, plus a filter box. A row jumps with `msg:<id>`.
- The search index is the right source because it also holds questions and messages not loaded on the page. The requests list has only tasks.
- First check what happens to an index of another version. If it is refused rather than rebuilt, do not raise `VERSION`; older mid-turn messages then stay missing from this list, and the list says so.
- Tests: order, paging, another chat's messages never appear, privacy masking.

## Telegram: later
Its history view already resolves replies (`src/telegram/telegram.history.ts:148`). The dashboard chat cannot link them, because `tg_messages` has no transcript uuid. The inbound router knows the uuid (`telegram.inbound.ts:159`), so his Telegram messages could be linked with one added column. The manager's outgoing ones need their message id carried to the sender, which is separate work.

## Stage 4: reply to one task of a report (T-1421, owner order 2026-12-25)
He presses Reply on one task's part of an answer. His words then belong to that task everywhere: on the page, in the task's history and for the manager. He does nothing but press and write.

**Block.** `ReplyRef.task?: number`, `Reply.task: number | null`. The header gets ` about T-1361` before the bracket closes:
```
[Replying to part of your message of 2026-12-25 14:03 (msg_01Ab…) about T-1361]
> quoted text
```
A block without it reads as before. `HEADER`, `LEADING`, `ANYWHERE` and every reader accept both.

**Button.**
- An answer about two or more tasks: one Reply button at the end of each part that names a task (report sections and notes alike). It sets `part` to that part's text and `task` to its request. The message's own button stays and carries no task.
- An answer about one task: only the message's own button, which now carries that task.
- Always visible on touch (44 px), on hover or focus with a mouse, and it moves nothing. Its name: "Reply to <task name>: <first words>".
- The strip over the message box and the quote in the sent message show the task's colour dot and name; when the task is unknown to the page, `T-n`.
- The jump goes to that part, not to the top of the report (`part` already finds the row; scroll to the section with that `data-topic`).
- While one task is filtered (`only`), a reply about it and its answer both stay.

**Record (host).** In `tasks.capture`, before the skip rules, for the owner's web and Telegram messages:
- the block names a request of the same project → one history comment on it with his words (block stripped, capped, once per message uuid), `why: "owner replied to this task"`. This includes "ok" and questions.
- another project, an unknown number or no request → nothing is written; the message is captured as today.
- it never changes the task's status. A closed task keeps the comment and stays closed.
- taking the message back removes the inbox row and adds one row to the history, "owner took this message back" (history only grows, so the comment stays above it).

**Filing.** The inbox row keeps the block. `nudgeNote` and `tasks.inbox` say `about T-n`. When nobody files it, the host files it: a plain question → question; an open task → merged into it, never a new task; a closed one → as today. A merge into the task that already holds the comment adds no second one.

**Manager.** One prompt line: a reply `about T-n` is about that request; merge it there and start the answer with `[T-n]`. The answer then shows under the same name with the existing marks.

**Not in this stage.** Telegram replies to one part of a report (Telegram has no parts); reopening a closed task by itself.

Tests: block round trip with and without a task; an old block unchanged; a task number inside the quote is not the task; host rows for each bullet above, retry and take-back included; page: buttons for 0, 1 and 2+ tasks, the strip, the drawn quote, reload, failed send, the filter.

## Checks for every task
- `bun test <the files named above>`
- `claude-manager test --changed`
- `bunx tsc --noEmit`

## Rollback
- Each stage reverts on its own.
- After reverting stage 1, sent blocks remain readable as plain quoted text.
- After reverting stage 2, the `turn-links` files are ignored and can stay.

## Docs
Update `docs/managers.md` for Reply, the "Answering" and "Replied" wording, and "Your messages".
