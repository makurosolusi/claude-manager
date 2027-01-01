# What fits us

- Best local candidate: **ZONOS3-Mini** (Apache-2.0, Indonesian, ggml/Metal without Python, emotion steering; 4x real time on an M2 16 GB). Unproven: **that it sounds lively in Indonesian**. [card](https://huggingface.co/Zyphra/ZONOS3-Mini) H, [benchmark](https://github.com/rmaw22/tts-id-bench) M
- Also listen to: **KittenTTS 2** (Indonesian voice, emotion tags in beta; commercial use free only under USD 1M revenue or funding). [card](https://huggingface.co/KittenML/kitten-tts-2) H
- Best cloud candidate: **Gemini 3.8 Flash TTS** (Indonesian, free-text style, streaming). Unproven: **first sound within 1 s** (no published figure). [docs](https://aistudio.google.com/docs/speech-generation) H
- Is a change worth it? **Not shown yet.** No source found has a human listening score for Indonesian intonation for any engine below. Decide by ear on our own sentences (L).

Accessed: 2027-01-01. Marks: H = read in model card, code, paper, docs or price page; M = maker's claim, one user's report, or only a search summary; L = inference.
Not read: section 5 of `voice-pronunciation-2026-12.md` (no file access); this file covers the gaps named in the brief.
Nothing was run or heard. **No speed or memory figure for an M1 8 GB was found for any model** (looked in the linked pages and searches).

## 1. Local voices with Indonesian

"nc" = **non-commercial, cannot ship in a commercial app**. RT = real time. Same benchmark, for scale: our Supertonic 3 ran 4x RT on that M2 M [bench](https://github.com/rmaw22/tts-id-bench).

| Model | Weights licence | Size; memory | Speed on Apple silicon | Without Python | Style / reference | Indonesian sound evidence |
|---|---|---|---|---|---|---|
| ZONOS3-Mini | Apache-2.0, commercial yes H [card](https://huggingface.co/Zyphra/ZONOS3-Mini) | GGUF: backbone 663 MB, codec 452 MB or 2.2 GB H [files](https://huggingface.co/Zyphra/ZONOS3-Mini/tree/main/gguf); which are needed and memory: not confirmed | 4x RT, M2 16 GB, MLX M [bench](https://github.com/rmaw22/tts-id-bench) | C++/ggml server and CLI, Metal/CPU H [repo](https://github.com/Zyphra/ZONOS3) | rate, emotion steering; cloning H [card](https://huggingface.co/Zyphra/ZONOS3-Mini) | Accuracy only: price wrong in 4 of 4 takes M [test](https://www.stork.ai/blog/voxcpm2-vs-zonos3-mini-open-tts-benchmark) |
| KittenTTS 2 | Stellon Community: **commercial only under USD 1M revenue/funding** H [card](https://huggingface.co/KittenML/kitten-tts-2) | 954 MB + 39 MB decoder H; 1.7 GB Metal, 2.3 GB CPU (M6 16 GB) M [PR](https://github.com/KittenML/multimodal.cpp/pull/644) | M6, not M1: about 5x Metal, 2x CPU; first audio 0.1-0.4 s warm, 2.7-3.8 s first request M [PR](https://github.com/KittenML/multimodal.cpp/pull/644) | kitten-tts-2-cpp (llama.cpp fork) H [card](https://huggingface.co/KittenML/kitten-tts-2) | 10 emotion + 10 vocal tags, beta H; cloning | None found |
| Libra-TTS | Apache-2.0 H [card](https://huggingface.co/Ekam/Libra-TTS) | 0.3B; MLX 988 MB; peak 2-4 GB (M5 Max) M | M5 Max MLX 7.7x; Mac CPU ONNX 2.4x M [card](https://huggingface.co/Ekam/Libra-TTS); one add-on reports 0.6x on CPU M [page](https://subtitld.org/addons/libra-tts) | 3 ONNX graphs H; documented install is Python; Python-free: not confirmed | 12 styles, pace, 8 fixed voices H | Word error 0.86% (M); no naturalness score |
| VoxCPM2 | Apache-2.0, commercial yes H [card](https://huggingface.co/openbmb/VoxCPM2) | 2B; Q4 1.5 GB, Q8 2.8 GB H [gguf](https://huggingface.co/cstr/voxcpm2-GGUF); about 8 GB VRAM H | Q8 RTF 1.76 on M4 Pro Metal (**slower than RT**) M [repo](https://github.com/OpenBMB/VoxCPM) | llama.cpp-omni, audio.cpp, VoxCPM.cpp H [repo](https://github.com/OpenBMB/VoxCPM) | voice description, cloning H | 6 of 10 clips fully correct; tone not rated M [test](https://terryl.in/en/blog/voxcpm2-voice-cloning) |
| OmniVoice | **CC-BY-NC (nc)** H [card](https://huggingface.co/k2-fsa/OmniVoice) | Q8 626 MB + tokenizer 702 MB H [arch](https://github.com/ServeurpersoCom/omnivoice.cpp/blob/master/docs/ARCHITECTURE.md) | 0.3x on M2 (PyTorch) M [bench](https://github.com/rmaw22/tts-id-bench); ggml Metal: not published | omnivoice.cpp H [repo](https://github.com/ServeurpersoCom/omnivoice.cpp) | voice design, tags, cloning H | 6,328 h of training data H [list](https://github.com/k2-fsa/OmniVoice/blob/master/docs/languages.md); no rating |
| Higgs TTS 3 | **Research / non-commercial (nc)**; embedding needs a licence H [card](https://huggingface.co/bosonai/higgs-tts-3-4b) | about 5B; memory not stated | not confirmed | MLX port M [page](https://huggingface.co/aufklarer/Higgs-TTS-3-4B-MLX-bf16) | singing, shouting, whispering tags H | Maker puts Indonesian in WER under 5 tier M |
| Fish Audio S2 Pro | **Fish Research License (nc)** H [card](https://huggingface.co/fishaudio/s2-pro) | 5B; memory not stated | not confirmed | MLX port M [page](https://huggingface.co/mlx-community/fish-audio-s2-pro-8bit) | free-form inline tags H | None found |
| Pocket TTS Indonesian | CC-BY-4.0 H [card](https://huggingface.co/anak10thn/pocket-tts-indonesian) | 438 MB; memory not stated | CPU 2.23x (chip not confirmed) M | INT8 ONNX + PocketTTS.cpp H | reference clip needed; no style | 16 kHz (phone quality); automatic UTMOS 2.68 vs 4.36 for the English base H |
| ArboTTS v3 | Apache-2.0 H [card](https://huggingface.co/arbo-team/arbotts-nina-v3); espeak-ng is GPL-3.0 | 61 MB; memory not stated | 112-155 ms per sentence, "laptop CPU" M | Piper-style ONNX; card shows Python only | no style | Trained on 3.9 h of Libra-TTS synthetic speech H; unlikely livelier (L) |
| SWARAI | Apache-2.0, **dataset licence and narrator consent unverified** H [card](https://huggingface.co/neugi-com/swarai) | GGUF 1.69 GB; about 4 GB VRAM H | not confirmed | experimental GGUF (CrispASR) H | one voice, no style | Not measured H |
| LEMAS-TTS | CC-BY-4.0 H [card](https://huggingface.co/LEMAS-Project/LEMAS-TTS) | not confirmed | not confirmed | ONNX tag only; not confirmed | reference clip | None found |
| Piper id_ID news_tts | **Dataset CC BY-NC-SA 4.0 (nc)** H [model card](https://huggingface.co/rhasspy/piper-voices/blob/main/id/id_ID/news_tts/medium/MODEL_CARD) | not confirmed | 40x on M2 M [bench](https://github.com/rmaw22/tts-id-bench) | ONNX; runtime GPL-3.0 M | none | News-reading data; no rating |
| F5-TTS Indonesian v2 | **CC-BY-NC-4.0 (nc)** H [card](https://huggingface.co/Eempostor/F5-TTS-INDO-FINETUNE-V2) | not stated | not confirmed | not confirmed | reference clip | None found |

- X-Voice: weights **CC-BY-NC (nc)** M [repo](https://github.com/sunnyxrxrx/X-Voice); Indonesian not confirmed (search only).
- VoXtream3: **cc-by-nc-4.0 (nc)** H [card](https://huggingface.co/herimor/voxtream3); Indonesian not confirmed (card and paper table not complete).

## 2. Named voices without Indonesian

- Chatterbox Multilingual: not among its 23 languages (community fine-tunes not examined) H [card](https://huggingface.co/ResembleAI/chatterbox)
- Qwen3-TTS (open weights): 10 languages, no Indonesian M [repo](https://github.com/QwenLM/Qwen3-TTS)
- MOSS-TTS v1.5: not among its 31 languages H [repo](https://github.com/OpenMOSS/MOSS-TTS)
- MOSS-TTS-Nano: not in its language table H [repo](https://github.com/OpenMOSS/MOSS-TTS-Nano)
- Kokoro-82M: no Indonesian voice H [voices](https://huggingface.co/hexgrad/Kokoro-82M/blob/main/VOICES.md)

## 3. Before changing engine: Supertonic 3 itself

- The card documents `<laugh>`, `<breath>`, `<sigh>`, preset voice styles and custom styles from reference audio (Voice Builder); licence OpenRAIL-M H [card](https://huggingface.co/Supertone/supertonic-3)
- Whether these work in Indonesian and through sherpa-onnx: not confirmed ([sherpa page](https://k2-fsa.github.io/sherpa/onnx/tts/supertonic.html) does not mention tags). Cheapest thing to try (L).
- Indonesian character error on the whole test set fell from 8.2% to 0.8% with a text normaliser (reading accuracy, not liveliness) M [bench](https://github.com/rmaw22/tts-id-bench)

## 4. Cloud voices (chat text leaves the computer; each needs an account and key)

| Service | Price | Free allowance | First audio | Style instruction |
|---|---|---|---|---|
| Gemini 3.8 Flash / Flash-Lite TTS (preview) | from 2027-01-01 USD 18 / 12 per 1M audio tokens H [price](https://aistudio.google.com/docs/pricing), about USD 1.62 / 1.08 per hour of speech (L, 25 tokens/s) | Gemini API free tier, **data used to improve Google products** H; none via Cloud TTS H [price](https://cloud.google.com/text-to-speech/pricing) | not published | yes, plus tags; streaming H [docs](https://aistudio.google.com/docs/speech-generation) |
| Google Chirp 3 HD (id-ID) | USD 30 per 1M characters H [price](https://cloud.google.com/text-to-speech/pricing) | 1M characters a month H | not confirmed | pace and pauses only; streaming H [docs](https://docs.cloud.google.com/text-to-speech/docs/chirp3-hd) |
| Azure: Gadis, Ardi (standard); Dragon HD and MAI voices (preview) H [voices](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/language-support?tabs=tts) | standard USD 15 (US East) M [third party](https://www.cartesia.ai/learn/top-microsoft-azure-text-to-speech-alternatives); HD USD 22 per 1M characters H [notice](https://techcommunity.microsoft.com/blog/azure-ai-foundry-blog/azure-speech-%E2%80%93-neural-hd-text-to-speech-recent-voice-updates/4505380) | 0.5M neural characters a month H [price](https://azure.microsoft.com/en-us/pricing/details/speech/); HD included: not confirmed | not confirmed | Gadis, Ardi, Dragon: none; only MAI "Grant" has styles (narrator, agent and others) H |
| ElevenLabs | USD 40 (Flash, v4 Turbo) or 80 (v4, v3) per 1M characters H [price](https://elevenlabs.io/pricing/api) | 10k-20k characters; commercial rights on free: not confirmed | about 75-100 ms without network M [models](https://elevenlabs.io/docs/overview/models) | audio tags on v4 Turbo and v3 Conversational H |
| Cartesia Sonic 3.6 | 1 credit per character; USD 5 per 100k H [price](https://cartesia.ai/pricing) | 20k a month, **no commercial use** H | not confirmed (docs and price page) | adapts to text; explicit control not confirmed H [docs](https://docs.cartesia.ai/build-with-cartesia/tts-models/latest) |
| OpenAI gpt-4o-mini-tts | **Shuts down 2027-01-06** H [notice](https://developers.openai.com/api/docs/deprecations). Successor gpt-realtime-2.1-mini, Realtime API, USD 20 per 1M audio tokens H [price](https://developers.openai.com/api/docs/pricing) | not confirmed | not confirmed | Indonesian and style control: not confirmed; may not read text exactly H |

**Unofficial Edge read-aloud route:** no Microsoft text found that allows use in an app (community answer) M [Q&A](https://learn.microsoft.com/en-us/answers/questions/6007729/commercial-use-of-microsoft-edge-text-to-speech-vi). The Services Agreement bans reverse engineering and bypassing protections H [terms](https://www.microsoft.com/en-us/servicesagreement). Treat it as not allowed; use Azure (L).

## 5. macOS built-in Indonesian voice (macOS only)

- Quality levels in the API: default, enhanced, premium; the last two must be downloaded by the user H [Apple](https://developer.apple.com/documentation/avfaudio/avspeechsynthesisvoicequality)
- Damayanti exists in Enhanced M [project](https://github.com/eisarbivi/lyra). Premium Damayanti or an Indonesian Siri voice: not confirmed (searches; [Apple availability page](https://www.apple.com/macos/feature-availability/) shows Indonesian for VoiceOver, no Siri voice).
- Apps cannot use Siri voices M [article](https://speechcentral.net/2026/08/08/why-cant-third-party-apps-use-siri-voices-on-iphone-ipad-and-mac/)
- **Licence risk:** the macOS agreement limits System Voices to personal, non-commercial use M [agreement](https://www.apple.com/legal/sla/docs/macOSSonoma.pdf) (search summary; PDF text not readable). Effect on an app that speaks with them: not confirmed.

## Next check that would settle it (L)

Play the same 10 mixed Indonesian-English chat answers through Supertonic 3 (with and without tags), ZONOS3-Mini, KittenTTS 2 and Gemini; have the owner rank them; time first sound and memory on the M1 8 GB.
