# Calm chat motion (T-1526)

The owner, 25 Dec: things in the chat appear, vanish and scroll at once, like a glitch. Stop the jumps first, then light motion, then hero motion that shows where a thing went.

**Recommendation.** Fix what mounts and unmounts first. Then add one WAAPI helper that glides rows by transform, with no library and no View Transitions.

## Causes (paths in `src/web/`)
1. **Now line:** its row, about 48 px with the gap, unmounts when text streams or the turn ends (`components/workspace.chat.tsx:224,373`; `lib/act.ts:104`).
2. **Tool steps:** the newest call gets its own row, then folds away at the next message (`workspace.chat.tsx:202`, `lib/chat.runs.ts:43`). A running call's row leaves when it ends (`components/chat.tool.group.tsx:37,55`).
3. **Helper card:** the live line and note line come and go (`components/workspace.delegation.tsx:113-114`).
4. **Streamed text:** remounts as another row when finished (`workspace.chat.tsx:370`), and gains a Reply line (:363). A later call restyles it as a note (`lib/answer.voice.ts:57`).
5. **Sent message:** pending sits below the now line, confirmed above it (`workspace.chat.tsx:376`).
6. **Turn end:** proof, recap, card and footer mount together (`components/workspace.answer.tsx:89-95`).
7. **Scroll:** the end is pinned in one step (`lib/stick.bottom.use.ts:53`). Only the content is observed, not the box (:103), so strips above the composer shift it late.
8. **Above the chat:** error, reconnecting and locate lines are uncompensated (`components/workspace.active.tsx:85-91`).

## Where I disagree
- **Leave:** don't animate height; it costs layout every frame. Remove the block and glide its neighbours closed.
- **Following:** don't animate scrollTop. Set it exactly, then glide rows. This also avoids a T-1251-style loop.
- **View Transitions:** Chrome freezes the page during capture, and a new transition cuts off the old one. Wrong for a live chat.

## Task 1: stop the jumps
**Owns:** `workspace.chat.tsx`, `workspace.chat.pending.tsx`, `workspace.answer.tsx`, `chat.tool.group.tsx`, `workspace.delegation.tsx`, `act.mark.tsx`, `workspace.active.tsx`, and their tests.
1. One last `<li>`, mounted while `running` or `workingNow(...)` has helpers. It holds the retry row, NowLine or a blank `min-h-6`. When idle, call `nowOf` with `calls: []`.
2. Render PendingBubbles before that slot.
3. While running, leave the last reply out of `lastOfReply`. Draw no row for a non-first assistant message with no text, calls, error or thought.
4. `ToolGroup` gets `live?: boolean`: when closed, it keeps the last call's row until the next call or turn end. Pass it through `Answer.live` and **add it to the row's `from` list**.
5. Helper card: one line showing `now ?? note`, blank while working.
6. Wrap lines 85-93 of `workspace.active.tsx` in one always-mounted `<div ref={scroll.aboveRef}>`; remove the inner ref.
7. Add `data-move`: message id on streamed and finished rows; `p.key` on pending rows, and on the confirmed row (via `pending.uuid`, also in `from`). Add `data-hero="sent"` to pending rows.

**Tests:** `bun test test/web.act.workspace.test.tsx test/web.workspace.chat.test.tsx test/web.chat.toolfold.test.tsx test/web.chat.runs.test.ts test/workspace.live.team.test.tsx test/web.journey.card.fold.test.tsx`. New case: call, result, text, call keeps one slot and one tool group.

## Task 2: scroll and shared motion (can run beside Task 1)
**Owns:** new `lib/move.ts`, `stick.bottom.use.ts`, `test/fixtures/mini.react.ts`, both stick probes, new `test/web.move.test.ts`, `docs/ux.md` (after T-1522).

```ts
createMover(): { read(rows): void; settle(rows, o: { quiet: boolean }): void; stop(): void }
flyFrom(el, from: DOMRect | null, o?: { scale?: boolean }): void
setOrigin(name, rect): void   // valid 1 s
takeOrigin(name): DOMRect | null
```
1. Pin in `useLayoutEffect`; observe the box too. Add `useLayoutEffect` to `mini.react.ts`.
2. Rows are the chat `<ol>`'s children, walked back from the end to the box top. Identity is the element, or `data-move` if it was replaced. Measure with `offsetTop`, which ignores transforms.
3. Glide only when following and moving over 28 px; continue from the current offset. Moves taller than the box are instant.
4. New rows after a known row fade and rise 8 px. First draw, history, landing and hidden tabs only record.
5. Use the `ui.tokens.css` durations; 0 ms means no animation.
6. **Set `overflow-y: clip` on the `<ol>` during a glide.** Otherwise transforms enlarge `scrollHeight`, and the pin overshoots.
7. Scrolled up: keep native anchoring. Correct by first visible row only where `overflow-anchor` is unsupported (Safari before 27) or scrollTop is 0.

**Tests:** `bun test test/web.move.test.ts test/web.stick.bottom.test.ts test/web.stick.bottom.unseen.test.ts test/web.stick.answer.test.ts`

## Task 3: heroes (after 1 and 2)
**Owns:** `workspace.active.foot.tsx`, `workspace.worker.panel.tsx`, `dock.expand.tsx`, `workspace.ideas.tsx`, new `test/web.move.hero.test.tsx`.
- **Sent:** `setOrigin("sent", rect)` before `follow()` in `onSend` and `onSendNow`. The bubble emerges at the composer's edge, because the pane clips it.
- **Helper:** panel header flies from the face in `delegationAnchor(toolUseId)`, if visible.
- **Dock:** overlay flies from `dockCardDomId(id)`, uniform scale.
- **Idea:** the strip's button flies from the composer's textarea when a new idea is added, not on load.
- **Strips above the composer:** use the mover on `data-composer-stack` children.

**Tests:** `bun test test/web.move.hero.test.tsx test/web.workspace.dock.test.tsx`

## Measuring "no jump"
Start Chrome with `scripts/qa.chrome.ts` and replay one turn: 6 calls, 3 helpers, text, end. Log each frame's visible row tops and scrollTop. Layout-shift entries are only a second signal. Proposed pass numbers:
- Scrolled up: first visible row drifts ≤ 1 px.
- At the end: no surviving row moves more than max(28 px, 35% of its move) per frame, or reverses within 500 ms. Moves taller than the box are exempt.
- No block leaves and returns within 1 s.
- Reduced motion: 0 animations.
- 500 messages, 4x CPU throttle: no motion frame over 50 ms.

## `docs/ux.md` §6, under Motion
- Live status keeps one fixed slot; only its content changes.
- No size or presence depends on scroll position.
- Whole blocks move through `lib/move.ts`; never streamed text or history.
- Hero only with a visible origin and destination; motion never blocks input.

## Risks
- Restyling text as a note (cause 4) stays; the glide only softens it.
- Not verified: glide feel, iOS momentum scrolling, and whether a finished tool row keeps its height.
- **Rollback:** Tasks 2 and 3 revert without touching Task 1.

