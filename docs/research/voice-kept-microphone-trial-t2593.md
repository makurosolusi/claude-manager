# Does one microphone for the whole conversation stop the page hearing itself? (T-2593, trial 2026-12-31)

**Verdict: mostly yes, from the second reply on, but not with "gain control off" alone.** In replies 2 to 6 the leftovers taken for a voice drop from 58 to 9 (84 % fewer; limit 80 %), and those that become text from 26 to 4. No more of his words over a reply are lost.

- The page must make his turn louder itself: with gain control off a very quiet voice is heard in 91 % instead of 100 %.
- It does not help the first reply, the 2 s after the sound's delay jumps, or (with two clocks that drift apart) a reply after 60 s of silence.
- In the listening turn after a reply neither way left anything, so this trial cannot say whether the turn gets better.

No product code was changed. Everything is simulated; no real room was measured.

## Table

T: today, a new canceller per reply and per turn. K: one canceller, gain control off. K2: one, gain control on. K3: K, and the page makes his turn 15 dB louder.
A leftover is a stretch the page's detector takes for speech while he says nothing.

| Case | n | T | K | K2 | K against the limit |
|---|---|---|---|---|---|
| 1 Leftovers in replies 2-6 | 160 replies | 58 (37.9 s) | **9** (7.0 s) | 11 (8.0 s) | met: 84 % fewer (95 % range 73-94) |
| 1 Leftovers in the turn after them | 160 turns | 0 | 0 | 0 | cannot be judged |
| 1 Leftovers of replies 2-6 that become text | | 26 | 4 | 4 | - |
| 2 Leftovers in the first reply | 32 | 10 | 11 | 12 | no gain |
| 3 His words over the reply, heard | 128 | 44.5 % | 46.1 % | 48.4 % | met |
| 3 Sentences / short words | 64 / 64 | 56.3 / 32.8 % | 53.1 / 39.1 % | 59.4 / 37.5 % | sentences 3.1 points fewer, see below |
| 4 He speaks 0.02-0.35 s after the reply | 51 | 96.1 % | 96.1 % | 96.1 % | met |
| 4 He speaks after the tone | 45 | 97.8 % | 93.3 % | 95.6 % | **missed** by 2 turns; K3 97.8 % |
| 5 Quiet voice, -35 dB: heard / words wrong | 96 | 100 / 4.8 % | 100 / 5.8 % | 100 / 5.2 % | same |
| 5 Quiet voice, -45 dB: heard / words wrong | 96 | 100 / 10.8 % | **90.6 / 30.5 %** | 99.0 / 17.4 % | worse; K3 100 / 12.9 % |
| 6 Screen moved: leftovers later in that reply / in the next | 14 | 2 / 6 | 0 / 1 | 0 / 1 | nothing left to settle |
| 6 Delay jumps: the same | 14 | 8 / 5 | 9 / 1 | 11 / 1 | quiet again after 1.1-2.0 s |
| 7 Leftovers in a reply after 60 s of silence | 32 | 8 | 6 | 7 | **not settled** |

## What the numbers say

- First reply: over both sets (64 replies) 21 of K's 22 leftovers begin in its first second and the last ends at 2.2 s. A canceller learns only while something plays, so opening the microphone sooner does not help (T opened 1 s sooner: 64 leftovers instead of 58).
- Without the one reply in which the room changes: 46 against 2 (96 % fewer). When he talks over replies 2, 3, 5 and 6: 30 against 5 (83 % fewer). With that reply counted in, 35 against 11 (69 % fewer).
- 60 s of silence: the cause is the drift between the loudspeaker's and the microphone's clock (up to 80 millionths). The same conversations with one clock leave 0 of 32 instead of 6.
- Sentences over a reply: T "hears" more where its own leftover sounds at the same moment. Where T leaves nothing without him (114 of 128) he is heard in 43.0 % (T) and 49.1 % (K).
- The talk-over detector, which reacts sooner, fires on leftovers of replies 2-6 112 times (T) and 23 times (K); 19 and 4 of them pause the reply.
- Over a reply more than half of his words are missed in every way. Keeping the microphone does not cure that.

## Method

1. 32 rooms, each as conversation A (nobody over a reply, a seventh reply after 60 s) and B (he talks over four replies, answers at -35 or -45 dB). 7447 s of sound.
2. Replies of 1 to 3 sentences; then 0.3 s, the tone, and his answer or 1-8 s of silence. 18 rooms unchanged (6 of them loud and bent), 7 with the screen moved, 7 with a delay jump of 20-120 ms.
3. Loopback, loudspeaker, room, noise, delay, drift and loudness come from `/tmp/claude/v2593b/aec.py` and the ranges of its `scenes.ts`.
4. Canceller: WebRTC's AEC3 with noise suppression (`livekit` package). T starts it when the page starts the clip, 0.05-0.5 s before the sound arrives, and again 0.45 s after the reply's end.
5. Detector: Silero through `createVad`, started anew at the same moments in every way. A stretch ends after 0.3 s of quiet.
6. "Heard": at least 30 % of what the detector finds in his voice alone is taken for speech. Text: the local recogniser and `cleanTranscript`.
7. The rules above and the limits were fixed before the first numbers. K3, the one-clock check, T opened sooner and the split by the changed reply were added after seeing part of them.

## What this does not show

- A real loudspeaker, room or Chrome's own build of the canceller. That Chrome keeps it as long as the source lives is taken from the task, not measured.
- Why the page writes its own words in a listening turn, if it does. Here the echo is over 0.5 s after the reply at the latest; a longer way to the loudspeaker (Bluetooth, for example) was not tried.
- Real Indonesian speakers; the people speak Javanese and Sundanese, the short and quiet words are partly engine voices.
- K3 with loud people or loud noise in depth, and how a phone behaves when the microphone stays open.

## What the builder must know

- Open one stream with echo cancellation and noise suppression on and gain control off, keep its tracks alive through replies, tones and turns, and start only a new recorder and detector per turn. `releaseMic` (`src/web/lib/conversation.mic.ts:122-136`) stops the tracks today.
- In his turn, put a gain with a soft limit between the stream and both the detector and the recorder. The tried value is +15 dB; during a reply use none.
- Do not read the detector during the tone. The tone does not go through the loopback, so it was simulated as unknown to the canceller.
- Keep today's own-words checks for the first 2 s of the first reply, after a long silence, and after a jump: that is where leftovers remain.
- Not tried: changing gain control on the open track. If that makes the browser start the source again, the canceller is new again.

Run again: `bun /tmp/claude/v2593d/run.ts --text` (stored scenes; from nothing: `scenes.ts`, then `room.py`, also with `--early` and `--one-clock`). The clips are not in the repository.
