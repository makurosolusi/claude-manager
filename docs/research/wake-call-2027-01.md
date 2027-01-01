# A spoken call, "hai manager" (T-2760): what exists, and a trial with our own recogniser

2027-01-01. Plan: `docs/plans/wake-call-t2760.md`.

## Outcome
No extra wake-word engine. The speech detector and the recogniser that are already on this computer find the call in the first two seconds of speech, and did not take other speech for a call in the trial below.

## Trial
iMac M1, 8 GB, the app's own engine, 2 s of audio per check, match at the start of the words. Calls: 9 phrases ("hai manager", "ok manager", "halo manager" …) in 12 voices, made with our own voices and two macOS voices. **Synthetic voices: a real person in the room is the owner's own try.**

| Sound | Found | Wrong calls |
|---|---|---|
| 108 calls, quiet | 106 | |
| with noise, 10 / 5 / 0 dB | 98 / 93 / 78 | |
| same, with the hint "Hai manager. Oke manager." | 100 / 97 / 85 | |
| with other people talking, 10 / 5 dB | 102 / 94 | |
| 96 near misses ("hai Maya", "manajer itu …") | | 0 |
| 432 noises, tones, echoes | | 0 |
| 687 real Indonesian recordings (FLEURS id_id, CC-BY), first 2 s | | 0 |

- One check costs about 0.17 s of work; the engine holds about 125 MB.
- A manager's name in the hint bends other words towards it ("… suster Amel"). Names stay out of the hint; "hai Amel" was heard 12 of 12 times without it.
- False calls in a long run over every 2 s piece of those recordings (4,260 pieces, 2.32 hours of Indonesian speech): 0, at 190 ms a piece.

## Internet research
Confidence: H = read on the project or official page; M = one source, vendor benchmark or inference; L = weak.

## Verdict
The transcription fallback alone is better for the first version.
- No tool found publishes any accuracy, CPU or false-alarm number for Indonesian speech or for "hai manager". (M)
- The app already has VAD plus a recogniser at about 4x real time, so a 2 s clip costs about 0.5 s of one thread (derived from the brief, not measured).
- A spotter adds a second model and a threshold to tune, and can only lose real calls that the recogniser would have caught.
- Add a spotter first stage only if measurement shows that transcribing every speech onset costs too much (long meetings, TV).

Design notes (inference, not tested): keep a pre-roll buffer so "hai" is not cut; accept a short list of spellings (hai/hay/hi/hey/halo/hallo/ok/okay/oke + manager/manajer/menejer); require the call at the start of the utterance.

## Shortlist
| # | Option | Code / model licence | Size | Browser | Phrase and language | Accuracy (test) | Last release | Conf. |
|---|---|---|---|---|---|---|---|---|
|1|VAD + existing recogniser (recommended)|already in app (not re-checked)|no extra|already in app|text match, Indonesian|about 5% word errors (brief); wake accuracy: no number found|n/a|M|
|2|sherpa-onnx KWS, Zipformer gigaspeech 3.3M as first stage|code Apache-2.0; model Apache-2.0 per maintainer, training-data terms unsettled|int8 encoder 4.6 MB; directory 19 MB; WASM runtime size: no number found|WASM KWS exists; upstream demo bundles the Chinese model; Safari: not stated|free text, no training; English model only|86% recall, 0.025 FA/h (small model before finetune; open-commands positives, GigaSpeech test negatives, 40 h)|sherpa-onnx v2.0.4, 09 Dec 2026|M|
|3|Chrome on-device Web Speech (processLocally + phrases)|built into the browser, nothing shipped (proprietary engine)|no number found (project source)|processLocally Chrome 139+, phrases 142+; Safari: no|id-ID listed; phrases for id-ID with SODA: not verified|no number found|ships with Chrome|M|

Sources for 2:
- Open vocabulary: https://k2-fsa.github.io/sherpa/onnx/kws/index.html
- Models, sizes, examples: https://k2-fsa.github.io/sherpa/onnx/kws/pretrained_models/index.html
- Licence (maintainer, closed 2026-10-26): https://github.com/k2-fsa/sherpa-onnx/issues/3802
- Licence question again, training data open: https://github.com/k2-fsa/sherpa-onnx/issues/4235
- Accuracy: https://github.com/k2-fsa/icefall/pull/1428
- WASM demo assets: https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/master/wasm/kws/assets/README.md
- Release: https://github.com/k2-fsa/sherpa-onnx/releases
- Third-party browser wrapper (Apache-2.0, worker KWS, no release shown): https://github.com/shinohara-rin/sherpaw

