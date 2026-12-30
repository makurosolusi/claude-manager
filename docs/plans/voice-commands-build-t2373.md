# Voice commands and quick answers: how it is built (T-2373, T-2358 part B)

What it does and why: `voice-commands-t2373.md` and `quick-voice-t2358.md`. This file is the build, from the architect's
plan of 30 Dec 2026. Where the three differ, this one holds.

## Shape
1. One waiting Claude session gives all three answers: `SAY <sentence>`, step lines, or `PASS`. There is no second voice model.
2. It lives in the **dashboard** process beside the desktop broker (`src/server/desktop.broker.ts`). Speech and the facts stay in
   the host. It is `ChatProcess.spawn` without `id` (`src/host/chat.process.ts:49`), so it dies with its parent, with the
   isolation flags of `src/claude/claude.oneshot.ts:102-111` without the budget cap, and the model of the `work` tier.
3. It starts with a conversation, stops when that ends, and starts again on exit or after 20 turns.
4. Page to dashboard: `QuickCall` and `QuickOut` in `src/voice/quick.types.ts`. `go` returns at the first step, not at the last:
   the page then asks `more`, which answers when something changed or after 20 s, until `more` is false.
   Facts: `QuickFacts` in `src/voice/quick.words.ts`, put together in the dashboard process from the host's `status`, the
   transcript and the task list; no new host verb.
5. Hint after 0.35 s of pause: the model starts, its output is held. Go after 0.8 s: the output is released. He speaks again
   before that: interrupt and drop.
6. `say` or a first step ends his spoken turn at once. `pass` keeps today's pause, so a long order is not split.
7. The manager always learns his words. A question that was answered, and an order that was not finished, go through today's send,
   without interrupting, with a note of what was already said or done. An order that was carried out whole starts no turn (it
   would only make the manager say what he just saw): the manager reads it in an alert at its next step (`appendAlert`).
   One rule for the page: a note in the answer means send his words with it, no note means send nothing; `pass` without a note is
   today's send.
8. `say` counts only while the manager is busy. When it is idle it answers itself, with all it knows. After steps a `say` is spoken
   in any case: it is the answer to what the screen showed.
9. Dead, slower than 2.5 s, or no quota left: `pass`, which is today's path.

## Rules that correct the first plans
- **No switch for voice commands.** Mouse & keyboard on or off decides; nothing else to find or set.
- **Time.** 0.35 s of pause + 1.1 s of model = 1.45 s to a first step; a spoken answer needs a clip on top: about 1.8 s.
- **Whole sentence.** `looksComplete` knows only "?", "!" and closing words, so a command never passes it. A new `soundsOpen(text)`
  asks the other way round: the last word is one a sentence cannot end on ("buka Safari lalu"), then it waits.
- **Stop words.** "Berhenti" ends the conversation today and "batal" is unknown (`conversation.vad.ts:214`). While something
  moves, "stop", "berhenti" and "batal" stop the movement and the conversation goes on; otherwise as today.
- **Stopping is not the broker's `stop()`**: that one holds until he clicks Allow again. Here: abort this session's list and
  `do: "release"`.
- **Checks.** Step lines are checked by `desktop.api.ts:103`, not by the broker: a call inside the process must run them too.
- **Hidden tab.** The page's beat slows to 1 s there, so stop words come from the arrival of words, not from the beat.
- **One list, not one call per line.** Every list ends with a fresh look of up to 1 s: the first line runs at once, later lines together.
- **The dashboard in front.** Acts there always ask, so steps begin with `app`.
- **Which Mac.** A tunnel arrives as "here", so the Mac is always named, on the page and in the answer.
- **An order beside a question:** the order wins, a lost order costs more. If any part needs the manager, `PASS` wins.
- **Another agent moves the Mac:** say who, and `pass`.
- The screen is read when he starts to speak only when the Mac is ready and nobody uses it.

