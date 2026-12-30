# Natural reading of Indonesian text by a local voice (2026-12-31)

## What fits us

1. **Keep Supertonic 3 (`id`). Turn text into plain Indonesian words in our own TypeScript step, before sherpa-onnx.**
2. Order: shortcuts and abbreviations; money, dates, times, percent, units; then numbers (`n2words`, id-ID, MIT).
3. Read decimals ourselves (`3,14` = "tiga koma satu empat"); leave no digits, `/`, `+` or `@` behind.
4. English: respell only words the owner hears wrong, from a small list (`release` -> "rilis"). Unproven: compare by ear.
5. Test with the owner's examples and the `tts-id-bench` sentences (MIT).
6. Proven: words instead of digits (CER 8.2% -> 0.8%, one small test, another normalizer). Not proven: our rules.

**Second best:** `@revolab/revonorm` (WASM, MIT) for numbers, money, dates and times, plus our list for units,
shortcuts and English. Ready today, but its rules are not ours and its effect on Supertonic is not measured.

Confidence: H = read in source code or registry; M = one author's page or test; L = inference or untested.
`[Sn]` points to the source list; every source was accessed 2026-12-31.

## 1. Supertonic 3

| Finding | Conf. | Source |
|---|---|---|
| README claims complex text is read "without requiring pre-processing". | M | S1 |
| Contradicted: users report bad numbers, amounts, times (#181 title; #185, open, 2026-06-14). | M | S3, S4 |
| Test on M2, `id`: CER 8.2% raw, currency 27.1%, units 14.8%, date/time 13.9%; code switching 0.7%. | M | S7 |
| Its Python helper converts no numbers: Unicode cleanup, symbol replacement, `<lang>` wrap. | H | S2 |
| sherpa-onnx does the same and applies no rule FST or normalizer for Supertonic. | H | S8, S9 |
| sherpa-onnx turns `/ \| [ ] # _` into spaces, `@` into " at ", expands `e.g.,` and `i.e.,` into English. | H | S9 |
| It drops code points above U+FFFF and U+2600-27BF, and appends "." if no end mark. | H | S9 |
| One language per call, from 31 codes plus `na` (model guesses). Chunks of 300 characters. | H | S2, S8 |
| Inline `<en>..</en>` cannot pass: `/` becomes a space before the outer tag is added. | H | S9 |
| Whether the model itself supports tags inside a sentence: **not confirmed** (no documentation found). | - | S1, S2, S6 |
| No phoneme input and no stress syntax (maintainer, 2026-05-18). | H | S2, S5 |
| Spelling changes pronunciation: a user fixed English "retry" with "re-try" (#151, 2026-05-21). | M | S6 |
| Upstream repository archived 2026-09-09: expect no fixes. | H | S1, S6 |

Per language: only English `e.g.`/`i.e.` expansion exists in the code; there is nothing for Indonesian (H, S2, S9).
The sherpa-onnx code was read on `master`; the version the app ships was not checked.

## 2. Indonesian text normalisation

| Library | Indonesian | Licence | Language | Latest release | Source |
|---|---|---|---|---|---|
| zyphra-textnorm | Yes, `src/lang/id` seen | MIT, Apache-2.0, Unicode-3.0 | Rust, Python, C; no JS | 0.4.3, 2026-12-21 | S10, S11 |
| revonorm | Yes, `normalize_id.rs` seen | MIT | Rust; npm WASM | npm 1.1.4, 2026-09-02 | S12, S13 |
| n2words (numbers only) | Yes, `src/id-ID.js` seen | MIT | JavaScript | 6.5.0; date not confirmed | S14 |
| terbilang (numbers only) | By description; source not read | MIT | JavaScript | 0.0.3, 2014-05-15 | S15 |
| NeMo text processing | **No** (no `id` folder) | Apache-2.0 | Python | 1.2.0, 2026-06-05 | S16 |
| WeTextProcessing | **No** (not listed) | Apache-2.0 | Python, C++ runtime | 1.3.1, 2026-12-25 | S17 |
| teksnormalisasi | Claimed; content not seen | none stated: do not use | - | not confirmed | S18 |
| sherpa-onnx `rule_fsts` | Not used by Supertonic | - | C++ | - | S8 |

- zyphra: the only one tested with Supertonic 3 (8.2% -> 0.8% CER, 28 sentences, one person) (M, S7).
  Its unit table has `Mbps` but no `Mbit` (H, S19). It has no JS package, so it is not a "today" option (L).
- revonorm, from `normalize_id.rs`: handles `Rp1.250.000`, `3,5`, `08.30`, percent, dates. No rules seen there for
  units, `Mbit/s`, `+` shortcuts, URLs, acronyms or English. Plain numbers over 4 digits are read digit by digit;
  `M` after an amount means miliar (M, S13; other files not read).
- n2words reads the decimal part as one number (3.14 = "tiga koma empat belas"), hence rule 3 above (M, S14).
- No library seen covers keyboard shortcuts. Abbreviations read letter by letter (KTP, BRI) and chat shorthand
  stayed wrong after normalisation (M, S7).

## 3. English words inside Indonesian text

| Approach | Works with a letters-only voice? | Conf. | Source |
|---|---|---|---|
| Language tag per word | No through sherpa-onnx (see 1). | H | S9 |
| Per-word language detector (BERT) + G2P | Proven on STEN-TTS with phonemes (2024); not usable as is. | M | S20 |
| G2P lexicon (espeak-ng has `id`, GPL-3; CMUdict; misaki) | No: Supertonic takes no phonemes. | H | S5, S21 |
| Respell in the reader's own spelling | Yes. Evidence is from other voices and languages. | L | S22, S23 |
| Small respelling (hyphen) | Yes, one user report on Supertonic, in English. | M | S6 |

- Praxy (Indic voice): respelling English words in native script cut LLM-judged WER by 64-82%, n=10 per language.
  The rewriter there is a cloud LLM, so only the idea carries over (M, S22).
- Libra-TTS user: "token" failed 4 of 4 times; Japanese phonetic spelling fixed it (M, S23).
- A list beats a detector here: it is instant, predictable and fixable word by word (L, my judgement).
- Supertonic already scored 0.7% on code switching with no rewrite (M, S7). Do not respell every English word.
- CER measures whether words are understood, not whether they sound natural.

Candidates to compare by ear (**my proposals, untested**): `release` rilis, `dashboard` dasbor,
`browser` brauser, `Control+Option+K` "kontrol, opsyen, ka", `8 Mbit/s` "delapan megabit per detik",
`pukul 08.30` "pukul delapan lewat tiga puluh menit", `Rp1.250.000` "satu juta dua ratus lima puluh ribu rupiah".

## 4. One small model for the whole job

**None found** that knows Indonesian, speaks out numbers and fits 50 ms on an M1.
Closest: `tssandor/indonesian-text-normalizer` (Apache-2.0, int8 160 MiB, p50 about 23 ms on Apple Silicon, chip
not confirmed). It fixes chat slang and deliberately keeps amounts, dates and units as written (M, S24).

## 5. Other local voices with Indonesian (2026)

| Voice | Licence | Size | Speed (not on M1) | Mixed text | Source |
|---|---|---|---|---|---|
| ZONOS3-Mini (Nov 2026) | Apache-2.0 | 800M total, 100M active | about 4x real time, M2 | code-switch CER 0.0% | S25, S7 |
| Libra-TTS (date not confirmed) | Apache-2.0 | 0.3B; MLX 988 MB | 2.4x, Mac CPU ONNX | within a sentence: not confirmed | S26, S23 |
| ArboTTS v3 (Dec; year from "(c) 2026") | Apache-2.0 weights (v3) | 61 MB | 29x, 4 CPU threads (author) | claims ID-EN; not tested by others | S27, S28 |
| Pocket TTS Indonesian (Sep 2026) | CC-BY-4.0 | 438 MB | 2.23x, CPU | Indonesian only; digits unreadable | S29 |

- **None is proven clearly better. Stay with Supertonic 3.** ZONOS3-Mini is the closest: it beat Supertonic on raw
  text (1.8% vs 8.2% CER), but after normalisation Supertonic was level (0.8% vs 0.9%) (M, S7).
- No sherpa-onnx path or first-audio time on an M1 was confirmed for any of the four.
- ArboTTS is small and fast enough to try later. Its own normalizer lists Rupiah, times and tech loanwords (S27).

## Edge cases for the build

Empty or symbol-only text (skip speech); phone and ID numbers (digit by digit); versions such as `2.1.156`; `.` as
thousands mark vs `.` in `08.30`; `M` as miliar, metre or "M1"; URLs, paths and code; running the step twice must
change nothing; very long input must stay under 50 ms (speed of our rules is **not measured**).

## Sources

- S1 https://github.com/supertone-inc/supertonic ; model card https://huggingface.co/Supertone/supertonic-3
- S2 https://raw.githubusercontent.com/supertone-inc/supertonic/main/py/helper.py
- S3 https://github.com/supertone-inc/supertonic/issues?q=is%3Aissue+number
- S4 https://github.com/supertone-inc/supertonic/issues/185
- S5 https://github.com/supertone-inc/supertonic/issues/132
- S6 https://github.com/supertone-inc/supertonic/issues/151
- S7 https://github.com/rmaw22/tts-id-bench
- S8 https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/master/sherpa-onnx/csrc/offline-tts-supertonic-impl.cc
- S9 https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/master/sherpa-onnx/csrc/offline-tts-supertonic-unicode-processor.cc
- S10 https://github.com/Zyphra/zyphra-textnorm/tree/main/src/lang/id
- S11 https://pypi.org/pypi/zyphra-textnorm/json ; https://github.com/Zyphra/zyphra-textnorm
- S12 https://registry.npmjs.org/@revolab/revonorm
- S13 https://raw.githubusercontent.com/Revolab-Sdn-Bhd/revo-norm/main/revonorm-core/src/normalize_id.rs
- S14 https://raw.githubusercontent.com/forzagreen/n2words/main/src/id-ID.js ; https://registry.npmjs.org/n2words/latest
- S15 https://registry.npmjs.org/terbilang
- S16 https://github.com/NVIDIA/NeMo-text-processing/tree/main/nemo_text_processing/text_normalization ; https://pypi.org/pypi/nemo_text_processing/json
- S17 https://github.com/wenet-e2e/WeTextProcessing ; https://pypi.org/pypi/WeTextProcessing/json
- S18 https://github.com/junaedifahmi/teksnormalisasi
- S19 https://raw.githubusercontent.com/Zyphra/zyphra-textnorm/main/data/id/measure/measurements.tsv
- S20 https://arxiv.org/abs/2412.19043 (2024-12-26)
- S21 https://github.com/espeak-ng/espeak-ng ; https://github.com/espeak-ng/espeak-ng/blob/master/docs/languages.md
- S22 https://arxiv.org/html/2604.25441v1
- S23 https://note.com/hacklog_stealth/n/n72a638b8df79?hl=en
- S24 https://huggingface.co/tssandor/indonesian-text-normalizer
- S25 https://huggingface.co/Zyphra/ZONOS3-Mini
- S26 https://huggingface.co/Ekam/Libra-TTS
- S27 https://github.com/ARBO-TEAM/arboTTS
- S28 https://github.com/ARBO-TEAM/arboTTS/releases
- S29 https://huggingface.co/anak10thn/pocket-tts-indonesian
