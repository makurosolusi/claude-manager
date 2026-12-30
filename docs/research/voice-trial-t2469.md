# Trial 1 of T-2469: can a voice print tell the owner from others? (2026-12-30)

Repeat the tables: `bun /tmp/claude/voice-trial/code/run.ts` (data on this Mac in `/tmp/claude/voice-trial`; `/tmp` is not permanent).
No sound was played. Public recordings only; the owner's voice was not used.

## Verdicts

Best pair, chosen on the tuning half only: **WeSpeaker ResNet34_LM with S3** (cosine minus the 5 nearest of 20 other voices,
sample grown by 10 own turns). Thresholds: 0.131 (1 s), 0.134 (1.5 s), 0.139 (2 s), 0.149 (3 s).

| Goal | Verdict | Number |
|---|---|---|
| 1. First turn as the only sample, 1.5 s on: held at most 5 %, strangers at most 2 % | **Missed** | ResNet34 S2 at 1.5 s: 14.4 % held, 2.3 % strangers; at 3 s: 7.6 % held. CAM++: 17.4 % held at 1.5 s. Within the limits only at 5 s turns (4.2 %, 1.8 %) |
| 1. The same after 10 own turns (S3) | **Missed** | At 1.5 s: 4.5 % held (inside), but 2.6 % strangers (over 2 %). CAM++: 5.3 % held, 3.8 % strangers |
| 2. Stranger of the same sex (report) | hard case | ResNet34 S3 at 1.5 s: 5.5 % pass, about twice all strangers. CAM++ S3: 8.3 % |
| 3. Ringtones, alert sounds: at most 1 % pass detector and print | **Met** | ResNet34 S3: 0.0 %. CAM++ S3: 0.1 % (system), 0.0 % (tones) |
| 4. The agent's voice F2: at most 1 % | **Met** for ResNet34 (0.9 %), **missed** for CAM++ (1.4 %) | With "nearer to F2 than to the sample = the agent": 0.0 % both. The rule alone holds 0.8 % (ResNet34) of own 1.5 s turns |
| 5. Two voices in one turn (report) | works on made pairs | ResNet34: change found in 30 of 30, within 0.5 s in 93 %, median error 0.25 s |
| 6. One check at most 150 ms, at most 100 MB | **Met** with 2 threads; ResNet34 1 thread **missed** at 5 s | ResNet34 46 / 144 ms (1.5 / 5 s), 31 MB; 1 thread 276 ms at 5 s. CAM++ 17 / 45 ms, 32 MB |

## As a hint, not a lock
The words are judged too, so the print only marks "another voice". The threshold is set by the share of own turns flagged in the
tuning half. Cells are the report half: **own / strangers / same sex flagged, %**. Fusion = average of both z-normalised scores.

| Set to 5 % own | 1 s | 1.5 s | 2 s | 3 s |
|---|---|---|---|---|
| CAM++ S2 | 6.1/85.7/70.8 | 5.7/88.5/74.7 | 7.6/93.0/84.3 | 4.3/91.5/80.5 |
| ResNet34 S2 | 9.1/90.9/80.3 | 6.8/91.7/81.0 | 4.5/93.1/83.6 | 1.0/92.1/81.7 |
| Fusion S2 | 7.6/92.7/83.2 | 5.3/93.3/84.2 | 4.5/94.0/85.5 | 3.3/94.8/87.4 |
| CAM++ S3 | 8.3/95.2/89.4 | 11.0/98.7/97.2 | 7.2/98.8/97.5 | 0.5/98.0/96.0 |
| ResNet34 S3 | 10.2/98.6/97.0 | 11.0/99.8/99.6 | 8.7/99.8/99.8 | 9.5/99.9/100 |
| Fusion S3 | 10.2/98.8/97.5 | 10.6/99.8/99.7 | 9.8/99.8/99.8 | 6.2/99.8/99.8 |
| **Set to 2 % own** | | | | |
| CAM++ S2 | 1.9/63.5/38.8 | 0.8/69.5/44.5 | 1.1/69.9/44.2 | 0.0/73.5/46.8 |
| ResNet34 S2 | 4.9/79.7/61.2 | 1.9/78.3/58.4 | 2.7/83.6/66.1 | 1.0/87.2/72.2 |
| Fusion S2 | 4.2/82.0/62.8 | 0.8/76.4/53.2 | 1.5/82.6/62.6 | 0.5/83.8/64.5 |
| CAM++ S3 | 1.1/72.2/48.1 | 0.0/67.0/39.2 | 0.0/70.7/44.6 | 0.0/58.1/26.3 |
| ResNet34 S3 | 1.5/86.1/70.7 | 0.0/74.2/48.9 | 0.0/82.9/63.6 | 0.0/82.7/63.1 |
| Fusion S3 | 0.8/80.8/60.2 | 0.0/71.4/43.4 | 0.0/80.7/59.3 | 0.0/70.6/40.8 |

