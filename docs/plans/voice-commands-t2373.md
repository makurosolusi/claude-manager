# Voice commands (T-2373): speak, and the mouse and keyboard move at once

Owner, 30 Dec 2026: speech to text is fast, moving the mouse and typing is fast, the agent between them thinks too long.
He wants the method that keeps the agent smart and still answers fast, as Skydive does.

Sources: `docs/research/voice-desktop-control-2026-12.md`, the trial below, `docs/plans/quick-voice-t2358.md`.
How it is built, with corrections to this page: `docs/plans/voice-commands-build-t2373.md`.

## What the trial showed (30 Dec 2026, this Mac, M1 with 8 GB)
A Claude process that already waits, no tools, a screen of 40 lines in the message, 12 spoken commands in Indonesian. The
model writes one step per line. Time from the words sent to it until the first whole step had arrived:

| Model | Median | Slowest | Right |
|---|---|---|---|
| Haiku 5.5, no thinking | 0.81 s | 1.23 s | 11 of 12: once it explained instead of acting |
| Sonnet 5.6, low effort | 1.10 s | 1.37 s | 12 of 12, and more careful: opens a new note before it types, waits for the result, asks before deleting |

Today's way takes 12 to 15 s for a small task: a new agent, a tool call per step, a turn per tool call.
So the time goes into starting the agent and into the round trips, not into the thinking. **The smarter model can do it
directly.** No small model with a supervisor beside it, no rules per language: that would be more parts for 0.3 s.

Not measured yet: a real screen (longer text), the engine's own time on top, a noisy room, a busy Mac.

## Where the time goes, and what we do about it
1. **The pause that ends a sentence.** A conversation waits 1.5 s, or 3 s when the sentence looks unfinished
   (`CONV.QUICK_SILENCE_MS`, `END_SILENCE_MS`). So the words go to the model after a pause of 0.35 s already, and it
   prepares its steps while the pause runs. Nothing moves before the sentence is over: at 0.8 s of pause when the steps are
   there and the sentence is whole. When he goes on speaking, the prepared steps are thrown away.
2. **The screen.** It is read when he starts to speak and once more when he stops, only when something changed. Reading
   only: nothing is clicked while he speaks.
3. **The model.** One process waits while voice commands are on (about 180 MB). It writes plain lines; each line runs as
   soon as it is whole, while the next one is still being written.
4. **What came of it.** After the last line it gets each result and the new screen, and writes the next steps or `done`.

Goal: from the end of his sentence to the first movement, 1.3 s in the middle and 2 s at most in 9 of 10. A step after that
0.3 s. Measured on his own sentences.

## One waiting session, three answers
The same session also gives the quick answers of T-2358, so there is one process and one place that decides:
- `SAY <sentence>`: an answer from the facts it was given;
- step lines: only when Mouse & keyboard is on (no switch of its own);
- `PASS`: everything else goes to the manager, in his own words, unchanged. Also when a task needs files, code or the web,
  or when the same step failed twice. The manager thinks as long as it needs; the quick voice says so.

His words always reach the manager's chat too, so the chat stays whole; when the session took them, they come with what it did.

## What it may do
- Every step goes through the same rules as any agent's (`desktop.gate.ts`): it asks before it pays, sends, deletes or
  installs, and never touches a password manager. Nothing is loosened because it came by voice.
- A question is answered with a click as today, not by voice: a video or another person in the room could say yes.
- "Stop", "berhenti" and "batal" are caught by code from the live words, before any model, and stop the mouse at once.
- Steps carry the id of the screen they were written for. When that screen is gone, the rest is dropped and asked anew.
- The page shows what was heard and each step as it runs; one click on Stop ends it.
- It works on the Mac whose dashboard he speaks in, and says which one when there are several.
- The microphone hears the browser's own voice reply not as a command (the loop's own rule for barge-in).

## Order
1. **Trial on a real screen** (needs an unlocked Mac, or GitHub's test Macs without the microphone): 20 commands with the
   real `see`; time and rightness per command. Goes on when the median is 1.3 s or less and no command does a wrong thing.
   Otherwise: shorten the screen text first.
2. The waiting session with `SAY` and `PASS` (T-2358 B): useful by itself, moves nothing.
3. Step lines through the broker, with results and the new screen; the page shows them.
4. The words sent ahead at 0.35 s of pause.
5. Tasks that worked are kept and offered again, each step still checked. Only if the measurements ask for it.

## Cases that must hold
1. "Buka kalkulator" → it opens within the goal, nothing is said.
2. "Klik simpan" with two Save buttons → it says which two there are and asks which.
3. He says "buka Safari, eh bukan, Chrome" → only Chrome opens.
4. "Hapus berkas ini" → the usual question on the screen; nothing without his click.
5. "Berhenti" in the middle of ten steps → the mouse stands still at once.
6. He moves the mouse himself → the engine's own rule, the step waits.
7. "Perbaiki tombol di halaman masuk" → to the manager, unchanged.
8. Mouse & keyboard is off, or the Mac is locked → one sentence that says so, and what would help.
9. A voice in a video says "delete all" → nothing without his click.
10. The session dies or the limit of his plan is reached → the words go to the manager as before.
