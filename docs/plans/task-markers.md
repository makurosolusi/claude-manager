# Task markers: always see which task a note is about, and how far it is (T-1202)

Owner, 24 Dec 2026: "sometimes I don't understand what you are talking about until I read everything"; several tasks at once mix, and
nothing shows which task, which step, what percent. He said yes to all four parts: (1) a label per task on every note, (2) notes grouped
with a clear divider, (3) a summary at the top with a progress bar, a click shows only that task's notes, (4) the final report split per
task. Labels are automatic; nothing for him to set. A percent is never guessed.

## Decisions
1. **The host takes the marker off at the source** and sends clean text plus `marks`, so voice, Telegram, search, copy and older devices
   never see it. (Stripping on every surface: one gets missed.)
2. **Topic of a note:** its marker > the one request named by the calls right after it > the previous note of the turn > no label.
   Calls that name two requests are no evidence. Unknown id = no label.
3. **Name:** optional `label` on `request_file` (2 to 3 words in the owner's language), nullable column `tasks.label`; fallback is the
   title cut at a word. No extra model call.
4. **Colour:** the request's order among this manager's requests, mod 4, from the existing `--bot-violet/teal/pink/cyan`. A dot or bar
   only; the name stays normal text, so colour is never the only cue and never looks like ok/warning/error.
5. **The journey card grows into the summary**; no second card.
6. While a text streams it has no label yet; the label appears when the message lands.
7. **A marker behind a sentence's end** ("… is saved. [T-9] The judge …") starts a paragraph and a part of its own (T-2764): before, the
   second part stood under the first one's name. It stays text when a lowercase letter follows ("see it. [T-4] and [T-5] wait"), in code,
   and in a list item, quote, table row or heading, which are never cut in two.

## Contracts
- New `src/managers/topic.mark.ts`: `MARK = /^(#{1,4}[ \t]+)?\[T-(\d{1,7})\](?![(\[:])[ \t]*/gm`; `TopicMark = { at: number; id: number }`
  (`at` = offset in the clean text); `takeMarks(text): { text; marks }` keeps the `##`, drops a heading that held only a marker;
  `heldBack(line): boolean` = the line could still become a marker.
- `marks?: TopicMark[]` on the `message` event, `UiMessage`, `ChatMessage`.
- `task?: number` on `TranscriptAgentCall` / `TranscriptStep`, from `explicitRef`, `parentOf` or `into` (a reload drops the brief today).
- `Topic = { id; name; hue: 0|1|2|3; steps: number[]; runs: string[] }`; `Board.topics?`: newest 50 requests, closed ones included;
  `runs` = open run keys. A step's id resolves to its request.

## Progress
`done/total` from `buildJourney`; a step still being checked is not done. Percent = `round(done / total * 100)`, always beside
"step min(done + 1, total) of total · current step, else state". A request that is its own only step shows no bar or percent, only its
state and what happens now.

## Jobs
**A. Marker** (alongside B): `src/managers/topic.mark.ts` (new), `src/host/chat.events.ts` (`takeMarks`, held text in `MapState`),
`src/host/chat.events.map.ts` (hold a possible half marker; release at the next character or block stop; reset at `message_start`),
`src/managers/transcript.read.ts` (`marks`, `task`), `src/telegram/telegram.pending.transcript.ts` and `src/commands/hook.verify.ts`
(strip for `asksIn` and `nudgeVoice`; its gate stays raw).

**B. Name, topics, instruction:** `src/tasks/tasks.db.ts` (column added on open, like `addOriginColumn`), `tasks.store.ts` (`setLabel`),
`tasks.inbox.ts` (trimmed, 24 characters; a merge fills it only when empty), `tasks.verbs.types.ts`, `tasks.mcp.ts` (`label`; the result
adds "Start a note about it with `[T-n]`."), `src/board/topics.host.ts` (new), `board.types.ts`, `board.host.ts`, `journey.types.ts`
(live requests 3 → 6), `src/roles/prompts/manager.prompt.ts`, one line: "Several requests at once: start a note with `[T-n]` (its request)
when the topic changes; the app hides it. Final report: one `## [T-n] <short name>` per request: done, not yet, next."

**C. Summary and dock** (after B and the activity marks): `src/web/components/topic.tag.tsx` (new: dot, name, "About: …"/"Tentang: …" for
screen readers; names through `taskText`), `src/web/lib/topic.focus.ts` (new: the chosen request per chat), `workspace.journey.tsx`,
`src/web/lib/workspace.journey.ts`, `workspace.active.tsx`: one row per live request, two lines at 390 px, 3 rows then "N more"; row click =
only that task's notes, chevron = today's details; folded stays one line. `workspace.dock.work.tsx`, `workspace.dock.now.tsx`,
`workspace.activity.tsx`: the tag on steps and helpers.

**D. Chat** (after A and C): `src/web/lib/answer.topic.ts` (new: `topicsOf(items, topics)`, `sectionsOf(text, marks)`), `managers.model.ts`
(shift `marks` when lines merge; `takeMarks` itself when an older host sent none), `workspace.model.ts`, `answer.shape.ts` (start offset
of text parts), `answer.parts.tsx`, `workspace.answer.tsx` (divider with the name on a topic change, then only the coloured left bar;
report split per section), `workspace.active.body.tsx`, `workspace.chat.tsx` (each row's topic goes into its `from`, so only changed rows
redraw). The filter hides rows, but questions, approvals and errors stay; "Show all" or Esc returns; sending a message clears it.

## Risks
- A silent change of topic inherits the previous label. Accepted: the marker line in the prompt and the hint after `request_file` keep it rare.
- Running managers keep the old prompt until they restart; the `request_file` result teaches them meanwhile.
- A code block line that starts with `[T-n]` loses it. Accepted.
- Rollback: remove the prompt line and the hint, keep the strip; the column can stay.
