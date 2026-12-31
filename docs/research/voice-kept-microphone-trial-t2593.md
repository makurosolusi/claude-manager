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
- In his turn, put the compressor of "The page's own gain" between the stream and both the detector and the recorder; during a reply use none.
- Do not read the detector during the tone. The tone does not go through the loopback, so it was simulated as unknown to the canceller.
- Keep today's own-words checks for the first 2 s of the first reply, after a long silence, and after a jump: that is where leftovers remain.
- Not tried: changing gain control on the open track. If that makes the browser start the source again, the canceller is new again.

## The page's own gain

**Winner: one `DynamicsCompressorNode`, the plan's first setting.** It hears every answer from -45 to -15 dB, never clips and takes no room noise for a voice. It does take a few more ringtones, breaths and coughs for a voice than no gain does (21 of 192 instead of 13); every way of lifting does that.

```ts
new DynamicsCompressorNode(ctx, { threshold: -30, knee: 10, ratio: 12, attack: 0.003, release: 0.25 });
// source → this node → detector, recorder. No GainNode: its built-in make-up gain is about +14 dB (computed from the Web Audio formula).
```

The ways:

- a: nothing.
- b: +15 dB and a soft limit in one `WaveShaperNode`, `oversample: "none"`, 4097 points, `curve[i] = Math.tanh(10 ** (15 / 20) * (2 * i / 4096 - 1))`.
- c: the winner.
- d, e, f: c with one number changed, chosen after his answers with c were seen. d: threshold -40. e: ratio 4. f: release 1.

| Case | n | a | b | **c** | d | e | f |
|---|---|---|---|---|---|---|---|
| -45 dB: heard | 96 | 95.8 % | 100 % | **100 %** | 100 % | 100 % | 100 % |
| -45 dB: words wrong | 50 | 32.5 % | 11.5 % | **8.8 %** | 8.4 % | 10.3 % | 8.4 % |
| -35 dB: heard / words wrong | 96 / 50 | 100 / 6.2 % | 100 / 5.8 % | **100 / 5.6 %** | 100 / 6.0 % | 100 / 5.1 % | 100 / 5.6 % |
| -25 dB: heard / words wrong | 96 / 50 | 100 / 5.8 % | 100 / 5.8 % | **100 / 5.6 %** | 100 / 6.0 % | 100 / 5.6 % | 100 / 5.6 % |
| -15 dB: heard / words wrong | 96 / 50 | 100 / 5.8 % | 100 / 6.0 % | **100 / 5.6 %** | 100 / 6.2 % | 100 / 5.3 % | 100 / 5.6 % |
| Loudest sample at -45 / -15 dB (1 is full) | 96 / 96 | 0.49 / 1.02 | 0.99 / 1.00 | **0.47 / 0.71** | 0.40 / 0.59 | 0.45 / 0.73 | 0.46 / 0.65 |
| Room noise at -40 and -33 dB, turns with a false voice | 192 | 0 | 0 | **0** | 0 | 0 | 0 |
| Other sounds at -35 dB taken for a voice | 96 | 5 | 7 | **7** | 11 | 7 | 9 |
| Other sounds at -20 dB taken for a voice | 96 | 8 | 10 | **14** | 14 | 13 | 14 |
| Of all 192: 0.4 s or longer, enough to be written down | 192 | 7 | 11 | **14** | 17 | 15 | 16 |
| The page's own reply, replies 1-6, with a leftover | 88 | 9 | 10 | **10** | - | - | - |

- In the silent turns of the first trial (102 of them) a, b and c take nothing for a voice.
- The other sounds: 56 notification sounds and ringtones, 5 coughs and sneezes, 8 breaths, claps and laughs, and 27 of dogs, babies, doors, keys, steps, breaking glass, alarms, horns and vacuum cleaners, each at both loudnesses. Notification sounds and ringtones, both loudnesses together: a 5, b 8, c 9 of 112. Coughs and sneezes at -20 dB: a 1, c 2 of 5.
- c, e and f are too close to tell apart. c stays because it gets fewer words wrong at -45 dB than e and takes fewer sounds for a voice than f. d lifts most (about +20 dB) and takes the most sounds for a voice.
- b hears as well as c, but it gets more words wrong at -45 dB and drives a loud voice to the limit.

**`CONV.MIN_LEVEL`** matters only while the neural detector is not running. Keep 0.015 for the raw microphone; the lifted sound needs its own value, **0.03**. Sound level alone, with c:

| Least level | -45 dB heard | -35 dB heard | -15 dB heard | False voice, noise at -40 dB | False voice, noise at -33 dB |
|---|---|---|---|---|---|
| a, 0.015 (raw) | 0 % | 5.2 % | 100 % | 0 of 96 | 0 of 96 |
| c, 0.015 | 12.5 % | 93.8 % | 100 % | 0 of 96 | 59 of 96 |
| c, 0.02 | 5.2 % | 92.7 % | 100 % | 0 of 96 | 37 of 96 |
| **c, 0.03** | 0 % | 64.6 % | 96.9 % | 0 of 96 | 0 of 96 |

