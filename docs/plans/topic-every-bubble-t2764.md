# Every bubble says its topic, and a click opens it (T-2764)

Owner, 1 Jan 2027: reports with their request named are easy to follow; notes, work steps and the other bubbles are not. Every bubble
must say clearly what it is about, a click must lead to it, and it must never rest on a guess: "a guess can be wrong, and that is fatal".

## What was measured (one chat, 4 hours, 143 texts)
- 78 texts had a known topic, 12 showed its name, 6 carried a marker. The name shows only where the topic changes, and a topic is known
  only when the manager wrote a marker or its next call named a task.
- Filling the gaps from records alone gave every text a topic and about a quarter of them a wrong one. All the wrong ones were carried
  over from the text before while several requests ran at once.

So two things change: the page shows the topic on every bubble, and only a topic that is certain; and the manager names it every time,
with the app asking when it forgot.

## Decisions
1. **Every bubble carries its own topic line.** No divider between bubbles any more: a name that stands only at the change is lost after
   one scroll.
2. **Certain or not said.** A topic comes from a fact, in this order:
   1. the text's own marker `[T-n]` (a request or one of its steps);
   2. its own `[re:ab12cd]`: the message of his it names, and so the request that message was filed under;
   3. the one request its own next calls name (two requests named = no fact);
   4. the first text after a helper or a command ended: the request that helper or command was started for;
   5. the first text after a message of his: the request he replied about, else the request the message was filed under, but only when no other request is in play;
   6. the text before it in the same turn, only when no other request is in play.
   "In play" = named by a fact of kind 1 to 5 within the 40 texts before, this turn or not.
   Otherwise it is not known, and the note says "Topic not named". Never the nearest guess.
3. **Not a request.** A text that answers a message of his that is filed under no request (a question, "ok") has that message as its
   topic: "Answering: <its first words>"; a click goes to the message.
4. **Work steps, hand-offs and proofs.** The requests their own calls name; else the topic of the note before them in the same turn (the
   note announces them). Not known = nothing is shown: only a text says "not named".
5. **A report without markers:** the one request its turn was about by facts 1 to 5; more than one or none = not named, said in its head.
6. **The manager names it.** The rule becomes "start every note with `[T-n]`", not "when the topic changes". The host looks at each text
   as it lands: no marker, no `[re:…]`, no task named by its calls, and an open request of his = one line to the manager with its next
   call. At most one such line per 10 minutes and chat.
7. Old chats get the same rules; nothing is stored and nothing is rewritten.

## How it looks
- **Note:** one line on top: the topic (picture in the request's colour, name, clickable, one line, cut with …) on the left; the clock on
  the right. The turn's first note keeps its "Working note" word before the clock. The text below as today.
- **Plain text** (no ground): the same line above it.
- **Work steps:** "12 work steps · <topic>" in the same row, the topic its own click target; the rest of the row still opens the steps.
  Two requests: both names; more: the first two and "+n".
- **Hand-off and proof cards:** the topic line inside the card's head, where the card does not say it yet.
- **Not named:** the same line, grey, a question mark picture, "Topic not named"; no click. Its tooltip: "The manager did not say which
  request this is about."
- **Phone (390 px):** the topic keeps at least half of the line; the clock never wraps; 44 px tap area as `TAP`.
- Nothing is said twice: where the line on top names his message, the "Answering: …" line under the answer goes.

## Parts
- **A. Page** (one coder): `answer.topic.ts` (the facts), `topic.tag.tsx`, `answer.parts.tsx`, `workspace.answer.tsx`, `chat.tool.group.tsx`,
  `workspace.chat.tsx`, hand-off and proof cards, `workspace.answers.line.tsx`; docs/dashboard.md, a `changes/` fragment.
- **B. Manager and host** (one coder): `manager.prompt.ts`, the host's look at each text and the one line, its tests.

## Done when
- On the recorded chat above: no text has a wrong topic by hand check; the rest say "not named".
- In a new chat with the new rule and the reminder: at least 95 % of texts name their topic.
- Streaming stays as smooth: a row is drawn again only when its own topic changed.
- Seen in the dark and the light theme, on a phone, with long names, several requests, unnamed notes and a question that is no request.