| Limit at 1.5 s | CAM++ | ResNet34 | Fusion |
|---|---|---|---|
| S2, 5 % own: at least 85 % strangers, 75 % same sex | **Missed** (same sex 74.7) | **Met**, own really 6.8 % | **Met**, own really 5.3 % |
| S3, 2 % own: at least 95 % strangers, 85 % same sex | **Missed** | **Missed** | **Missed** |

S3 thresholds do not carry over well: set to 5 % they flag 6 to 11 % of own turns (but 0.5 % for CAM++ at 3 s), set to 2 % often none.
At 2 % strangers passing, held/passed/EER at 1.5 s: fusion S2 12.1/2.7/5.8, S3 2.7/3.5/3.0; at 3 s: S2 5.7/2.5/3.9, S3 0.0/3.1/0.6.
Fusion costs both checks: 63 ms at 1.5 s and 189 ms at 5 s (2 threads; 1 thread 111 and 355 ms), about 65 MB (sum). Over 150 ms at 5 s.

**For the builder** (best on the tuning half at 1.5 s, 5 %: Fusion S2, first turn only). S = cosine minus mean of the 5 nearest of
the 20 voices; z = (S - mean) / sd per model; flag "another voice" when the average of the two z is below the threshold.

Turn: threshold at 5 % (2 %); CAM++ mean/sd; ResNet34 mean/sd. **1 s:** 1.434 (0.814); -0.1370/0.1075; -0.1305/0.1052. **1.5 s:** 1.505 (0.567); -0.1486/0.1145; -0.1382/0.1098.
**2 s:** 1.569 (0.798); -0.1560/0.1185; -0.1409/0.1128. **3 s:** 1.623 (0.854); -0.1626/0.1223; -0.1453/0.1163.

**What to ship: ResNet34 alone, first turn, no prints of real people.** S2t takes the nearest 3 of our engine's 10 voices (5 sentences each). Limit at 1.5 s: own at most 7 %, strangers at least 88 %, same sex 75 %. 5 % own on the tuning half; report half own/strangers/same sex:

| Score | 1 s | 1.5 s | 2 s | 3 s | Limit |
|---|---|---|---|---|---|
| S1 plain cosine | 8.0/87.6/73.4 | 8.3/92.0/82.1 | 4.5/91.4/80.3 | 1.9/89.5/76.1 | **Missed**: own 8.3 |
| S2t, clean voices | 4.9/77.8/57.2 | 5.3/86.3/69.6 | 4.2/88.4/72.8 | 1.4/79.7/55.5 | **Missed** |
| S2t, browser voices | 4.2/72.3/48.5 | 5.7/84.2/65.9 | 5.7/88.1/71.8 | 1.4/79.4/54.7 | **Missed** |

