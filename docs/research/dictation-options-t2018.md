# Dictation options for claude-manager (T-2018)

Accessed 2026-12-27. Public pages only; nothing was installed or downloaded, so **nothing here was tested**.
Target: live words, Indonesian mixed with English programming terms, free or nearly free, no user setup.
Target Mac: M1, 8 GB, macOS 15.6.

## Answer

- **No candidate was shown to meet all four needs.** Good live cloud options need a new API key. Local options have no proven live Indonesian on an M1.
- **The benchmark:** [Claude Code dictation](https://code.claude.com/docs/en/voice-dictation) lists Indonesian, shows live words, is tuned for coding terms and does not count against usage limits. It streams audio to Anthropic and needs a Claude.ai login. That page documents no access for other apps. No error rate published there.

## Ranking

This Mac:

1. **Soniox real-time**: the only live option read here with both a published Indonesian number and an explicit claim of mid-sentence Indonesian/English switching (both vendor claims), at about $0.12/hour. Confidence: **medium-low**.
2. **Gemini Transcribe Live 1**: free tier, `id-ID` listed, automatic code-switching and up to 1,000 custom terms; Indonesian quality not measured, and free-tier data is used to improve Google products. Confidence: **high** for the features, **low** for quality.
3. **Qwen3-ASR 0.6B on MLX** (private, offline): 0.75 GB with 7.9% WER on a small community test; live use on an M1 is unproven. Confidence: **low**.

Phones and Linux, top 1: **Soniox**, because the device only captures the microphone and the server hands out a [temporary key](https://docs.soniox.com/guides/authentication/temporary-api-keys). Confidence: **medium-low**. If it must cost nothing, use Gemini Live instead.

Integration consequence (my inference): keep today's path (browser SpeechRecognition plus Whisper clip) as the no-setup default, and add a live provider that turns on when its key exists.

## Table

"Not found" means I did not see it, not that it does not exist. "NM" = Indonesian listed, quality not measured. M1 speed: **not found for any candidate**.

| Candidate (type, license) | Indonesian (error rate) | Live words | Size / memory | Price | Call from Bun | Release / version |
|---|---|---|---|---|---|---|
| [Soniox stt-rt-v6](https://soniox.com/speech-to-text/indonesian) (cloud) | 8.9% WER, vendor claim, 2025 study ([compare](https://soniox.com/compare/soniox-vs-azure/indonesian)) | yes | none local | $0.12/h ([pricing](https://soniox.com/pricing)); free credit not found | temp key, then WebSocket | date not found |
| [Gemini Transcribe Live 1](https://aistudio.google.com/docs/live-api/live-transcribe) (cloud) | NM (`id-ID`) | yes, 10 min sessions | none local | free tier; paid ~$0.38/h ([pricing](https://aistudio.google.com/docs/pricing)) | ephemeral token, then WebSocket | 2026-12-10 (secondary) |
| [ElevenLabs Scribe realtime](https://elevenlabs.io/pricing/api) (cloud) | Indonesian support not found on pages read | yes | none local | $0.22/h; free 2.5 h realtime (period not stated) | WebSocket | date not found |
| [Deepgram Nova-3 `id` / Flux multi v1.5](https://developers.deepgram.com/docs/models-languages-overview) (cloud) | NM; Nova-3 `multi` entries seen list no `id`, so mixing is doubtful there; Flux v1.5 lists `id` | yes | none local | third party: $0.0058-0.0092/min (~$0.35-0.55/h), $200 credit ([source](https://flexprice.io/pricing-index/deepgram)); Flux price not found | WebSocket | date not found |
| [Speechmatics](https://www.speechmatics.com/speech-to-text/indonesian) (cloud) | NM | yes | none local | $100 credit, 12 months (search excerpt); paid ~$0.24-0.30/h (third party) | WebSocket | date not found |
| [Voxtral Realtime 3](https://docs.mistral.ai/studio/audio/speech-to-text/transcribe-in-realtime) (cloud; open weights not found) | batch lists `id` ([list](https://docs.mistral.ai/llms/studio/audio/specs-and-limits/languages/llms.txt)); realtime list not found | yes | not found | realtime price not found | WebSocket | [2026-12-01](https://mistral.ai/news/voxtral-transcribe-3-tech-deep-dive/) (post date) |
| [OpenAI GPT Live Transcribe](https://costgoat.com/pricing/openai-transcription) (cloud) | Indonesian support not found | yes | none local | $0.017/min (~$1.02/h), third party | WebSocket | date not found |
| [AssemblyAI streaming](https://www.assemblyai.com/blog/introducing-universal-streaming) (cloud) | Indonesian support not found | yes | none local | ~$0.15-0.45/h, third party, conflicting | WebSocket | date not found |
| [Groq Whisper v3 turbo](https://console.groq.com/docs/rate-limits) (cloud) | NM | no, clips | none local | $0.04/h (third party); listed base limits 10 req/min, 100/day, 7,200 audio s/day | OpenAI-compatible (works today) | n/a |
| [Qwen3-ASR 0.6B / 1.7B MLX](https://huggingface.co/riskihajar/Qwen3-ASR-0.6B-MLX-5bit) (local, Apache-2.0) | 7.9% / 4.0% WER, FLEURS id, 100 sentences, community, M4, 5-bit | model streams; Mac live Indonesian not found | 0.75 / 1.7 GB download; peak RAM not found | free | [MLX Python sidecar](https://github.com/moona3k/mlx-qwen3-asr/) | card dated 2026-10-20 |
| [Whisper large-v3-turbo](https://huggingface.co/riskihajar/Qwen3-ASR-0.6B-MLX-5bit) via [whisper.cpp](https://github.com/ggml-org/whisper.cpp/releases/latest) (local, open) | 6.2% WER, same community test | not natively; chunked | 1.6 GB; GPU ~1.5-2.5 GB (third party) | free | local server or CLI | v1.9.6, Nov 23 (year not shown) |
| [Argmax OSS / WhisperKit](https://github.com/argmaxinc/argmax-oss-swift) (local, MIT) | runs Whisper; NM for this build | SSE output; live WebSocket is in the Pro server | model dependent | free (Pro price not found) | OpenAI-compatible `/v1/audio/transcriptions` | date not found |
| [FluidAudio](https://github.com/FluidInference/FluidAudio) (local runtime; license not checked) | only through Qwen3 ([notes](https://github.com/FluidInference/fluidaudio-rs/blob/main/QWEN3_IMPLEMENTATION.md)); NM | Qwen3 streaming API | not found | free | needs a Swift helper | date not found |
| [Apple DictationTranscriber](https://github.com/pingdotgg/t3code/discussions/53487) (macOS 26) | NM; `id-ID` listed (community). SpeechTranscriber: no `id-ID` (same link) | yes | system managed | free | Swift helper | **not on macOS 15.6** |
| [Apple SFSpeechRecognizer](https://developer.apple.com/documentation/speech/sfspeechrecognizer) (macOS 15) | `id-ID` in a [community list](https://gist.github.com/bilawal-liaqat/03e3cefa255dca43ea4ae45f527b6ada); on-device for `id-ID` not found | yes | system managed | free | Swift helper, permission prompt | n/a |
| [Chrome Web Speech on-device](https://github.com/WebAudio/web-speech-api/blob/main/explainers/on-device-speech-recognition.md) | `id-ID` language pack not found | yes | pack ~60 MB (community) | free | in page: `available()`, `install()` | Chrome 138/139 (2025) |
| transformers.js / WebGPU Whisper (browser) | not checked (time cap), no link | not checked | not checked | not checked | in page | not checked |
| [Handy](https://github.com/cjpais/Handy) (app, MIT; name and logo excluded) | via Whisper; NM | not found | 0.5-1.6 GB models | free | CLI toggles recording only; pastes into focused app; no API found | v0.10.3, Dec 7 (year not shown) |
| [OpenWhispr](https://github.com/OpenWhispr/openwhispr) (app, MIT) | via Whisper; NM | not found | model dependent | free; API/MCP under paid cloud | local API/CLI not found | date not found |
| [VoiceInk](https://github.com/Beingpax/VoiceInk) (app, GPL-3.0) | via Whisper; NM | not found | model dependent | price not checked | CLI/API not found | date not found |
| [Parakeet TDT v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) | **no Indonesian** | | | | | |
| [Nemotron 3.5 ASR streaming](https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b) (2026-06-04) | **no Indonesian** | | | | | |
| [Moonshine](https://github.com/moonshine-ai/moonshine) | **no Indonesian** | | | | | |
| [Kyutai STT](https://kyutai.org/stt) | **no Indonesian** | | | | | |
| [Voxtral Transcribe 2](https://mistral.ai/news/voxtral-transcribe-2/) (2026-02-04) | **no Indonesian** (search excerpt) | | | | | |

## Notes

- **Error rates do not compare across rows.** Soniox used YouTube audio; the Qwen/Whisper test used 100 read sentences. Neither is stated to contain programming terms mixed into Indonesian.
- **Conflict:** Soniox's Indonesian page gives no error figure; the 8.9% comes from its comparison page, seen only as a search excerpt.
- **Groq:** the official table (developer-plan base limits) matches two blogs reporting a mid-December 2026 free-tier cut; older pages show much higher limits.
- **sherpa-onnx** is a runtime (used by OpenWhispr); no Indonesian streaming model for it was searched for.
- **Not checked:** Google Cloud Speech (Chirp), OpenRouter live transcription, ElevenLabs' language list.
- A [fine-tuned Whisper turbo](https://huggingface.co/TheStageAI/thewhisper-large-v3-turbo) reports 3.06 WER on Indonesian FLEURS (vendor claim, search excerpt).

## Try with real Indonesian speech before choosing

1. The same 20-30 recorded sentences through Soniox, Gemini Live, Qwen3-ASR 0.6B, Whisper turbo and Claude Code: casual Indonesian with `commit`, `branch`, `merge`, `deploy`, `typecheck`, file and function names.
2. Count wrong English terms separately from wrong Indonesian words; watch for translated or phonetically spelled terms.
3. Time to first word, delay after stopping, and how often shown words are rewritten.
4. With and without custom terms (project and branch names).
5. Local only: peak memory and speed on this M1 while it is busy.
6. A phone microphone in a noisy room.
7. Gemini: the real free-tier live limits, and whether data use is acceptable. Soniox: whether any free credit exists.
8. Chrome: run `SpeechRecognition.available({langs:['id-ID'], processLocally:true})` on the real browser.
