# Every bubble says its topic, and a click opens it (T-2764)

Owner, 1 Jan 2027: reports with their request named are easy to follow; notes, work steps and the other bubbles are not. Every bubble
must say clearly what it is about, a click must lead to it, and it must never rest on a guess: "a guess can be wrong, and that is fatal".

## What was measured (one chat, 4 hours, 143 texts)
- 78 texts had a known topic, 12 showed its name, 6 carried a marker. The name shows only where the topic changes, and a topic is known
  only when the manager wrote a marker or its next call named a task.
- Filling the gaps from records alone gave every text a topic and about a quarter of them a wrong one. All the wrong ones were carried
  over from the text before while several requests ran at once.
- **Why the markers were missing:** Claude Code rewrites words between two steps that are 200 characters or longer into a summary of its
  own, and the marker is gone. In the same chat 72 such texts were kept as written (the longest has 199 characters), 41 were rewritten,
  and not one of those kept its marker. Claude Code has no switch for it. What a step says in its `description` is kept word for word.

So three things change: the page shows the topic on every bubble, and only a topic that is certain; the manager names it every time, in a
way that survives; and the app asks when it forgot.

## Decisions
1. **Every bubble carries its own topic line.** No divider between bubbles any more: a name that stands only at the change is lost after
   one scroll.
2. **Certain or not said.** A topic comes from a fact, in this order:
   1. the text's own marker `[T-n]` (a request or one of its steps);
   2. its own `[re:ab12cd]`: the message of his it names, and so the request that message was filed under;
   3. the one request the steps of the same answer name. Two requests = no fact; a step of a later answer came after more thought and
      does not count (that alone gave two wrong names); and when what just ended was about another request, the text is about both, so
      neither is said;
   4. the first text after a helper or a command ended: the request that helper or command was started for. In a chat that runs, no line
      says that it ended, only the live message does; the page keeps it with the text that follows. Started without naming a request = not
      said: the note above the hand-off is no proof. One that ends in the middle of a turn names no text, it only puts its request in play;
   5. the first text after a message of his: the request he replied about, else the request the message was filed under, but only when no other request is in play;
   6. the text before it in the same turn, only when no other request is in play.
   "In play" = named by a fact of kind 1 to 5 within the 40 texts before, this turn or not. What was named before the first message the
   page has loaded is not known, so every request that was open at that time counts as named there (three wrong names came from this), and
   one whose opening time an older host does not say counts as open.
   Otherwise it is not known, and the note says "Topic not named". Never the nearest guess.
3. **Not a request.** A text that answers a message of his that is filed under no request (a question, "ok") has that message as its
   topic: "Answering: <its first words>"; a click goes to the message.
   A text no fact names gets the same when the host recorded which message of his it answers: "Topic not named" is only for a text of
   which nothing at all is known.
4. **Work steps, hand-offs and proofs.** The requests their own calls name: the number the `description` begins with, else the brief's
   `task:` line (also behind a step's list number: `Task: #7 (task: T-12)`), else what the host linked the helper to (running ones and the
   newest 60 that ended, as a card stays after its helper is done). The number itself is never shown. Without one the topic of the note in the same answer; else of the
   note before it, only when no other request is in play. Not known = nothing is shown: only a text says "not named".
5. **A report without markers:** the one request its turn was about by facts 1 to 5; more than one or none = the message of his it answers,
   else not named, said in its head.
6. **The manager names it.** The rule becomes "start every note with `[T-n]`", not "when the topic changes"; notes between steps stay under
   200 characters, and the `description` of each step begins with `T-n:` (shown to the owner without the number). The host looks at each
   text as it lands: no marker, no `[re:…]`, no task named by its calls (read as the page reads them), and an open request of his = one line
   to the manager with its next call. At most one such line per 10 minutes and chat.
7. Old chats get the same rules; nothing is stored and nothing is rewritten. Notes from before this mostly say "Topic not named": their
   markers were never kept.

## How it looks
- **Note:** one line on top: the topic (picture in the request's colour, name, clickable, one line, cut with …) on the left; the clock on
  the right. The turn's first note keeps its "Working note" word before the clock. The text below as today.
- **Plain text** (no ground): the same line above it.
- **Work steps:** "12 work steps · <topic>" in the same row, the topic its own click target; the rest of the row still opens the steps.
  Two requests: both names; more: the first two and "+n".
- **Hand-off and proof cards:** the topic line inside the card's head, where the card does not say it yet.
- **Team recap:** the request under each row; when it is the same for all rows, once, beside the recap's title.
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

## Measured again with these rules (the same chat, three hours later)
- 17 texts named, 0 wrong by hand check, 107 "not named" (all from before the manager wrote short notes). Two of the 17 speak of two
  requests and carry the one their own answer worked on. 8 ms for 1,000 messages.
- The notes written after the manager followed the new rule: every one kept its marker.