No winner by the limit. S1 is nearest (only own flagged is over); its thresholds are 0.283, 0.339, 0.350, 0.354 (1, 1.5, 2, 3 s). A lower one
might meet the limit, but that was not tried: choosing it on the report half would not count. Pin: `wespeaker_en_voxceleb_resnet34_LM.onnx`, 26,530,589 bytes,
sha256 `ce2c5db3fb2c438f1d58de35577c951bc27ea0d41ef74968de4a480a1a59e39b`, https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/wespeaker_en_voxceleb_resnet34_LM.onnx

## Data

- 88 speakers with at least 60 s of speech: openslr SLR41 Javanese (39) and SLR44 Sundanese (39), LibriVox Indonesia (10 readers).
  Halves: 35 tune (15 f, 15 m, 5 unlabelled), 33 report (14 f, 14 m, 5). The 20 other voices (10 f, 10 m) are never tested.
  Two SLR44 speakers had under 60 s and were left out. No other download or model failed.
- Speech is cut with Silero v5 (on the clean file, the same positions used in all versions).
- Versions: clean; room (one measured room response, RVB2014 medium room, for everybody, plus noise at 15 dB); browser (room, Opus
  32 kbit/s mono and back). The sample is one stretch of one utterance; tests are other utterances.
- Sounds: 14 system sounds, 137 ToneLibrary files, 20 F2 sentences (5 more as the F2 reference).
- A threshold is taken where 2 % of strangers pass in the tuning half, one per test length, and applied to the report half.
  Report half, ResNet34 S3: 264 own and 8,448 stranger trials up to 2 s; 210 at 3 s; 118 at 5 s. One own trial is 0.4 %.

## Browser version, 3 s sample: held back % / strangers passed % / EER %

S1 plain cosine; S2 minus the 5 nearest other voices; S3 = S2 with the grown sample; S4 = S1 with a clean sample.

| Model, score | 0.5 s | 0.7 s | 1 s | 1.5 s | 2 s | 3 s | 5 s |
|---|---|---|---|---|---|---|---|
| CAM++ S1 | 50.8/2.8/19.7 | 42.0/2.6/15.2 | 30.7/2.4/10.7 | 21.6/2.8/7.5 | 16.3/2.8/7.9 | 12.9/2.6/5.7 | 8.5/2.0/4.2 |
| CAM++ S2 | 42.8/3.2/19.0 | 35.6/2.9/13.2 | 26.5/3.2/9.4 | 17.4/3.1/8.0 | 18.6/2.9/7.6 | 13.8/2.8/6.3 | 8.5/2.4/4.9 |
| CAM++ S3 | 29.5/3.9/13.6 | 18.2/3.6/8.4 | 9.1/4.1/6.1 | 5.3/3.8/4.2 | 3.4/4.0/3.4 | 0.5/4.0/1.4 | 0.0/3.8/0.8 |
| CAM++ S4 | 48.1/2.9/18.9 | 40.9/2.6/15.2 | 28.0/2.8/11.0 | 18.2/3.2/8.0 | 13.6/2.8/6.8 | 8.6/2.6/4.3 | 5.1/2.9/4.2 |
| ResNet34 S1 | 45.8/2.7/16.3 | 33.3/2.3/12.2 | 24.6/2.1/9.5 | 15.2/2.1/8.0 | 13.3/2.3/6.4 | 9.0/2.3/4.3 | 5.1/1.9/3.4 |
| ResNet34 S2 | 40.2/2.5/14.4 | 27.3/2.5/11.4 | 20.5/2.4/9.1 | 14.4/2.3/7.5 | 15.5/2.3/5.7 | 7.6/2.3/4.4 | 4.2/1.8/3.3 |
| ResNet34 S3 | 20.5/2.6/8.7 | 10.6/2.7/6.4 | 5.3/2.5/4.2 | 4.5/2.6/3.1 | 1.9/2.6/2.3 | 0.5/2.7/0.9 | 0.0/2.3/0.8 |
| ResNet34 S4 | 41.7/2.3/15.5 | 28.4/2.3/11.7 | 17.8/2.6/9.0 | 14.4/2.3/6.4 | 9.1/2.5/4.9 | 3.8/2.3/3.2 | 2.5/2.4/2.5 |

