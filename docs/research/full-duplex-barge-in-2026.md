# Full-duplex / barge-in for a browser voice mode (research, accessed 2026-12-21)

Question: can the owner talk over a TTS reply played via Web Audio in the same tab (laptop speakers, sometimes earphones), without the speaker output being mistaken for his voice? Is full-duplex now easy and light?

Short answer: barge-in is feasible, but not "free". Chrome's built-in echo cancellation (AEC) only reliably covers the page's own Web Audio playback with the newer `echoCancellation: "all"` mode (Chrome 141+), and that is thinly documented. Safari is unproven. Design for AEC failing. Full-duplex speech models are available only as vendor APIs that replace our STT/LLM/TTS chain, so they do not fit "Claude is the brain".

## 1. Browser echo cancellation

| Finding | Source | Confidence |
|---|---|---|
| Chrome 141 (stable 2025-09-30) extended `echoCancellation` from boolean to also accept `"all"` (remove all system playout from the mic) and `"remote-only"` (only WebRTC PeerConnection audio). | [Chrome 141 release notes](https://developer.chrome.com/release-notes/141) | High |
| Historically Chrome AEC only cancelled remote WebRTC audio, not locally generated Web Audio (Chromium issue 687574, quoted in the PR below). One developer reports on a Chromium 153 build, with speakers and a webcam mic, that `true` let the agent hear its own TTS and `"all"` made open-mic barge-in work. Older builds treat `"all"` as `true`. | [pi-web PR #1](https://github.com/LabidySabidy/pi-web/pull/1) | Medium (single anecdote; tested on one setup) |
| The W3C spec says `true` MUST cancel at least as much as `"remote-only"` and SHOULD try to cancel as much as `"all"`. So `true` is not guaranteed to cover our playback; ask for `"all"` explicitly and feature-detect with `getSettings()`. | [W3C Media Capture spec](https://w3c.github.io/mediacapture-main/getusermedia.html) (seen via search snippet only) | Medium |
| A Chromium bug is titled "echocancellation='all' on macOS is unpredictable" (issue 479234114). I could not read the body (login wall), so the details are unknown. Treat macOS as a risk. | [Chromium issue](https://issues.chromium.org/issues/479234114) | Low (title only) |
| Developer write-up (2026-08-27): output sent straight to `audioContext.destination` often is not registered as the AEC reference. Workaround: route Web Audio into a `MediaStreamAudioDestinationNode` and play that stream through an `<audio>` element. Also keep AEC on, turn AGC and noise suppression off for VAD, and use AudioWorklet. This is one author's opinion, with no benchmarks. | [karya-semi blog](https://karya-semi.vercel.app/blog/browser-voice-ai-aec-getusermedia-traps) | Low-Medium |
| Safari/WebKit: no source found that says Safari cancels the page's own Web Audio output. Known bugs: output quality degrades after `getUserMedia` (WebKit 311451, open per a 3rd-party note); voice processing can duck other audio, and the workaround is `echoCancellation:false`. | [WebKit 311451](https://bugs.webkit.org/show_bug.cgi?id=311451), [WebKit 179411](https://bugs.webkit.org/show_bug.cgi?id=179411) | Low (bug titles and snippets only) |
| `voiceIsolation` constraint: I found only an old Chromium intent-to-ship (2024). I found no evidence of how it behaves, so do not depend on it. | search results only | Low |
| "Ego Lite" (Chromium fork): no data. It depends on its Chromium version (>=141 needed for `"all"`) and on whether the fork keeps the platform AEC. Must be tested on the owner's machine. | none | Unknown |

Conclusion: on current Chrome, ask for `{echoCancellation: "all"}` (fallback `true`), keep playback in the same tab, and consider routing playback through an `<audio>` element fed from a MediaStream. Verify empirically per browser; do not assume it.

## 2. Practical barge-in techniques in voice-agent stacks

- **LiveKit Agents** (docs 2026-06-30): interruption `mode` is `"adaptive"` (an audio model that separates real barge-in from backchannel "mm-hmm") or `"vad"` (any speech interrupts). Tunable `min_duration`, `min_words` (needs STT), `false_interruption_timeout`, `resume_false_interruption` (default true: agent resumes if the interruption was false). Echo is not handled in this page; noise cancellation is applied before VAD. [LiveKit blog](https://livekit.com/blog/turn-detection-and-interruption-handling). Adaptive mode was released in Agents 1.5.0 (March 2026) and reports 86% precision / 100% recall at 500 ms overlap; whether it works self-hosted is disputed in community posts. [community](https://community.livekit.io/t/python-agents-1-5-0-released/619)
- **Realtime APIs (OpenAI, Gemini Live)**: server-side VAD/semantic VAD; on interruption the server tells the client to stop and flush queued audio. They assume the client or WebRTC stack does AEC (speakers need AEC or earphones). [Gemini Live summary](https://www.cekura.ai/blogs/gemini-live-api-pricing)
- **Common cheap patterns** (my synthesis, not individually sourced): (a) reference-signal AEC (browser or WASM); (b) "interrupt threshold": require N ms of continuous speech, or N recognised words, before stopping TTS; (c) echo gate: while playing, compare mic RMS with the playback RMS (via an AnalyserNode on our own output) and only count mic energy that clearly exceeds the expected echo level; (d) duck TTS volume first, cancel after confirmation; (e) resume if the "interruption" turns out to be noise; (f) wake word "stop".

## 3. Client-side building blocks

| Component | Size / latency | Source | Confidence |
|---|---|---|---|
| Silero VAD v5 (ONNX), e.g. via `@ricky0123/vad-web` | model about 2.3 MB, plus onnxruntime-web wasm (larger than the model). Native CPU is under 1 ms per 32 ms frame; no browser measurement found. | [unpkg listing](https://app.unpkg.com/@ricky0123/vad-web@0.0.21/files/dist/silero_vad_v5.onnx), [micdrop](https://micdrop.dev/blog/voice-activity-detection-browser) | Medium |
| Pipecat Smart Turn v3.x | about 8 MB int8 ONNX (Whisper-tiny encoder, about 8M params); 12.6 ms on a modern server CPU, about 60 ms on a cheap one. Python/ONNX; a browser port was not found. It decides "end of the user's turn", not "echo vs. voice". | [Daily blog](https://www.daily.co/blog/announcing-smart-turn-v3-with-cpu-inference-in-just-12ms/), [repo](https://github.com/pipecat-ai/smart-turn) | High (size, latency); browser use unverified |
| LiveKit turn detector v1.1 / v1.1-mini | open weights, INT8 ONNX, CPU; sources conflict on size (66 MB to about 400 MB) and RAM; text-based, so it is too heavy and not meant for the browser. | [HF card](https://huggingface.co/livekit/turn-detector), [announcement](https://community.livekit.io/t/we-just-released-livekit-turn-detector-v1-1-and-v1-1-mini/2602) | Medium |
| speexdsp / WebRTC AEC in WASM | I found no maintained, verified browser package; do not plan on this. A custom AEC would need a precise playback reference and latency alignment. | none | Low |

Turn-detection models solve "has he finished talking", which matters for our STT-to-agent hand-off, not for echo. They are optional.

## 4. Full-duplex speech models and APIs

- **OpenAI realtime (gpt-realtime-2.1 family)**: per-token pricing, about $32/M audio in and $64/M audio out; mini $10/$20. Guides convert this to roughly $0.02/min listening and $0.08/min speaking, and $0.08 to $0.24/min for multi-turn calls (the guides' own arithmetic). [Forasoft](https://www.forasoft.com/blog/article/openai-realtime-api-pricing). Third-party; model names and shutdown dates vary between sources. Confidence: Medium-Low.
- **Gemini Live** (Gemini 3.8 Live per Cekura, prices checked against Google on 2026-10-28): $3/M audio in (about $0.005/min), $12/M audio out (about $0.018/min); real calls about $0.03 to $0.07/min as history is re-billed. Async tool calls are supported. Other pages name Gemini 4 Live, so the current model name is unclear. [Cekura](https://www.cekura.ai/blogs/gemini-live-api-pricing). Confidence: Medium.
- **Moshi (Kyutai)**: open-source full duplex; no successor found. Latest is MoshiRAG (2026-04-30), PyTorch needs about 24 GB GPU. Not usable in a browser tab or with a Claude brain. [Kyutai](https://kyutai.org/blog/2026-04-30-moshi-rag/). Confidence: Medium.
- **Fit with our setup**: speech-to-speech models own the dialogue (their LLM replies). We could use them only as a front-end (listen and detect interruptions, or "narrate" while Claude works) and forward text tasks to Claude through tool calls. That adds a second model, cost, and complexity, and our Groq/OpenRouter STT/TTS would be bypassed. It is not "easy and lightweight" for us. ElevenLabs Conversational AI: I did not research it (not covered).

## 5. Recommendation: simplest robust design

> **Update (T-877, task C; design in `docs/plans/barge-in-root-t877.md`).** What shipped differs from steps 1-4 below:
> - Capture asks for `echoCancellation: true`, never `"all"`: on macOS `"all"` builds on a system-audio tap that can end the track or deliver silence.
> - The reply plays through a loopback peer connection into a hidden `<audio>` (`conversation.out.ts`), so the canceller has it as its reference. It falls back to direct playback after 2 s.
> - The echo gate and its calibrated coefficient (step 3) are gone. Silero's probability ≥ 0.6 held for 250 ms ducks the reply. The echo falls with the duck; the owner's voice does not. Speech that stays at ≥ 0.5× its pre-duck level for 400 ms pauses the reply, and with no confirmation in 1.2 s the volume comes back (`BARGE` in `conversation.bargein.ts`).
> - The transcript decides. If it is empty or mostly the reply's words, the reply resumes 0.3 s before where it paused. Otherwise the reply is cut, the host is told and the message is marked.
> - The thresholds are not yet set from the owner's Talk-over test numbers. `[barge] open/reply` logs and `voiceTrace()` give the data.

1. **Capture**: `getUserMedia({audio:{echoCancellation:"all", noiseSuppression:true, autoGainControl:false}})`. Log `track.getSettings().echoCancellation` to see what was granted. Keep playback in the same tab; optionally pipe the Web Audio output through a MediaStream destination to an `<audio>` element and A/B test both ways.
2. **Detect speech while the reply plays**: Silero VAD (vad-web), not raw energy. Use a stricter threshold while playing (e.g. positive-speech probability 0.8+ vs 0.5 when idle) and require a longer minimum duration (about 400 to 600 ms of continuous speech).
3. **Echo gate**: put an AnalyserNode on the TTS output. Ignore frames where the mic RMS is not clearly above (playback RMS times an echo coefficient, calibrated at start). Calibrate with a 1 s test tone or the first clip.
4. **Two-stage reaction**: on trigger, duck TTS to about 20% immediately (cheap, reversible). Confirm after about 300 ms more speech or an STT result of 2 or more words that are not in the current TTS text. If not confirmed in about 1.5 s, restore the volume (like LiveKit's resume-false-interruption).
5. **On confirmed barge-in**: stop and flush queued clips, send the captured audio to STT (include the pre-roll buffer), and mark the agent's reply as interrupted.
6. **Text check**: compare the STT transcript with the text being spoken. If the transcript is mostly the TTS text, discard it as echo.
7. **Fallbacks when AEC is unreliable** (Safari, Ego Lite, a browser that ignores `"all"`): (a) detect via the settings readback or a self-test and show "use earphones for talk-over"; (b) keep the old behaviour (mic closed during playback) with a "stop" button or key; (c) offer a push-to-talk or keyword mode ("stop" detected only with a high threshold); (d) with earphones (detect with `enumerateDevices` labels, unreliable) allow the normal threshold.

Expected false-trigger risk (estimates, not measured): earphones low (<1 per 10 min); laptop speakers with working `"all"` AEC plus the gate and 2-stage confirm low to moderate; laptop speakers with AEC not working high at loud volume, so use the fallbacks. Before shipping, measure on the owner's actual machines (Ego Lite, Chrome, Safari) with a 10-minute playback-only test and count triggers.

## Risks and gaps
- Chrome `"all"` evidence is one anecdote plus release notes; the macOS Chromium bug title ("unpredictable") is unread.
- Safari has no verified data.
- Pricing comes from third-party blogs, with conflicting model names and some pages dated oddly; verify on vendor pages before budgeting.
- Browser-side Silero latency and WASM AEC not measured.
- ElevenLabs Conversational AI not researched.