## The words it writes (settled 30 Dec, before P1)
One of three, and nothing else counts:
- `PASS`: the manager does it. Prose, an unknown first word, or two kinds in one answer mean the same.
- `SAY <one or two short sentences>`: spoken when the answer is complete, so that a `PASS` after it still wins.
- Step lines in the grammar of `desktop do`, each let out when its line is complete. A last line `LOOK` means: run these, show me
  the screen again, and I go on. The next answer may again be steps, `SAY` or `PASS`, at most 6 rounds for one order. That is how a
  task over several windows works without thinking long before the first move.

After steps went out, a `PASS` or prose ends the list there; the manager gets the rest with a note of what was done.
Steps it may write by voice: app, click, double, right, hover, fill, type, key, check, uncheck, scroll, wait, set, menu, window.

## Measured before building (30 Dec 2026, this Mac while other work ran)
1. **Live words in time.** 20 Indonesian sentences, two voices of this computer's own speech, sent at the speed of speech with
   a quiet room's noise. The words were final 0.14 s after the last sound in the middle; within 0.35 s for 35 of 40, within
   0.8 s for all 40. Early words can be wrong ("mode gelas" for "mode gelap", "jendela itu" for "jendela ini"). So: the hint goes
   at 0.35 s, and when the words change before go, the prepared answer is thrown away and asked again with the new words.
   "Stop", "berhenti" and "batal" were there after 0.12 to 0.33 s, once after 0.61 s ("Batal, ya." first): a stop word counts
   as soon as it is the first word of a short utterance.
2. **The model.** 12 commands, no thinking: Sonnet 5.5 first whole step 1.01 s in the middle, 1.17 s at p90; Sonnet 5.6 1.10 s.
   Both do. Sonnet 5.5 pressed the space bar in Music without looking and answered one question in plain words: the prompt says
   that a plain sentence without `SAY` is a `PASS`.

Not measured: a real microphone, a hidden tab, a room with other voices.

## Pieces
| # | Files | Test |
|---|---|---|
| P1 reader and prompt | new `src/voice/quick.words.ts`: `quickPrompt(facts, screen, text)`, `readQuick(chunk)`, `isStopWord(text)` | `test/quick.words.test.ts`: half a line releases nothing; mixed kinds or prose is `pass`; "batal" stops |
| P2 process | new `src/server/quick.session.ts`: `{ask(prompt, onText), interrupt(), stop()}`; `claude.oneshot.ts` exports its sealed flags; `work.row.tsx` wording | `test/quick.session.test.ts`: exit, deadline and quota give `pass`, the next ask starts it again |
| P3 steps | new `src/server/quick.steps.ts`: `look()` and `order()`; parse, check, run under its own agent name, always release, `cancel()` | `test/quick.steps.test.ts`: an asking step waits for a click; cancel leaves `ready`; off, locked or busy comes back as a code |
| P4 spoken sentence | host verb `voice.quick` in `voice.replies.ts`, `voice.explicit.ts`, `voice.reply.stream.ts` | `test/quick.reply.test.ts`: the clip outlives his own send; what the manager writes afterwards waits behind it |
| P4b facts | new `src/server/quick.facts.ts`, in the dashboard process | `test/quick.facts.test.ts`: two open messages are both named |
| P5 page logic | new `src/web/lib/conversation.quick.ts`; `soundsOpen` in `conversation.endpoint.ts` | `test/conversation.quick.test.ts`: speaking on drops; "buka Safari lalu" waits; "… lalu cari resep soto" goes |
| P6 route | new `src/server/quick.turns.ts` (the turns) and `src/server/quick.api.ts` (owner only) | `test/quick.turns.test.ts`, `test/quick.api.test.ts`: an agent is refused; two pages give one answer; `drop` before `go` moves nothing |
| P7 page | `conversation.loop.ts`, `conversation.app.ts`, one row: what was heard, the steps, the Mac's name, Stop | `test/conversation.loop.test.ts`: "berhenti" during a move stops it and the conversation goes on |
| P8 last | jobs in `scripts/desktop.ci.ts`, help texts | the jobs on GitHub's Macs |

P1 to P5 at the same time, then P6 and P7, then P8; after the one-voice lease (T-2345) is merged, because quick clips use its path.
Way back: without the wiring of P7 nothing calls it.

Not checked: 180 MB on a full Mac, the time of the final transcript, whether `src/server` may import `src/host/chat.process.ts`.