**5 s sample** (held / passed at 1.5 s; 3 s): CAM++ S2 14.5/3.1; 7.5/2.7. ResNet34 S2 10.5/2.3; 3.0/2.2. CAM++ S3 7.3/3.5; 0.5/3.7.
ResNet34 S3 5.2/2.3; 0.5/2.4. A longer first turn helps S1 and S2 clearly.

## Same sex (openslr speakers), browser, 3 s sample: strangers passed % / EER %

| Model, score | 1.5 s | 2 s | 3 s | 5 s |
|---|---|---|---|---|
| CAM++ S2 | 7.1/11.7 | 6.7/11.7 | 6.1/9.5 | 5.3/6.8 |
| CAM++ S3 | 8.3/6.8 | 8.6/4.8 | 8.6/2.8 | 8.5/0.9 |
| ResNet34 S2 | 5.7/10.7 | 5.7/9.5 | 5.4/6.7 | 4.1/4.2 |
| ResNet34 S3 | 5.5/4.9 | 5.6/3.4 | 5.7/1.0 | 4.6/0.9 |

## Room and compression, 3 s sample, sample and test in the same version: held / passed / EER

| Model, score, length | clean | room | browser |
|---|---|---|---|
| CAM++ S2, 1.5 s | 5.3/2.9/4.5 | 14.0/2.8/6.4 | 17.4/3.1/8.0 |
| ResNet34 S2, 1.5 s | 3.4/1.9/2.7 | 12.5/2.4/6.4 | 14.4/2.3/7.5 |
| ResNet34 S2, 3 s | 1.9/2.1/2.0 | 4.8/2.1/2.9 | 7.6/2.3/4.4 |

The room costs most; Opus adds a little. S4 (clean sample) is **better** than a sample from the same room, so this setup does not
show what another microphone does: it only shows that a clean sample beats a noisy one. Another microphone is not measured.

## Other sounds

Files where Silero says "speech" (0.6 for 250 ms), room / browser. v6 loaded and gave the same counts as v5: no gain here.

| Sounds | files | v5 | v6 |
|---|---|---|---|
| system | 14 | 2 / 2 | 2 / 2 |
| ringtones and alert tones | 137 | 8 / 9 | 8 / 9 |
| agent F2 | 20 | 20 / 20 | 20 / 20 |

Pass of detector AND print, % of (sound, owner) pairs, threshold of 1.5 s / of 3 s:

| Model, score | system | tones | F2 |
|---|---|---|---|
| CAM++ S1 | 0.0 / 0.0 | 0.0 / 0.0 | 0.5 / 0.2 |
| CAM++ S3 | 0.1 / 0.1 | 0.0 / 0.0 | 1.4 / 0.8 |
| ResNet34 S1 | 0.0 / 0.0 | 0.0 / 0.0 | 0.6 / 0.0 |
| ResNet34 S3 | 0.0 / 0.0 | 0.0 / 0.0 | 0.9 / 0.8 |

## Two voices (2 s of one, then 2 s of another; windows 1.5 s every 0.25 s; S3)

| Model | windows wholly first kept | wholly second rejected | change found | within 0.5 s | median error |
|---|---|---|---|---|---|
| CAM++ | 93.3 % | 100 % | 96.7 % | 93.3 % | 0.25 s |
| ResNet34 | 96.7 % | 98.9 % | 100 % | 93.3 % | 0.25 s |

## Time and memory (median of 10, `nice`, other helpers running)

| Model | threads | load | 1.5 s | 5 s | memory added |
|---|---|---|---|---|---|
| CAM++ | 1 / 2 | 0.39 / 0.36 s | 26 / 17 ms | 79 / 45 ms | 36 / 32 MB |
| ResNet34 | 1 / 2 | 0.04 / 0.03 s | 85 / 46 ms | 276 / 144 ms | 31 / 31 MB |
| ERes2NetV2 | 1 / 2 | 0.10 / 0.10 s | 154 / 84 ms | 513 / 276 ms | 169 / 170 MB |

