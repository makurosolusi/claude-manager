# A voice that sounds like a person (T-2727)

Owner, 1 January 2027: the spoken replies are "very stiff, robotic, flat and dry". He sent three articles (text
engineering and parameters; persona, word choice and humour; spoken particles) and asked what can be used and improved.

Research: `docs/research/voice-livelier-supertonic-2027-01.md`, `docs/research/voice-livelier-engines-2027-01.md`.

## Where it comes from (measured on this Mac, files only)

| Cause | Measured |
| --- | --- |
| The engine runs at its lowest quality | 5 steps of the makers' 5 to 12. 8 steps: 2.5 dB less hiss above 4 kHz, predicted naturalness +0.45; 12 and 16 add nothing. |
| F2 is one of the weaker voices | Predicted naturalness F1 3.9, F3 3.9, F2 3.5 with the same settings. |
| Too fast | 5.8 syllables a second; people reading aloud (60 recordings): 4.8. English: 256 words a minute. |
| Every pause is the same | 0.26 s after every sentence, whatever its length or kind. |
| A sentence is cut at a comma in the second chunk | Two takes with two melodies inside one sentence. |
| The text is a written report | Labels, lists, dense numbers, official words. The voice reads that, word for word. The manager is only told "start with one short sentence", never "write as you would say it". |

Not a cause: the melody itself. Its spread (3.0 to 3.3 semitones) is not smaller than that of human readers (1.8 to 2.0).
Not a cause: clarity. Our own listening model writes back every variant equally well.

Predicted naturalness is UTMOS22 (1 to 5): a machine's guess, trained on English and Japanese. It ranks our own variants;
it is not a listener. The owner's ear decides.

| Variant (16 real sentences of the manager, the same random seed) | Score |
| --- | --- |
| Today | 2.84 |
| 8 steps | 3.31 |
| 8 steps, 70 % F2 + 30 % F1, speed 0.95 | 3.74 |
| The same with 6 steps | 3.62 |
| The same with the uncompressed vocoder (+75 MB download, more memory) | 3.92 |

Mixing 30 % of F1 (or M1) into each of the other voices raised all eight (by 0.05 to 0.31). The mixed F2 is still F2: voice
print likeness 0.80, where F2 against itself gives 0.84 and F1 0.35.

## What the articles offer

| Advice | Here |
| --- | --- |
| Write for the ear: spoken words, short and long in turn, particles as seasoning, rare dry humour | Take. The manager writes it itself: no second AI step, so no wait, no cost and no changed facts. |
| Question mark, ellipsis | Work: a question ends 3 semitones higher than a statement, "..." makes a pause of about 0.4 s. |
| Capitals, dashes, semicolons | No effect in this engine. Not taught. |
| Particles | "Oh, gitu ya", "eh, sebentar", "nah", "ah, ya sudahlah", "sih", "kok", "tar ya", "hemm," are said well and survive the cut of silence. One word alone ("Oke.") is at times said twice, so it is joined to what follows. |
| Slower, varied pauses | Take, derived from the sentence (kind and length), not from chance. |
| Temperature, style prompts, reference audio | This engine has none. |
| Laugh and breath tags | The engine knows them, weak in Indonesian; the second article itself advises against them. |
| Equaliser, room tone, reverb | No: hides little, colours every loudspeaker differently. |
| Spelling out numbers, abbreviations | Was already there (`speech.words.ts`). |

## Two layers

1. **How the manager talks** (`VOICE_FIRST_LINE`, `hook.context.ts`): told only on an owner message while spoken replies are on.
2. **How text becomes sound** (`voice.chunks.ts`, `local.tts.ts`): cuts, pauses, tempo, quality, voice. Knows nothing of style.

## Decisions

- **Steps follow the listener.** While he waits for the first sound: 6. While earlier sound still plays long enough to make
  the next piece at full quality: 8. The engine learns its own pace, so a slow computer stays at 6 and never stutters.
- **Speed** 0.95. **One sentence a piece**; a sentence under 30 characters joins its neighbour.
- **Rest after a piece**: full stop 0.36 s plus up to 0.16 s with its length; question 0.55 s plus the same; "..." 0.55 s;
  colon 0.33 s; comma 0.25 s; else 0.12 s.
- **Voices** F2 to F5 and M2 to M5 carry 30 % of F1 or M1; made when the voice loads, nothing to download, names unchanged.
- **Second chunk** ends inside a sentence only when that sentence is longer than 110 characters.
- Not now: the uncompressed vocoder (+0.15 for four times that file's download). It is the next step if his ear asks for more;
  after that a larger engine (ZONOS3-Mini, local) as its own trial.

## Done when

- The 16 sentences through the app's own code score 3.6 or more, and every word is still written back.
- First sound of a 48-character sentence comes at most 0.35 s later than today.
- The owner has compared "now" and "new" by ear.
