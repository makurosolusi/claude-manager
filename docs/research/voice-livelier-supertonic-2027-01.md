## What to try first

1. Raise steps from 5 to 8, then compare 10 and 12. Makers call 5 "low" and default to 8. [H](https://pypi.org/project/supertonic/)
2. Keep the int8 set but swap in the fp32 `vocoder.onnx` (101 MB). One user heard less metallic sound. [M](https://github.com/Flavioce1/borduro/pull/41)
3. Cut pieces only at sentence ends and allow up to 300 characters: a piece with no end mark gets a "." added. [L, from code](https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v2.0.4/sherpa-onnx/csrc/offline-tts-supertonic-unicode-processor.cc)
4. Play one Indonesian paragraph with all 10 voices (sid 0-9), then speed 1.0 and 0.95 on the best one. [L](https://raw.githubusercontent.com/supertone-inc/supertonic/main/py/README.md)
5. Later: average two voice JSON files and rebuild `voice.bin`. Skip expression tags for Indonesian. [L](https://huggingface.co/Supertone/supertonic-3/discussions/6)

Accessed 2027-01-01. H = read in code, model card or paper (for makers' docs too). M = one user's report. L = inference.
Nothing here was run or heard by us. Pages were read through a fetch tool that condenses text; re-check code lines before patching.

Status of the makers' project: the GitHub repository is archived, "Development and support have ended". [H](https://raw.githubusercontent.com/supertone-inc/supertonic/main/README.md)

## 1. Steps

| Steps | What is known | Mark and source |
|---|---|---|
| 5 | "Quality: 5 (low) to 12 (high), default 8" | [H](https://pypi.org/project/supertonic/) |
| 8 | Default of the makers' example script | [H](https://raw.githubusercontent.com/supertone-inc/supertonic/main/py/example_onnx.py) |
| 10 | Makers' example for higher quality: "Use 10 denoising steps instead of the default 8" | [H](https://raw.githubusercontent.com/supertone-inc/supertonic/main/py/README.md) |
| 12 | Top of the makers' stated range. One user renders Indonesian at 12 offline (slow on a 4-core server) | [M](https://github.com/Orlinkzz/local-voice-tts) |
| 16, 32 | Version 3: 16 against 32 did not fix abrupt sentence endings. Nothing on liveliness | [M](https://huggingface.co/Supertone/supertonic-3/discussions/32) |
| Cost | fp32, 2 threads, another machine: 4 steps 0.73 s, 5 steps 0.85 s, 8 steps 1.29 s | [M](https://github.com/theboyjones-oss/booktalk/releases/tag/probe-st-3) |

Supertonic **1** only (paper, English), NOT version 3. [H](https://arxiv.org/html/2503.23108)

| Steps | 4 | 8 | 16 | 32 | 64 | 128 |
|---|---|---|---|---|---|---|
| NISQA (naturalness, higher is better) | 2.62 | 3.92 | 3.99 | 4.03 | 4.06 | 4.07 |
| WER % | 11.43 | 2.82 | 2.68 | 2.64 | 2.71 | 2.69 |

Not found: any listening test of 5/8/10/12/16 on version 3 (looked: model card, READMEs, HF discussions, first page of GitHub issues, web search).

## 2. Expression tags

- Yes, version 3 has them. The card names `<laugh>`, `<breath>`, `<sigh>`. [H](https://huggingface.co/Supertone/supertonic-3) It says 10 exist; the other 7 are not published by the makers. [H](https://pypi.org/project/supertonic/)
- One user's test (English, voice F1) tried `<sad> <cough> <surprise> <scream> <throatclear> <angry> <yawn>` too: scream and throatclear were read aloud, angry and yawn mostly ignored. [M](https://huggingface.co/Supertone/supertonic-3/discussions/6)
- Indonesian: weak. Maintainer: "Tags tend to work better in Korean, English, and Japanese", and may be ignored; start or end of the sentence works better. [M, maintainer](https://huggingface.co/Supertone/supertonic-3/discussions/6)
- sherpa-onnx 2.0.4 lets them through: yes. The replacement table has no entry for `<` or `>`, and the text processor itself uses them: [H](https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v2.0.4/sherpa-onnx/csrc/offline-tts-supertonic-unicode-processor.cc)
  `result = "<" + lang + ">" + result + "</" + lang + ">";`
- Same file: a text ending in `>` counts as ended (`last_char == '>'`), so no period is added after a final tag. `/` becomes a space, so a typed closing tag `</x>` would be broken. [H](https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v2.0.4/sherpa-onnx/csrc/offline-tts-supertonic-unicode-processor.cc)

## 3. Voice styles

- The version 3 repository holds exactly 10: F1-F5, M1-M5. [H](https://huggingface.co/Supertone/supertonic-3/tree/main/voice_styles)
- Voice Builder (the makers' custom voices) "will no longer be accessible after August 31, 2026". [H](https://raw.githubusercontent.com/supertone-inc/supertonic/main/README.md) The model card still advertises it (conflict). [H](https://huggingface.co/Supertone/supertonic-3)
- Community files: `supertonic-voices` offers free version 3 JSON voices with previews; licence and origin not shown on the page. [M](https://gitlab.com/superclonica/supertonic-voices) Check consent and origin before use.
- Mixing: a third-party tool blends styles with random weights that sum to 1 and saves a new JSON; version 3 support not stated. [M](https://github.com/Topping1/Supertonic-Voice-Mixer) A fixed 50/50 average of `style_ttl` and `style_dp` should work the same way. [L](https://github.com/Topping1/Supertonic-Voice-Mixer)
- Indonesian style files: not found (looked: HF repository, web search in English and Indonesian). Where the 10 presets came from is asked and unanswered. [M](https://huggingface.co/Supertone/supertonic-3/discussions/38)
- Licence: BigScience Open RAIL-M; outputs are not claimed by Supertone; impersonating people without consent is prohibited. [H](https://huggingface.co/Supertone/supertonic-3/raw/main/LICENSE) Sample code is MIT. [H](https://huggingface.co/Supertone/supertonic-3)

How to add a voice to `voice.bin`:
- `scripts/supertonic/generate_voices_bin.py <json_dir> <out voice.bin>` takes `sorted(input_dir.glob("*.json"))`, and writes the two dimension headers, then all `style_ttl`, then all `style_dp`. [H](https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/master/scripts/supertonic/generate_voices_bin.py)
- So: put the 10 preset JSON files plus the new one in one folder, run the script, pass the new `sid`. Name it to sort after `M5` (e.g. `Z1.json`) so existing ids stay; F2 is sid 1, the new one sid 10. [L](https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/master/scripts/supertonic/generate_voices_bin.py)

## 4. Parameters

| Name (sherpa-onnx `extra`) | Default | Effect | Mark and source |
|---|---|---|---|
| `num_steps` | 5 | Denoising steps | [H](https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v2.0.4/sherpa-onnx/csrc/offline-tts-supertonic-impl.cc) |
| `speed` | 1.05 | `dur /= speed;` scales predicted duration | [H](https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v2.0.4/sherpa-onnx/csrc/offline-tts-supertonic-impl.cc) |
| `speed` range | - | Makers recommend 0.9-1.5 | [H](https://raw.githubusercontent.com/supertone-inc/supertonic/main/py/README.md) |
| `seed` | -1 (random) | Fixed seed repeats a take; random takes differ | [H](https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v2.0.4/sherpa-onnx/csrc/offline-tts-supertonic-impl.cc) |
| `max_len` | 300 (`ko`, `ja`: 120) | Internal chunk length, applies to `id` as 300 | [H](https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v2.0.4/sherpa-onnx/csrc/offline-tts-supertonic-impl.cc) |
| `silence_duration` | 0.3 s | Only between internal chunks, so unused with our 160-character pieces | [L, from code](https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v2.0.4/sherpa-onnx/csrc/offline-tts-supertonic-impl.cc) |
| Noise scale / temperature | none | Fixed `NormalDataGenerator gen(0, 1, seed);`; changing it needs a patch | [H](https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v2.0.4/sherpa-onnx/csrc/offline-tts-supertonic-impl.cc) |
| Noise in makers' code | none | Plain `np.random.randn`, no scale | [H](https://raw.githubusercontent.com/supertone-inc/supertonic/main/py/helper.py) |
| Guidance (CFG) | not exposed | No such option in sherpa-onnx; probably baked into the model | [L](https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v2.0.4/sherpa-onnx/csrc/offline-tts-supertonic-impl.cc) |

`silence_scale`: not read in the Supertonic implementation file. [H](https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v2.0.4/sherpa-onnx/csrc/offline-tts-supertonic-impl.cc)
Related: abrupt sentence endings in one user's 144 takes per voice: F1 28%, F2 9%, M1 3%; also with fp32 and sherpa-onnx. [M](https://huggingface.co/Supertone/supertonic-3/discussions/32) Our silence trimming is worth checking against this. [L](https://huggingface.co/Supertone/supertonic-3/discussions/32)

## 5. int8 against fp32

| File | int8 (ours) | fp32 |
|---|---|---|
| vector_estimator | 78.4 MB | 257 MB |
| vocoder | 26 MB | 101 MB |
| text_encoder | 36.4 MB | 36.4 MB |
| duration_predictor | 3.7 MB | 3.7 MB |

Sizes: [H, int8](https://huggingface.co/csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11/tree/main), [H, fp32](https://huggingface.co/Supertone/supertonic-3/tree/main/onnx). So only two of the four models are actually smaller.

- Sound: int8 vocoder "sounded more metallic in a side-by-side listening test"; fp32 vocoder, vector estimator left int8, was merged into a sherpa-onnx app. [M](https://github.com/Flavioce1/borduro/pull/41)
- Speed: real-time factor 0.10 both ways on Apple Silicon (chip not named). [M](https://github.com/Flavioce1/borduro/pull/41) Extra memory on an 8 GB M1 should be small (file is 75 MB larger). [L](https://huggingface.co/Supertone/supertonic-3/tree/main/onnx)
- A different int8 export keeps the vocoder fp32 because quantizing it gave noise (87% character error): int8 damage depends on the method. [M](https://huggingface.co/robbiemed/supertonic-3-int8)
- fp32 vector estimator against int8, by ear: not found (looked: web search, the pull request, model cards above).

## 6. Punctuation and capitals

- Em dash and en dash are turned into "-" before the model sees them, so "—" is no stronger than a hyphen. [H](https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v2.0.4/sherpa-onnx/csrc/offline-tts-supertonic-unicode-processor.cc)
- A text without end punctuation gets "." appended. [H](https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v2.0.4/sherpa-onnx/csrc/offline-tts-supertonic-unicode-processor.cc) A piece cut mid-sentence therefore probably falls like a finished sentence. [L](https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v2.0.4/sherpa-onnx/csrc/offline-tts-supertonic-unicode-processor.cc)
- Effect of "...", "!", "?", commas or capitals on version 3: not found (looked: model card, READMEs, HF discussion list, discussions 24 and 32, web search). Discussion 32 only says punctuation changes did not fix abrupt endings. [M](https://huggingface.co/Supertone/supertonic-3/discussions/32)