At 0.03 the lifted sound hears far more than the raw one at 0.015. `conversation.bargein.ts` reads the raw microphone through the same `thresholdOf`, so the constant itself must not be raised.

### Should the detector read the raw sound? No.

Way g: the detector reads the raw sound, the recorder gets c, and the clip is cut to the raw detector's spans as the page does it (`speechWindows`, joined). It had to meet three limits, set before the run: at most 8 of 192 other sounds of 0.4 s or longer, at least 95 % heard and at most 12 % of the words wrong at -45 dB. **It misses the third by far, so c stays for both the detector and the recorder.** The raw detector catches only 74 % of a very quiet voice, so words are cut off before they are written down.

Way t is today's microphone: opened anew after each turn's tone, the browser's gain control on.

| Case | n | g | **c** | t (today) |
|---|---|---|---|---|
| -45 dB: heard | 96 | 95.8 % | **100 %** | 100 % |
| -45 dB: part of his voice the detector finds | 96 | 74.1 % | **94.5 %** | 95.5 % |
| -45 dB: words wrong, the 50 answers of the table | 50 | **33.7 %** | **8.8 %** | - |
| -45 dB: words wrong, all answers | 96 | 25.4 % | **10.0 %** | - |
| -35 / -25 / -15 dB: heard | 96 each | 100 % | **100 %** | - |
| -35 / -25 / -15 dB: words wrong | 50 each | 6.2 / 5.6 / 5.3 % | **5.6 / 5.6 / 5.6 %** | - |
| Room noise at -40 and -33 dB, turns with a false voice | 192 | 0 | **0** | - |
| Other sounds at -35 / -20 dB taken for a voice | 96 / 96 | 5 / 8 | **7 / 14** | 7 / 10 |
| Of all 192: 0.4 s or longer | 192 | 7 | **14** | 10 |
| The same, from the first to the last reading as the page counts | 192 | 7 | **15** | 13 |
| The page's own reply, replies 1-6, with a leftover | 88 | 9 | **10** | - |

- g's detector is a's, so its detector rows are a's.
- **Other sounds do not get better than today with c**: 14 against 10, or 15 against 13 as the page counts. The difference is small for 192 sounds, but it does not point to an improvement.
- Worked out from the same rows, not tried as a way of its own: detect with c, but send nothing when the raw detector found nothing at all. That leaves 10 of 192 and 14.2 % of the words wrong at -45 dB, so it misses the limits too.

The level alone on raw sound (no neural detector). Only his turn may use another value; the talk-over detector keeps 0.015.

| Least level | -45 dB heard | -35 dB heard | -15 dB heard | False voice, noise at -40 dB | False voice, noise at -33 dB |
|---|---|---|---|---|---|
| 0.004 | 2.1 % | 88.5 % | 100 % | 0 of 96 | 51 of 96 |
| 0.006 | 1.0 % | 74.0 % | 100 % | 0 of 96 | 0 of 96 |
| 0.008 | 0 % | 50.0 % | 100 % | 0 of 96 | 0 of 96 |

Raw sound at 0.006 is about as good as the lifted sound at 0.03 (74.0 against 64.6 % at -35 dB). As the detector reads the lifted sound, 0.03 stays the value to build.

### Do the longer other sounds end as text that is sent? No.

Every other sound of 0.4 s or longer from the table above, taken through the rest of a first turn: the clip the page would send (`speechWindows`, joined), the recogniser, then the code's own `cleanTranscript`, `phantomThanks`, `endWords`, `pauseWords` and `gateOf`. **Sent with c: 0 of 15. Sent with t: 0 of 13.** The recogniser writes "Terima kasih." for 25 of the 28 and nothing for the other 3.

"ms" is from the first to the last reading, as the page counts; * means the stretches alone add up to less than 0.4 s. "Clear" is `Vad.clear()`, the ms with a probability of at least `CONV.CLEAR_PROB` (0.95).

