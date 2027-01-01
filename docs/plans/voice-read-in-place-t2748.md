# A reply read aloud in place, and long pasted text as a card (T-2748)

The owner, 1 Jan 2027, in short: spoken replies are too short and confuse him; read everything. Take the floating subtitle away. Mark the
message that is being read (moving sound, a pulse), bring it to the middle of the screen by itself, and put pause, stop and start on it.
In the chat box, a very long text should become a card, like a file or a picture, that he can open again and edit.

## What was measured

- The engine reads 97.9 % of what a manager writes (120 last messages: 30,408 characters written, 29,773 read). It shortens nothing.
- The replies themselves are short: median 21 words. Managers are told so: `SPOKEN_LINE` says "answer short and easy to listen to".
- So the cause is our own instruction, not the voice.

## Part 1: what a manager writes when it is heard

Being heard changes how a manager says it, not how much. The words (the manager owns these texts; a coder copies them as they are):

- `VOICE_FIRST_LINE`: "Voice replies are on: start with one short sentence to the owner (what you'll do, in his language) BEFORE any tool call, then work, then answer in full."
- `SPOKEN_LINE`: "This owner message was spoken and transcribed (speech-to-text): expect mis-heard words; ask back if a key word is unclear. Answer easy to listen to, and as complete as in writing."
- `TALK_LINE`: unchanged, but for one sentence after its first one: "All of it is read aloud, so being heard is no reason to say less: what you found or did, why, what it means for him and what comes next, until he can go on without asking you again."

## Part 2: the message is the place where it is read

One thing to look at: the message. No second copy of its words anywhere.

- **Which message.** The host knows it, so it says it: each clip frame carries `msgId`. Guessing by words stays only for the place inside the message.
- **Mark.** The message being read gets a strip at its top: moving sound bars, then Pause (Go on while paused) and Stop as icons. The strip
  stays in view while a long message scrolls under it. The message's edge pulses softly; still while paused and under reduced motion.
  The sentence being read has a soft tint in the message itself, the word being heard a stronger one.
- **Middle.** Each new sentence glides to the middle of the chat. He scrolls by hand: the chat is his, and it follows again once the passage
  being read is in view again or he presses the small bar. The last message has no text below it, so room is made while it is read and taken
  back after; both glide.
- **Start.** Every finished answer has a speaker icon beside Copy that reads it from its start, also with spoken replies off.
- **Elsewhere.** The message is not on the screen (another page, another chat, scrolled away): the small bar with who speaks, Pause and Stop,
  as today. A press on its name goes to the message.
- **Gone.** The subtitle bar over the message box, the spoken sentence in the companion's bubble, and the Subtitles setting. His own words
  while he speaks stay where they are.

Host contract:

- `BrowserClip.msgId?: string`, set for streamed replies and for reading on request; the live `voice` frame passes it on.
- `POST /api/voice/read { managerId, parts: [{ id, text }] }` -> `{ spoken, why }`. Owner's page only. Stops what this manager's voice is
  reading, then reads the parts in order as one reply, each clip with its part's id. Works with spoken replies off, in quiet hours and
  without a recent message: he pressed it.

## Part 3: long pasted text is a card

- **When.** A paste over 1,000 characters or over 12 lines: about what no longer fits in the box without scrolling. Typed text never changes.
- **Card.** In the row of the attachments: its first words, and how long it is. A press opens it to read and edit; there also "Put in the
  message box". Remove as with every attachment. Several pastes, several cards.
- **What goes.** Inside the message, after his own words, so Claude has it at once and no file lands in his project:
  `<pasted_content>` … `</pasted_content>`, one block a card. One module writes and reads that form, so a draft, a failed send and a message
  taken back come back as cards too. Over the limit of one message, the largest card goes as a file of the project, by the way that exists.
- **Never an order.** It is the form Claude Code itself uses, and the order guard already leaves it out: "push" in a text he copied from
  somewhere is not his order. A text that holds the closing tag itself must not end its block early.
- **After sending.** His message shows his words and the same cards; a press opens the text, with Copy.

## Left out on purpose

- Editing a card after it was sent: the manager has read it already.
- Reading from a chosen sentence. It is the next step if he misses it.

## Done when

- Pictures in the dark theme, wide and phone: a long answer in the middle of being read, a short last answer, paused, his message with a card.
- With spoken replies on, a real answer is read whole, in the middle, and the small bar appears only when he leaves the message.
- A paste of 200 lines goes, the manager answers from its text, and a reload before sending keeps the card.