## ERes2NetV2 (comparison only)

Not measured in full: 169 MB, over the memory limit. On the same subset for all models (15 + 15 speakers, 3 s sample, browser;
held / passed / EER), it separates voices clearly better, but still misses the 5 % at 1.5 s with the first turn alone:

| Model, score | 1.5 s | 3 s |
|---|---|---|
| CAM++ S2 | 21.7/2.6/9.2 | 20.8/1.9/7.2 |
| ResNet34 S2 | 15.0/1.6/8.3 | 11.5/1.1/4.2 |
| ERes2NetV2 S1 | 15.0/0.7/4.2 | 3.1/0.4/1.0 |
| ERes2NetV2 S2 | 13.3/1.7/4.3 | 7.3/1.6/3.1 |

The subset is small (120 own trials), so read these as a direction, not as rates.

## His words over a TV, and when his voice is gone (30 Dec, CAM++, 40 speakers)

He speaks 3.5 s over another speaker 12 dB below, who then goes on. The sample is 2.5 s of his own speech. A look prints the last 3 s of
the recording, one per second; a look at 0.45 or nearer has heard him.

| His turn ends after | within 3 s, same / other sex | within 4 s | while he still talks |
|---|---|---|---|
| two looks "somebody else" (below 0.25) | - | 35 / 88 % | - |
| two looks below half of his best look | 25 / 65 % | 78 / 100 % | 1 of 80 |

- Every one of the 80 mixes was heard as him before he stopped.
- The second rule in a quiet room: his own talk of 11.5 s was cut in 0 of 60; with a thinking pause of 1 to 2.8 s in it, in 1 of 160.
- The windows must go by the clock. Counted in detected speech they came up to 7 s late, because a soft TV is only partly detected.

The whole conversation, spoken in a copy of the app with recorded TV voices (`scripts/voice.talk.check.ts --tv`): 30 of 30 situations
passed, one round each. Nothing of the TV was sent.

| With the TV on | Measured |
|---|---|
| he speaks over a reply | broken off, his words out 4.7 s after his last word |
| he gives an order, no reply | his words alone, out 7.5 s after his last word |
| the answer comes while it is on | silent 1.1 s, then read to the end |
| it goes on through a whole reply | silent 5.3 s in all, longest 4.2 s |

## What was not tested, and what flatters or limits the numbers

- The owner, his microphone, phone, room, a cold, another day. Each public speaker is one recording set-up: own turns are likely
  easier than real ones, and strangers easier than a friend at the same microphone.
- S3 grew only with his own turns. A stranger or the agent slipping into the sample (drift) was not tried.
- Browser echo cancellation, noise suppression and gain control; TV; overlapping speech; a change of voice anywhere but at 2 s.
- Speech was cut where the detector found it in the clean file, not in the noisy one.
- Thresholds depend on these 20 other voices and on the turn length; they must be checked on real recordings before use.
- English-trained models on Indonesian, Javanese and Sundanese; one room, one noise level.

## Sources and licences

- [SLR41](https://openslr.org/41/), [SLR44](https://openslr.org/44/): CC BY-SA 4.0. Subsets of up to 30 utterances per speaker.
- [LibriVox Indonesia](https://huggingface.co/datasets/indonesian-nlp/librivox-indonesia): public domain, CC0.
- [SLR28](https://openslr.org/28/) room response and noise files: Apache 2.0.
- Models from the [sherpa-onnx release](https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-recongition-models): WeSpeaker
  CAM++_LM and ResNet34_LM, CC BY 4.0 (docs) or Apache-2.0 (model cards), keep the attribution; 3D-Speaker ERes2NetV2, weight
  licence not found, so it cannot be shipped as things stand.
- [Silero VAD](https://github.com/snakers4/silero-vad) v5 (installed) and v6: MIT.
- Downloads: about 1.3 GB.