Spelling for option 2 (proposal, untested): keyword lines "HI MANAGER" (for "hai"), "HEY MANAGER", "OK MANAGER", "OKAY MANAGER", "HALO MANAGER", converted to BPE pieces with `sherpa-onnx-cli text2token` and the model's `bpe.model`. The exact pieces were not generated. Each line may carry a boost (`:`) and threshold (`#`).

Sources for 3:
- https://raw.githubusercontent.com/mdn/browser-compat-data/main/api/SpeechRecognition.json
- https://chromium.googlesource.com/chromium/src/+/main/components/soda/constants.h (id-ID in the SODA table)
- https://raw.githubusercontent.com/WebAudio/web-speech-api/main/explainers/on-device-speech-recognition.md
- https://webaudio.github.io/web-speech-api/ (install() needs a user gesture when it downloads; "phrases-not-supported" error exists)

## Trained-model alternatives (not shortlisted)
- wakekit: Apache-2.0 code, feature models and heads (per its README), about 0.4 MB per head, onnxruntime-web single thread; Safari not stated; accuracy and release date: no number found. https://github.com/9zax/wakekit
- nanowakeword: code Apache-2.0; model registry licence not stated; CPU training possible, README recommends at least 10,000 positive clips and 3x negative audio; browser not stated; v3.0.0 2026-08-19. Vendor claim under one false positive per 16-28 h; LiveKit's benchmark gives it 49% recall at 0.5 FA/h. https://github.com/arcosoph/nanowakeword , https://pypi.org/project/nanowakeword/
- Whether an Indonesian voice matters for training: no number found. Record real owner clips for the test set in any case.

## Ruled out
- openWakeWord: pretrained models CC BY-NC-SA 4.0 (not usable), English only, code Apache-2.0, v0.6.0 2024-02-11. https://github.com/dscripka/openWakeWord (wakekit states the two feature models are Apache-2.0: conflict to resolve before reusing them).
- livekit-wakeword: Apache-2.0, v2.2.0 2026-12-16, about 7 MB, about 1 ms per 80 ms step, browser package; documented training needs a LiveKit Cloud project (breaks "no cloud/account"); model licence not stated. https://raw.githubusercontent.com/livekit/livekit-wakeword/main/README.md , https://pypi.org/project/livekit-wakeword/
- Picovoice Porcupine: account and AccessKey required, no Indonesian; free-tier limits: no number found. https://picovoice.ai/docs/quick-start/porcupine-web/ , https://picovoice.ai/docs/faq/porcupine/
- Vosk grammar mode: no Indonesian or Malay model. https://alphacephei.com/vosk/models
- microWakeWord: Apache-2.0 code and models, microcontroller-oriented tool, no browser support stated, training "not usable" without experimentation. https://github.com/OHF-Voice/micro-wake-word , https://github.com/esphome/micro-wake-word-models
- EfficientWord-Net: Apache-2.0 code, model licence not stated, about 88 MB, no accuracy number, release date not shown. https://github.com/Ant-Brain/EfficientWord-Net
- Mycroft Precise: Apache-2.0, designed for Linux, no browser support, release date not shown. https://github.com/MycroftAI/mycroft-precise

## False-alarm targets
| Source | Target or claim |
|---|---|
|openWakeWord https://github.com/dscripka/openWakeWord|under 0.5 false accepts/h and under 5% false rejects|
|Porcupine https://picovoice.ai/docs/faq/porcupine/|97%+ detection, under 1 false alarm per 10 h (vendor)|
|Apple https://machinelearning.apple.com/research/hey-siri|mentions rates as low as one per week; no achieved figure read|

Proposed acceptance for this app (my proposal): at most 0.5 FA/h and at most 5% false rejects on the owner's own recordings.

## How Apple and Google do it
- Apple: small always-on DNN, then a larger DNN; a lower second threshold for a few seconds so a repeat succeeds; speaker check from five enrolment phrases. https://machinelearning.apple.com/research/hey-siri
- Google (patent, first 100k characters read): coarse low-power stage on a DSP that favours false positives, more accurate software stage, then speaker identification. https://patents.google.com/patent/US10008207B2/en

## Not verified
- Safari behaviour of any WASM spotter; CPU cost of sherpa KWS in a browser (no number found).
- Newer 2026 projects seen only in search results, not opened: ViolaWake, Hey Buddy, wakeforge.
