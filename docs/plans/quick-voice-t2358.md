# Quick voice (T-2358): an answer within two seconds while the manager works

Owner, 30 Dec 2026: spoken input is fast and accurate, but the manager's answer takes so long that he had written and
sent another prompt before it came; and once the text is there, the voice still starts late. He suggested a smarter method.

Sources: the architect's plan (30 Dec 2026), `docs/research/voice-fast-answers-2026-12.md`.
Part B is built as `docs/plans/voice-commands-build-t2373.md` says: one waiting session for answers and commands. The table
under "Build" below is kept for its cases only.

## What he gets
1. **He is heard at once.** He speaks while the manager is working. Within about a second he hears what is going on:
   "I hear you. Your manager is running a command, 3 minutes now. It reads your message after this step."
2. **A real answer when one is already known.** Small talk, status and things said earlier in this chat are answered from
   facts the app holds. Everything else is passed on, in his own words, unchanged.
3. **The voice starts with the first words** of an answer, not after the whole answer or the whole clip is ready.

## Two parts, built in this order
### A. The voice starts sooner (comes first: it helps every answer)
Measure from the first text of an answer to the first sound, then take the levers in this order:
- the voice stays in memory while voice replies or a conversation are on (today it is freed after 60 s of silence and the
  engine ends after 3 minutes, so almost every answer loads it again), and is loaded when he sends a message;
- the first piece is a few words, and it has the processor to itself;
- fewer steps and more threads for the first piece, when it still sounds the same;
- the sound is sent as it is made instead of as one finished file.
Goal: first sound within 0.5 s after the first sentence is written. More research only if these levers don't get there.

### B. The quick voice
Beside his message, which is sent exactly as today, a voice that can only speak:
- **Plain line first, from code, never from a model**: what the manager does and since when. It can't be wrong about facts.
- **A small model second**, only when its answer comes from facts it was given. It has no tools and no route to the
  manager's input. Its output must start with `SAY `; anything else means "passed on".
- **Never the model** for short yes/no/stop/go/release words, or while an approval or a question is open. Then:
  "Your manager has your words; nothing is confirmed yet."
- It says "your manager", never "I will". The chat shows a row "Quick voice, not your manager: …".
- The manager is told what was said (`appendAlert`), so it doesn't repeat it and corrects it when it was wrong.
- A new message or an interrupt cancels it; the manager's first text takes the floor.
- Only for spoken messages, with voice replies on or in a conversation, while the manager is busy.

Why so strict: in a December 2026 benchmark a freely talking front model spoke before the result in 65 % of the waits and
stated values no tool had given (see the research file, part A).

## First trial (before anything of B is built)
On this 8 GB Mac: 20 spoken questions to a pre-started small model with the isolation flags; first text, memory, cost.
Works when: median from sent to first sound is 2 s or less. Stop when it isn't: ship the plain line only.

**Result, 30 Dec 2026:** a waiting Haiku 5.5 without thinking had its first whole sentence 0.85 s after the question (12
questions, slowest 0.91 s; 180 MB). With 0.35 s for the voice that is about 1.2 s to the first sound: it works. Three
questions outside the facts got `PASS`, as they should. Once, asked why nobody had answered, it claimed that it had: so the facts must name every
unanswered message, and a question about the talk itself is answered from code. The same waiting session is to serve the
voice commands of T-2373 (`docs/plans/voice-commands-t2373.md`).

## Build
| Group | Files | Test |
|---|---|---|
| A quick voice | `src/voice/quick.{words,model,answer}.ts` (new), `src/claude/claude.oneshot.ts`, `work.row.tsx` | `test/quick.answer.test.ts`, `test/quick.model.test.ts` |
| B voice engine | `voice.reply.stream.ts` (null when `dead` before `floor.take`), `voice.replies.ts` `quick()`, `voice.replies.verbs.ts` (new), `voice.types.ts`, `voice.host.ts` | `test/voice.replies.test.ts`, `test/voice.supersede.test.ts` |
| C conversation | `conversation.loop.ts`: after a quick clip back to waiting, `replyDue` kept | `test/conversation.loop.test.ts` |
| E wiring (after A, B) | `host.dispatch.ts` (read `working` before `send`), `host.wiring.ts`, `chat.events.ts` kind `quick`, `host.condense.ts` `sayBeside`, `docs/configuration.md` | `test/quick.wiring.test.ts`, `test/voice.relay.test.ts` |

```ts
voiceOwner(id, text, dictated, busy: boolean): void
VoiceReplies.quick(id: string, ownerAt: number): ReplyStream | null // null: replies off
ReplyOptions.quick?: true; BrowserClip.quick?: true
createQuickVoice(d): { ask(id, text): void; onEvent(e: HostEvent): void; dispose(): void }
sayBeside(id: string, text: string): void
```

## Cases that must hold
1. Manager idle → silent, as today.
2. "Can you hear me?" while a command runs → heard within about a second, from code.
3. "Stop that and do X first" → delivered unchanged, then "passed on". It does not claim that the step stopped.
4. "Yes, release it" → never through the model; "nothing is confirmed yet".
5. Manager tidies its memory → "It is tidying its memory; your message is next."
6. Two pages open → one voice.

Rollback: without the wiring the quick voice is never called.
Order against the open branches: after one voice (T-2345), the Voice page (T-2258) and reading during work are merged, because
they change the same files. The voice buttons are their own piece (T-2361).
