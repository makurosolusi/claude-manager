# Sounds written as words, and the assistant hearing itself

Research note, 31 December 2026. Dates are page dates; "n.d." is undated, read today. **[S]** is search snippet only (low confidence). Confidence: H, M, L.

## 1. Invented words from non-speech

- [Hush-bench](https://huggingface.co/datasets/udgamlabs/hush-bench/raw/main/results/tables_full.md) (2026-11-08, M): Silero v6.2 in front cuts Whisper's invented words on 659 silence, noise and music clips from 58-99% to 1.7-1.8%. Music is what gets through (about 11 of 213).
- Same source (M): the recogniser matters. Without a detector, Parakeet v3 invents on 1.2% and Qwen3-ASR 0.6B on 1.5%. Some good models got worse behind it (Canary 0.2% to 1.8%). I saw no Indonesian results.
- [Projection paper](https://arxiv.org/html/2609.04561v1) (2026-09-03, M), Whisper large-v3 on sound effects: original 47.23%; tighter no-speech threshold 45.99%; phrase list 44.09%; detector in front 5.24%; decoder change 4.09%, but it rejects 1.4-2.9% of real speech.
- Disagreement: an [earlier paper](https://arxiv.org/abs/2501.11378) (2025-01-20, L) says phrase-list clean-up lowers word error rate; the 2026 figures show it barely reduces invention.
- [SAE steering](https://arxiv.org/abs/2606.07473) (2026-06-05, M): 72.63% to 14.11% (Whisper small), 86.88% to 27.33% (large-v3). Needs model internals.
- [Judge-based training](https://arxiv.org/html/2609.14455v1) (2026-09-13, M): far-field insertions 5.75% to 4.46%. Needs retraining.
- A measured check *behind* any recogniser, other than phrase lists: not found.

## 2. Speech or not speech

Table confidence M.

| Model | Licence | Size | Time per 1 s audio | ONNX | False alarms |
|---|---|---|---|---|---|
| Silero v6.3 ([2026-11-23](https://api.github.com/repos/snakers4/silero-vad/releases/tags/v6.3)) | [MIT](https://raw.githubusercontent.com/snakers4/silero-vad/master/LICENSE) | 2.2 MB | ~13 ms, Xeon, older version | [file](https://raw.githubusercontent.com/snakers4/silero-vad/v6.3/src/silero_vad/data/silero_vad.onnx) | "fewer", no figure |
| [TEN VAD](https://github.com/TEN-framework/ten-vad) (n.d.) | Apache-2.0 **plus restrictions** | 324 KB | 16 ms, M1 | [file](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/ten-vad.onnx) | 15.47% (rival's test) |
| [FireRedVAD](https://github.com/FireRedTeam/FireRedVAD), also speech/singing/music variant | Apache-2.0 | 2.2 MB | not found | [files](https://github.com/FireRedTeam/FireRedVAD/tree/main/pretrained_models/onnx_models) | 2.69% (own test) |
| [MarbleNet v2](https://huggingface.co/nvidia/Frame_VAD_Multilingual_MarbleNet_v2.0) | NVIDIA Open Model | 91.5K params | not found | export it | not found |
| CED-tiny / mini ([2024-04](https://api.github.com/repos/k2-fsa/sherpa-onnx/releases/tags/audio-tagging-models)) | Apache-2.0 (tiny) | 28.5 / 47.7 MB archive | mini ~14 ms **[S]** | [tiny](https://github.com/k2-fsa/sherpa-onnx/releases/download/audio-tagging-models/sherpa-onnx-ced-tiny-audio-tagging-2024-04-19.tar.bz2) | not found |
| Zipformer-small tagger (2024-04) | not found | 111 MB archive | not found | same release | not found |
| [YAMNet](https://github.com/tensorflow/models/tree/master/research/audioset/yamnet) | not found | 3.7M weights | not found | not found | not found |
| [EfficientAT mn04](https://github.com/fschmid56/EfficientAT) | MIT | 0.98M params | not found | not found | not found |

- Ringtones, alert tones, keyboard: false-alarm rates **not found** for any model.
- Disagreement: the [FireRed paper](https://arxiv.org/html/2603.10420v1) (2026-03-11, L, vendor) gives false alarms of Silero 9.41%, TEN 15.47%. An [independent noise test](https://arxiv.org/abs/2610.14607) (2026-10-14, M) puts TEN ahead (AUC 0.917); Silero came close only near its native 32 ms frame (0.63 at 20 ms).

## 3. Own voice in Chrome

- [Chrome 141](https://developer.chrome.com/blog/chrome-141-beta) (2025-09-04, H) added `echoCancellation: "all"` (all system playout) and `"remote-only"` (WebRTC peer audio); [intent to ship](https://www.mail-archive.com/blink-dev@chromium.org/msg14462.html) 2025-08-25. `true` leaves the choice to the browser.
- Chromium source (n.d., M): [Chrome-wide cancellation](https://chromium.googlesource.com/chromium/src/media/+/refs/heads/main/base/media_switches.cc), on by default, cancels all Chrome playback to one output device, so it is not per tab. [Built for](https://chromium.googlesource.com/chromium/src/media/+/refs/heads/main/media_options.gni) Windows, macOS, Linux.
- Possible correction (my inference): our WebRTC loopback may be unnecessary in desktop Chrome, and remaining echo may be leakage, not a missing reference. Test before removing.
- ["all" is granted](https://github.com/kizuna-ai-lab/sokuji/pull/614) on Windows 11 and macOS 26.6, not Linux (2026-10-09, M). No leakage measured.
- [On macOS](https://github.com/Arkazzae/Stellarr/pull/72) "all" needs System Audio Recording permission; without it the request succeeds, then the track ends and the mic is silent (2026-11-16, M).
- ["all" may mute the user for up to 1 s](https://issuetracker.google.com/issues/555796823) when playback starts **[S]**.
- Outside plain `true`: other apps; probably another output device (inference); OS-rendered speech such as `chrome.tts` **[S]**. `speechSynthesis`: not confirmed.

## 4. Comparing with what the page played

- [LocalVQE](https://github.com/localai-org/LocalVQE) (last commit [2026-12-16](https://api.github.com/repos/localai-org/LocalVQE/commits?per_page=1), M), Apache-2.0. Echo-only v1.4: 203K params, ~3 MB, ~82 ms per second on one Ryzen thread, echo reduction 14.6 dB. v1.2: 1.3M, ~270 ms, 45.7 dB, but also removes background sound. M1 times not found.
- [DTLN-aec for browsers](https://github.com/shiguredo/dtln-aec) (archived 2023-10-18, M): Apache-2.0 wrapper, separate model terms; no size or leakage figures.
- AEC3 in WebAssembly: [webrtcaec3.js](https://www.npmjs.com/~yahweasel) **[S]**, apparently old; leakage not found.
- Ready DeepVQE weights, or a ready correlation, fingerprint or coherence gate with published results: not found.

## 5. What voice agents do

- [LiveKit](https://github.com/livekit/agents/releases/tag/livekit-agents@1.5.0) (2026-03-19, M, vendor): interruption model, 86% precision, 100% recall at 500 ms overlap, rejects 51% of detector false positives. Hosted; [held off](https://docs.livekit.io/agents/logic/turns/adaptive-interruption-handling/) in the first second of agent speech (n.d.).
- [Krisp](https://krisp.ai/blog/voice-ai-turn-taking-interruption-prediction/) (2026-05-06, M, vendor): commercial, ~6M params, English only; on coughs, laughter and sneezes 4.5% false positives against 32% for detector-only.
- [Pipecat](https://docs.pipecat.ai/api-reference/server/utilities/turn-management/user-turn-strategies) (n.d., H): can require N words while the bot speaks; one when silent.
- [Vapi](https://docs.vapi.ai/customization/voice-pipeline-configuration) (n.d., H): interruption defaults 0 words, 0.2 s of voice, 1 s back-off.
- [ElevenLabs](https://elevenlabs.io/docs/changelog/2026/12/21) (2026-12-21, H): background-speech filter on by default for new agents; no figures.
- [OpenAI Realtime](https://developers.openai.com/api/docs/guides/realtime-vad) (n.d., H): raise the threshold in noise, or use semantic turn detection; no figures or echo advice there.
- [Gemini Live](https://aistudio.google.com/docs/live-api/capabilities) (n.d., M): tunable sensitivity and silence; echo behaviour not found.

## 6. An idea from bird monitoring

Require two different models to agree. [BirdNET-Go](https://github.com/tphakala/birdnet-go/issues/4621) (2026-10-16, M) logged a cooling fan as coyotes; repeat-confirmation could not help, because steady noise repeats in every window. It shipped a model-consensus filter in November. Carried over: send a turn only when the speech detector **and** a sound tagger call it speech. No before/after figures were published.

## What I would try first

1. **Silero v6.3 with 32 ms frames, threshold re-tuned.** Why: a model file swap. Largest risk: music and tones may still pass, and nobody says how many.
2. **While the page plays sound, plus a short tail, demand longer speech or two words; hold the rest visibly with one-click send.** Why: a timing rule from what the page already knows. Largest risk: a quick "stop" is delayed.
3. **CED-tiny on the host as second judge.** Why: it has classes for ringtones, music and coughs, and sherpa-onnx runs it. Largest risk: unmeasured here, so it could reject short real speech; score it first on recordings of our own dings and replies.