| Sound | Loudness | Way | ms | Clear ms | Text | Result |
|---|---|---|---|---|---|---|
| ring-motorcycle | -20 dB | c | 3600 | 0 | Terima kasih. | dropped by `phantomThanks` |
| ring-reflection | -20 dB | c | 500 | 0 | Terima kasih. | dropped by `phantomThanks` |
| ring-circuit | -35 dB | c | 1350 | 0 | Terima kasih. | dropped by `phantomThanks` |
| ring-circuit | -20 dB | c | 1650 | 0 | Terima kasih. | dropped by `phantomThanks` |
| alert-welcome | -35 dB | c | 750 | 0 | Terima kasih. | dropped by `phantomThanks` |
| coughing 1-52266 | -20 dB | c | 1350 | 250 | Terima kasih. | dropped by `phantomThanks` |
| breathing 1-18631 | -20 dB | c | 2000 | 0 | none | dropped, no text |
| breathing 1-36393 | -35 dB | c | 500 | 200 | Terima kasih. | dropped by `phantomThanks` |
| breathing 1-36393 | -20 dB | c | 500 | 0 | none | dropped, no text |
| laughing 1-1791 | -35 dB | c | 800 | 150 | Terima kasih. | dropped by `phantomThanks` |
| laughing 1-1791 | -20 dB | c | 1950 | 1750 | Terima kasih. | dropped by `phantomThanks` |
| laughing 1-30043 | -35 dB | c | 1550 | 0 | Terima kasih. | dropped by `phantomThanks` |
| laughing 1-30043 | -20 dB | c | 900 | 100 | Terima kasih. | dropped by `phantomThanks` |
| laughing 1-36164 | -20 dB | c | 2450 | 1300 | Terima kasih. | dropped by `phantomThanks` |
| crying baby 1-187207 | -20 dB | c | 1550* | 50 | Terima kasih. | dropped by `phantomThanks` |
| ring-chalet | -20 dB | t | 550 | 0 | Terima kasih. | dropped by `phantomThanks` |
| ring-reflection | -20 dB | t | 450 | 50 | Terima kasih. | dropped by `phantomThanks` |
| ring-circuit | -35 dB | t | 1050* | 0 | Terima kasih. | dropped by `phantomThanks` |
| ring-circuit | -20 dB | t | 1300 | 0 | Terima kasih. | dropped by `phantomThanks` |
| ring-arpeggio | -20 dB | t | 1250* | 0 | none | dropped, no text |
| alert-welcome | -35 dB | t | 600 | 0 | Terima kasih. | dropped by `phantomThanks` |
| coughing 1-52266 | -35 dB | t | 950 | 0 | Terima kasih. | dropped by `phantomThanks` |
| breathing 1-36393 | -35 dB | t | 500 | 0 | Terima kasih. | dropped by `phantomThanks` |
| breathing 1-36393 | -20 dB | t | 500 | 0 | Terima kasih. | dropped by `phantomThanks` |
| laughing 1-1791 | -35 dB | t | 1100 | 200 | Terima kasih. | dropped by `phantomThanks` |
| laughing 1-1791 | -20 dB | t | 1200 | 400 | Terima kasih. | dropped by `phantomThanks` |
| laughing 1-30043 | -35 dB | t | 1500 | 0 | Terima kasih. | dropped by `phantomThanks` |
| laughing 1-30043 | -20 dB | t | 3200* | 0 | Terima kasih. | dropped by `phantomThanks` |

- Control: 12 of his -45 dB answers with c, through the same steps, all came out as his sentences and would be sent.
- **The lifted sound pushes no ringtone over 0.95**: the highest is 0.941. Today's sound does, once: ring-reflection reaches 0.973 for 50 ms, still under `CLEAR_MS` (100).
- Coughs, breaths and laughs do get clearer: 6 sounds reach `CLEAR_MS` with c, 2 with t. That breaks no check here, because `phantomThanks` drops a lone thanks however clear it is. So no constant has to change for an open-microphone turn.
- It would matter only while he holds the key (`byHand`): then a lone thanks passes from `THANKS_CLEAR_MS` (250) on, which 3 of these sounds reach with c and 1 with t.
- No probability limit would separate the sounds from him: the clearest laugh has 1750 ms at 0.95, and 2 of his 96 answers at -45 dB have less than 100 ms (with t: none). At 0.99 the laugh keeps 1350 ms and 10 answers fall below 100.

### How it was measured

How: 16 rooms of the first trial, conversation B, the kept canceller with gain control off. Each of 96 answers (20 different sentences, engine voices) was put in at all four loudnesses. The sound was brought to 48 kHz, went through the real nodes in a silent `OfflineAudioContext` in Chrome, then to the same detector and recogniser. Words wrong come from the first 50 answers per loudness, the same ones for every way.

What it does not show:

- A real microphone, a phone, or another browser's compressor. Safari and Firefox were not tried.
- Whether voice prints made from raw sound still match the lifted sound.
- For the texts of other sounds: the browser's own live words (taken as empty; other words there would replace a dropped thanks), voice prints (taken as "unsure") and the quick helper's verdict (taken as none). Sounds under 0.4 s were not written down; the page lets one through from 100 ms of clear voice on.
- The level-only detector with a noise floor carried over from the turn before: here each turn began without one.
- d, e and f on the page's own reply.

Run again: `level.py`, then `gain.ts --ways a,b,c,d,e,f`, the same with `--only v --text` until nothing is left, then `gain.table.ts`. For g, t and the level alone: `level.py --today`, `gain.ts --more`, `more.table.ts`. For the texts of the other sounds: `gain.ts --more --sounds` (add `--control` for his answers), `sounds.table.ts` (all in `/tmp/claude/v2593d`).

## Run the first trial again

`bun /tmp/claude/v2593d/run.ts --text` (stored scenes; from nothing: `scenes.ts`, then `room.py`, also with `--early` and `--one-clock`). The clips are not in the repository.
