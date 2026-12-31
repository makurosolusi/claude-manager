# Trial: can a small sound tagger tell speech from a sound? (T-2593)

31 December 2026, offline, this Mac. Run again: `bun /tmp/claude/v2593c/trial.ts` (`--fresh` measures again; `--all` lists every passing sound).
## Verdict: no, for every candidate, by the limits set beforehand

Limits: stop at least 95% of the sounds the detector takes for speech, lose at most 1% of people's clips. Threshold chosen on every second clip; numbers below are the other half.

| Candidate | Sounds stopped | People stopped | Threshold | ms per s of sound | Added memory | Licence |
|---|---|---|---|---|---|---|
| CED-tiny int8, as is | 23/24 (95.8%) | 7/174 (4.0%) | 0.0235 | 2.7 | +269 MB | Apache-2.0 (research note) |
| CED-tiny, padded to 1 s | 23/24 (95.8%) | 7/174 (4.0%) | 0.0222 | " | " | " |
| CED-mini int8, as is | 20/24 (83.3%) | 2/174 (1.1%) | 0.0047 | 3.9 | +275 MB | not verified |
| CED-mini, padded | 22/24 (91.7%) | 4/174 (2.3%) | 0.0105 | " | " | " |
| Silero v6.3, max, as is / padded | 15/24 / 15/24 | 0/174 / 2/174 | 0.943 / 0.907 | 6.4 | +256 MB | MIT |
| Silero v5, max, as is / padded | 11/24 / 15/24 | 2/174 / 2/174 | 0.816 / 0.844 | 7.0 | +275 MB | MIT |

Silero was also scored by its mean probability: no better (6/24 to 15/24).
CED-tiny with a threshold picked on the reported half itself (upper bound, not a result) stops 79.2% (as is) / 83.3% (padded) at 1% lost.
## Sounds that became text of their own in the earlier 432-clip run
Corrected: an earlier version counted 245 sounds, mostly rows where the sound followed his sentence and the text was the sentence.
In the scenes `alone` and `pressed`, 14 rows on 10 sounds became text: Basso, Summit, Minuet, Funk, Circuit, Boing, Anticipate, one cough, one sneeze, laugh 1-1791. CED-tiny at 0.0235 stops all but the laugh (0.024).
Of the people's words written in scene `alone`, only one clip fell below it ("su sum_06003_01267221203", both levels, written "Cari.").

## Words lost by CED-tiny (as is, detector had let them through)

"Stop F4" (both levels), "su sum_06003_01267221203" (both), "no 41285056" (-20), "stop c1e0e8e3" (both), "stop b46e8153" (-20). No "ya" lost. 0.3 s "Stop" is at risk.
Person talking over a ringtone (100 mixes): none stopped by either CED. Echo clips (apart): CED-tiny stops 0 of 79, padded 1.

## Per group: judge stops / what the detector let through (both halves, both levels, as is)

| Group | Items | Detector v5 / v6.3 takes for speech | CED-tiny | CED-mini | VAD v6.3 max | VAD v5 max |
|---|---|---|---|---|---|---|
| app | 22 | 0 / 0 | - | - | - | - |
| system | 28 | 2 / 8 | 2/2 | 2/2 | 2/2 | 2/2 |
| tone | 274 | 27 / 35 | 27/27 | 25/27 | 20/27 | 15/27 |
| noise | 160 | 9 / 7 | 6/9 | 5/9 | 4/9 | 2/9 |
| hiss | 6 | 0 / 0 | - | - | - | - |
| person | 80 | 80 / 80 | 0 | 0 | 0 | 0 |
| short | 80 | 80 / 80 | 2 | 0 | 0 | 0 |
| word | 40 | 40 / 40 | 2 | 2 | 0 | 0 |
| unclear | 48 | 48 / 48 | 0 | 0 | 0 | 0 |
| command (mini) | 120 | 104 / 110 | 4 | 1 | 1 | 3 |

The detector already misses 16 of 120 single English words; that loss is not the judge's and is not counted.
Silero v6.3 (the file in `~/.claude-manager`, identical hash to the v6.3 download) as the detector lets through more sounds than the v5 the conversation uses, not fewer.

## Method

- Detector: the product's Silero v5, `createVad` and `speechWindows` (250 ms pad); 0.6 s of silence around each clip. No speech found: loudest second.
- Score: highest of Speech, Male/Female/Child speech, Conversation, Narration and monologue, Whispering.
- CED crashes the process (C++ exception) under 160 ms of audio; such pieces got silence up to 0.2 s. A product use must do the same.
- CED ran through the product's own sherpa-onnx addon (`createAudioTagging`), 1 thread; Silero through onnxruntime-web.
- One file that is not sound ("broken file") was listed as skipped, not counted.

## Second trial: drop only when the tagger AND the text say "not speech"

Run again: `bun /tmp/claude/v2593c/agree.ts`. Threshold chosen on the old clips (0.00738); reported on 846 new sound recordings and 228 of new people.

**Verdict: no.** Only 16 of the 846 sounds became text (too few to pass the limit set beforehand), and the pair dropped 2 of those 16. It
also dropped 3 of 160 recordings of new people (1.9%; limit 1%). Coughs, laughs and sneezes score like speech for the tagger.

What the trial showed instead: **15 of the 16 texts were nothing but a thanks** ("Terima kasih.", "Terima", "Terima kasih telah menonton!").
Of 481 recordings of people with a text, 26 became only a thanks, and 4 of those had really said it. A lone thanks is the recogniser's
filler for "not understood", whoever or whatever made the sound. In no recording did a sound become a thanks with "ya" or "oke" next to it.

## Third check: sounds nobody had used before

528 recordings, all 50 kinds of ESC-50 at -20 dB (`bun /tmp/claude/v2593c/fresh.run.ts`): 32 were taken for speech, 4 became text: 3 a lone
thanks (dog, engine, pig) and one "What?" (dog).

Dropping whatever has under 100 ms of clear voice would catch that last one too, but costs quiet speakers: 6 of 62 short commands at -35 dB
and 17 of 48 at -45 dB. Not used.

**Chosen:** a lone thanks counts as not understood in the conversation (docs/plans/voice-lone-thanks-t2593.md). Expected: 30 of the 35 sounds
that became text in the three runs are gone, with no model and no memory. The manager's own voice is another cause and needs its own answer:
only 24 of its 180 sent leftovers were a lone thanks.

## What it does not show

- Only 24 let-through sounds in the reported half (38 in all): one clip moves "stopped" by 4 points.
- This detector copy differs from the earlier harness: on the sound clips, 19 are taken for speech by both, 19 only here, 8 only there (Basso and one sneeze among them).
- No real microphone or room; digital silence around clips; 48 to 16 kHz by averaging. Echo and mixes are synthetic. English commands are not the owner's Indonesian voice.
- Memory is process growth with runtime and model in Bun, not the model alone. Times are for this Mac.
