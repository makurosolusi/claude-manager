# Choices with pictures in the chat (T-1757, step 3)

Two to four designs side by side; one click picks; the card folds to "You chose B". Plan of 2026-12-26.

**Choice: (b).** `owner_question` already stores the question, survives a reload, has a 5 s undo (`src/tasks/questions.host.ts:24`), waits through sleep (`src/telegram/telegram.notify.ts:211-234`), has Telegram buttons, and says an answer is never a push or deploy order (`questions.host.ts:127-131`). AskUserQuestion is denied when away (`src/host/manager.permission.ts:122-124`), has no undo, and folds to text (`src/web/components/approval.card.tsx:62-68`). Its official `preview` is markdown or HTML, not an image file. (c) is double work. User's part: one click.

## Data
- Tool and `questions.ask`: `pictures?: string[]`, one path per option in the same order, 2-4. Otherwise refuse and file nothing.
- `owner_questions.pictures TEXT` (nullable JSON), added on open like `src/tasks/tasks.db.ts:81-84`. Old rows = none.
- `OwnerQuestion.pictures: string[]`, `NeedItem.pictures?: string[]`.
- New `src/needs/pick.types.ts` (no imports): `PICK_MARK="cmPick"`, `parsePick`. The tool result is one line: `{"cmPick":id,"question","options":[{label,file}],"recommend"?,"note"}`. Keep it under 2048 characters, the live cut (`src/host/chat.events.map.ts:14`).
- `NeedsView.picks?: {id,state,answer,undoable}[]`, newest 200, so the chat card shows live state. Unknown id: pictures, no buttons.

## Task 1: host (first)
1. `src/proofs/proofs.host.ts:32-62`: export `picture()` and a small store helper.
2. `src/tasks/questions.host.ts:195-218`: `ask` becomes async (also the verb type, `:355`). Read each path with the same `readScreenshot` call as `proofs.host.ts:71` (allowed folders, no links, no secret paths), re-encode, and copy into `proofsDir()`. That folder is already served (`src/server/files.serve.roots.ts:41`), so there is no new route. Repeat the duplicate and open-limit checks after the last await; if nothing is filed, delete the copies.
3. `src/tasks/questions.store.ts:8-60`, `src/tasks/tasks.db.ts`, `src/needs/needs.types.ts`, `src/needs/needs.build.ts:101-106`, `src/needs/needs.host.ts`: column, fields, `picks`.
4. `src/tasks/tasks.mcp.ts:231-279`: the parameter and the JSON result. `src/roles/prompts/manager.prompt.ts:13`: "designs to choose: add `pictures`".
5. `src/managers/transcript.read.ts:197-218,264-269`: keep pick lines as it keeps proof lines, for reloads.
6. `docs/control.md`: the tool's new parameter.

Tests: `bun test test/questions.host.test.ts test/questions.mcp.test.ts test/tasks.db.test.ts test/needs.build.test.ts test/needs.host.test.ts test/proofs.test.ts`, plus a transcript case. Cover: count mismatch, secret path, link and non-image refused with nothing filed and no file left; two asks at once; old database opens; result under 2048 characters; reload keeps the line.

## Task 2: web (after task 1's types)
Files: new `src/web/components/pick.card.tsx`, `chat.tool.group.tsx`, `needs.row.tsx`, `src/web/lib/overview.suggest.ts`, new `test/web.pick.card.test.tsx`.
- **Lazy:** `chat.tool.group.tsx:36-39` checks only the tool name and mark, then passes the raw text to `lazyPage` (`src/web/lib/lazy.page.tsx:23`), with plain text as fallback. Parsing, words and layout live in the chunk. `needs.row.tsx` uses the same chunk, so Central gets it (`central.side.tsx:86`). In the open chat, the dock keeps its short row (`needs.row.tsx:197`).
- **Layout:** 2 = two columns; 3 = three if there is room; 4 = 2x2; one column at 390 px. Pictures fit whole, never cropped.
- **Pick:** picture plus "A · label" is one real button. A separate `PictureButton` magnifier opens `BlobLightbox` and never picks. Do not nest the buttons.
- **Look:** theme surface tones for hover, focus and chosen; no thick or coloured lines. "Recommended" is a word.
- **Something else:** a text field, sent as the answer.
- **Missing picture:** "Picture not available" plus the label; still pickable.
- **After:** folds to "You chose B" with a small picture; opens to show the others. "Change" uses the existing undo while `undoable`. Own words show his words; closed without an answer says so.
- **Access:** group named by the question, Tab and Enter, `role="status"` for the result, focus moves to the folded line. No buttons on a read-only page.
- English and Indonesian words for these strings only.

Tests: `bun test test/web.pick.card.test.tsx test/needs.list.test.tsx test/web.needs.test.ts test/web.chat.tool.test.tsx test/web.budget.test.ts`. Cover 2/3/4 options, enlarge does not pick, 404, undo, reload, unknown id, bad JSON as text. Then check by eye at 390 px, dark and light.

## Task 3: Telegram (after task 1's types)
`src/telegram/telegram.questions.ts:51-64`: keep text and buttons, add "Pictures are in the chat." Test: `bun test test/telegram.questions.test.ts`.

## Risks
- **Budget:** about 365 B gzip left. If the budget test fails, move more into the chunk; do not raise the limit.
- **Async `ask`:** races, covered by the second check.
- **Storage:** proof files are never pruned (`src/proofs/proofs.store.ts:6`), so copies stay. They are small webp files.
- **Version mix:** an older host sends no `picks`, so the card shows no buttons there; the needs row still answers.
- **Rollback:** revert; older versions should ignore the extra column.

## Left out on purpose
- Pictures on AskUserQuestion.
- Multi-select: `owner_question` has none; he can write "A and C".
- Telegram album: `src` has no `sendMediaGroup`, only single `sendPhoto` (`telegram.outbox.ts:200`), so it is not cheap.
- HTML from the model.
- Changing after delivery: he writes in the chat.

Questions for the owner: none.

Sources: [Agent SDK user input](https://code.claude.com/docs/en/agent-sdk/user-input)