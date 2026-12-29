# Voice in the dashboard: fast answers, latency, models, dictation, buttons

Research date: 2026-12-30. All links accessed on that date. Public web only.

How to read the tags:

- **Date**: date of the page or release. `undated` means the page shows none.
- **Confidence**: `H` = primary source, page read. `M` = primary source seen only as a search summary, or a page read with no date. `L` = secondary or vendor blog, or seen only as a search summary.
- **not confirmed** = I could not verify it.
- **inference** = my own conclusion, not a sourced fact.

## A. Answer fast while the real agent works

| System | Who answers first | What the fast part knows | Hand-off to the slow part | Guard against a wrong early answer | Measured time | Date | Conf. |
|---|---|---|---|---|---|---|---|
| [OpenAI GPT-Live](https://openai.com/index/introducing-gpt-live/) | Full-duplex voice model | The conversation | Delegates search and reasoning to a stronger model (GPT-5.5 at launch) and keeps talking | Not stated in the announcement | None in the announcement | 2026-07-08 | H |
| [GPT-Live, measured from outside](https://arxiv.org/html/2611.19118v1) | Same | Same | Each tool call goes to gpt-4.1-mini | Weak: began speaking before the result in 65% of waiting responses. In 61 of 77 compensation calls it stated at least one value the tool did not record (the paper did not test these counts) | Median first sound 2.13 s, content 2.44 s. Pipecat 2.60/2.62 s. LiveKit 3.07/3.09 s | 2026-11-14 | H |
| [OpenAI Realtime prompting guide](https://developers.openai.com/api/docs/guides/realtime-models-prompting) | Realtime model ("responder") | Conversation plus tool list | A stronger text model is the "thinker"; the responder rephrases its text for speech | "Only say an action was completed after the tool call succeeds"; one short preamble sentence; neutral filler | None | undated | M |
| [Gemini Live](https://ai.google.dev/gemini-api/docs/live-api/tools), summary also in [OffNote](https://www.offnote.co/writings/slow-tool-calls-in-voice-agents) | Live model | Conversation | `NON_BLOCKING` function; result returns with `INTERRUPT`, `WHEN_IDLE` or `SILENT`. Support differs per model | Not stated | None | OffNote 2026-10-16; Google page undated | M |
| Claude voice mode ([press](https://tech.yahoo.com/ai/claude/articles/anthropic-adds-voice-writing-task-213805235.html), [help](https://support.claude.com/en/articles/11101966-use-voice-mode)) | The chosen Claude model, spoken by TTS | Conversation and connected tools | Press reports background tasks while you keep talking | Not stated | None | press: reported as 2026-12-17; help undated | L |
| [LiveKit async tools](https://livekit.com/blog/async-tools-voice-agents) and [OffNote](https://www.offnote.co/writings/slow-tool-calls-in-voice-agents) | The same LLM, plus scripted filler | Conversation plus `update()` progress | Tool keeps running in the background; result arrives as a later reply | Filler is scripted and bypasses the LLM; duplicate calls can be rejected | None | blog undated; OffNote 2026-10-16 | M |
| [Pipecat function calling](https://docs.pipecat.ai/pipecat/learn/function-calling) | The same LLM | Conversation | `cancel_on_interruption=False` makes a tool async; progress with `is_final=False` | Timeout per tool | None | undated | M |
| [Vapi tool messages](https://docs.vapi.ai/prompting-guide) | Fixed phrase ("One moment") | Nothing about the task | `request-start`, `request-response-delayed` messages; start message does not play for async function tools | Fixed text cannot claim a result | None | undated | M |
| ElevenLabs Agents ([04-27](https://elevenlabs.io/docs/changelog/2026/4/27), [10-26](https://elevenlabs.io/docs/changelog/2026/10/26)) | Short speech before a tool, or a soft-timeout filler | Recent tool latency decides `pre_tool_speech: auto` | Ordinary tool call | Not stated | None | 2026-04-27, 2026-10-26 | M |
| [ConvFill, "Thinking While Speaking"](https://arxiv.org/html/2511.07397) | Small on-device talker (135M-1.7B parameters) | History, question, knowledge chunks streamed by the reasoner | Frontier model does tools and retrieval and streams chunks | Training data checked with entailment and proper-noun checks; accuracy capped by the reasoner | First response 478-976 ms against 2.9-7.2 s for the reasoner (Apple M2, 16 GB) | 2026-07-01 (v3) | H |
| [VoiceAgentRAG](https://arxiv.org/pdf/2603.02206) | "Fast talker" reading a semantic cache | Prefetched context | "Slow thinker" prefetches in the background | Answers from cached documents | 75% cache hit rate (retrieval, not an agent) | 2026-03 (arXiv id) | M |
| [Talker-Reasoner](https://arxiv.org/abs/2410.08328) (origin of the pattern, old) | Talker | Shared state | Reasoner plans and calls tools | Not stated in the abstract | None | 2024-10-10 | H |
| [Anthropic async tools](https://platform.claude.com/docs/en/agents-and-tools/tool-use/async-tools) (Messages API) | Claude itself | Everything | The app answers a slow call with `status: "running"`; Claude keeps working and answers the user | [Safety page](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-async-tool-output-safely) exists (not read) | None | undated (lists late-2026 models) | M |

Open-source voice front ends for Claude Code (search summaries only, repos not read, undated, L): [claude-call](https://github.com/caiovicentino/claude-call) keeps one `claude` process alive per call over stream-json with local Whisper; [claude-avatar](https://github.com/AgriciDaniel/claude-avatar) does the same with faster-whisper; [duck_talk](https://github.com/dhuynh95/duck_talk) puts Gemini in front for voice.

For Claude Code itself: the Agent SDK can move running Bash commands and subagents to the background with [`backgroundTasks()`](https://code.claude.com/docs/en/agent-sdk/typescript) (undated, M). Whether raw stream-json input offers the same, or answers a second user message before the running turn ends, is **not confirmed**. Whether Claude Code uses the Messages API async tools is **not confirmed**.

**What fits us**
Speak a fixed, pre-rendered acknowledgement from dashboard code at once, then short progress lines built from the agent's own stream-json tool events, then the real answer. No second model, so no invented answer, no cost, no extra memory.
Add a small talker for side questions only later, and only if it may repeat facts from the events, never guess.

## B. Time to first sound

| Fact | Value | Source | Date | Conf. |
|---|---|---|---|---|
| Human gap between turns (old study, Stivers 2009, quoted second-hand) | about 200 ms | [VoxBooster](https://voxbooster.com/blog/voice-ai-agent-time-to-first-audio-byte-latency-statistics-2026/) | 2026 (title) | L |
| Delay at which quality of experience drops (54 people, virtual agent) | above 4 s; tested 1.5, 4.0, 6.5 s | [arXiv 2507.22352](https://arxiv.org/html/2507.22352) | 2025-07-30 | H |
| Fillers in the same study | natural fillers improved perceived speed at 4 s and 6.5 s; icon plus sound effect did not | same | 2025-07-30 | H |
| A benchmark's "late" threshold | 2.75 s; 4 s on tool turns | [EVA-Bench](https://arxiv.org/pdf/2605.13841) | 2026-05 (arXiv id) | M |
| Best speech-to-speech models, first audio | Gemini 4 Live (High) 0.41 s, Deepslate Opal 0.44 s, Gemini Live 1 0.55 s, GPT-Realtime-1.5 0.81 s, GPT-Realtime-2.1 High 1.21 s, GPT-Live-1.2 1.40 s. A listed 0.04 s entry (Raon SpeechChat) is an outlier | [Artificial Analysis](https://artificialanalysis.ai/speech-to-speech) | undated, live board | M |
| Same board, older announcement | GPT-Realtime-2 (High) 2.33 s on 2026-06-23 against 1.14 s on the live board | [announcement](https://artificialanalysis.ai/articles/announcing-the-artificial-analysis-speech-to-speech-index) | 2026-06 | L |
| Cascaded pipelines on real phone calls (Spanish) | median first sound 2.1-3.1 s | [arXiv 2611.19118](https://arxiv.org/html/2611.19118v1) | 2026-11-14 | H |

No study found on what people accept when the real answer takes minutes: **not confirmed**.

**What fits us**
Aim for the acknowledgement within 1 s of the last word, and never silence over 4 s without a sound or visible progress (inference from the numbers above).
For waits of minutes, speak rarely (on a real change of step) and show live status on screen.

## C. Fastest small Claude model, and warm starts

| Fact | Value | Source | Date | Conf. |
|---|---|---|---|---|
| Model | Claude Haiku 5.5, `claude-haiku-5-5`, rated "Fastest" | [model page](https://platform.claude.com/docs/en/models/haiku-5-5/overview) | 2026-10-07 | H |
| Price per million tokens | $0.10 in / $0.50 out up to 100k prompt tokens; $0.50 / $2.50 above; cache read $0.01 | same | 2026-10-07 | H |
| Effort | adaptive thinking on by default, default effort `medium` | same | 2026-10-07 | H |
| Time to first token, Haiku 5.5 | **not confirmed** (no measurement found) | | | |
| Time to first token, previous model Haiku 4.5 | 0.48 s; other aggregators 0.7-0.96 s | [Artificial Analysis](https://artificialanalysis.ai/models/claude-4-5-haiku-reasoning) | undated | L |
| Conflict | A Wikipedia table reportedly lists "Haiku 5.6" on 2026-12-21; the official [models page](https://platform.claude.com/docs/en/models/overview) shows 5.5 as latest | [Wikipedia](https://en.wikipedia.org/wiki/Claude_(AI)) | search summary | L |
| Prompt caching | "generally see improved time-to-first-token for long documents"; no figure. Cache lasts 5 min (or 1 h); `max_tokens: 0` pre-warms; minimum 512 tokens on Haiku 5.5 | [caching docs](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) | undated | H |
| Warm Claude Code process | `startup()` spawns and initializes before the first prompt; `prewarm()` (alpha, v0.3.282+) does it before the folder is known. A waiting spare uses about 230-260 MB | [Agent SDK reference](https://code.claude.com/docs/en/agent-sdk/typescript) | undated | H |
| Size of the gain, official | changelog reportedly says about 20x faster first query | [changelog](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/CHANGELOG.md) | search summary | L |
| Size of the gain, user reports (they disagree) | spawn costs 1-2 s ([Archon #970](https://github.com/coleam00/Archon/issues/970)); about 12 s first call, under 1 s after ([SDK #34](https://github.com/anthropics/claude-agent-sdk-typescript/issues/34)); voice prompts 7-16 s down to about 2-9 s ([ha-agent-core #131](https://github.com/LayerTM/ha-agent-core/issues/131)) | as linked | undated | L |

A kept-running `--input-format stream-json` process pays the start cost once, so later turns avoid it. An official first-token comparison, warm against cold, is **not confirmed**.

**What fits us**
Keep the one agent process running (no new spawn per question); that already removes the start cost.
On 8 GB, do not add a second warm Claude process just to say "on it". If a talker is added later, use Haiku 5.5 at low effort and measure its first token here.

## D. Dictation: text within 1 s of the last word

Techniques:

| Technique | Detail | Source | Date | Conf. |
|---|---|---|---|---|
| Stream while speaking | recognise during speech, so only the tail is left at stop (inference for push-to-talk) | [Moonshine](https://github.com/moonshine-ai/moonshine) | undated | M |
| Speculative start | the LLM starts before end of turn is confirmed; on by default; less useful for long dictation | [LiveKit docs](https://docs.livekit.io/agents/multimodality/audio/) | undated (rendered 2026-12-29) | H |
| Early end-of-turn | Deepgram Flux (paid, shown only as a technique): eager event 150-250 ms earlier, 50-70% more LLM calls | [Evalgent](https://www.evalgent.com/blog/end-of-turn-detection-flux-silero-turn-detector) | undated | L |
| Keep the line warm | send keep-alives; stated idle limits disagree (8, 10, 12 s; 60 s for Flux) | [Deepgram guide](https://deepgram.com/blog/voice-agent-architecture-stt-llm-tts-pipeline-design) | 2026 (title) | L |

Models for Indonesian:

| Model | Indonesian | Streaming | Size | Speed | WER | Date | Conf. |
|---|---|---|---|---|---|---|---|
| [spacewave zipformer2 id](https://huggingface.co/spacewave/sherpa-onnx-streaming-zipformer2-id) (sherpa-onnx) | yes, words | yes | not stated | not stated | YODAS 11.90, Common Voice 11.58, FLEURS 8.96, LibriVox 6.79 (author's figures) | undated | M |
| [bookbot zipformer id](https://huggingface.co/bookbot/sherpa-onnx-pruned-transducer-stateless7-streaming-id) | yes, but outputs phonemes, not words | yes | not stated | not stated | not stated | undated | M |
| [Nemotron 3.5 streaming 0.6B](https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b) | **no** | yes, 80-1120 ms chunks | 0.6B parameters | not on M1 | none for id | 06/04/2026 (as printed) | H |
| [Voxtral Realtime](https://arxiv.org/pdf/2602.11298) (open weights) | **no** (13 languages) | yes | 4B parameters | not on M1 | none for id | 2026-02 (arXiv id) | M |
| [Moonshine](https://github.com/moonshine-ai/moonshine) | **not listed** | yes, runs in WASM | smallest 1 MB | not stated | none for id | undated | M |

No streaming Indonesian model with a published browser (WebGPU/WASM) speed and WER was found: **not confirmed**.

Speech output, for reference: [Supertonic 3](https://github.com/supertone-inc/supertonic) (released 2026-04-29, H) supports Indonesian; its speed on Apple silicon and streaming support are not stated.

**What fits us**
Keep recognition on the Mac and send audio over the tunnel while the owner speaks, showing partial text; finalise on stop.
Trial the spacewave Indonesian streaming model against the current small model on the owner's own speech, including English code words (its accuracy on mixed speech is not confirmed).

## E. Voice buttons in the message box, 2026

| Product | In the box | During a conversation | Read aloud | Source, date, conf. |
|---|---|---|---|---|
| ChatGPT | **Dictate** (microphone) and **Start Voice** (round button with sound bars) | mute, end, video, screen share, captions | speaker icon under a reply or "..." menu (third-party, L) | [help](https://help.openai.com/en/articles/8400625-voice-mode-faq), "updated 5 hours ago" on 2026-12-30, H; [guide](https://swapbiswas.com/blog/chatgpt-read-aloud/), undated |
| Gemini | microphone for dictation (L); **Live** button in the mobile app. Live is not in the web app | Hold, Mute, End, camera, screen share | "Listen" speaker by each reply (L) | [Live help](https://support.google.com/gemini/answer/15274899?hl=en&co=GENIE.Platform%3DDesktop), undated, M; [guide](https://lumevoice.com/use-cases/gemini/), undated |
| Claude | sound-wave icon, lower right (web); next to the microphone (mobile) | Stop button; hands-free or push-to-talk; speaking interrupts; gear for voice and speed | exists; place **not confirmed** | [help](https://support.claude.com/en/articles/11101966-use-voice-mode), "updated over a week ago", M |
| Copilot | **Start dictation** in the prompt box; **Voice** icon in the composer | microphone icon mutes, X ends, transcript afterwards | below a response: More options, Read aloud; pause, resume, stop | [support](https://support.microsoft.com/en-us/microsoft-365-copilot/get-started-with-voice-features-in-microsoft-365-copilot), 2026-10, H |
| Grok | waveform = voice chat, microphone beside it = dictation (developer product docs); dictated text streams into the box | call screen with voice, speed, language (Grok Bot) | reply menu: Read aloud / Stop reading (Grok Bot) | [docs](https://docs.grok.com/build/agents-window/agent/voice-chat), undated, L; [changelog](https://grok.com/product/grok/changelog), 2026-08-29, H; [Bot changelog](https://grok.com/product/bot/changelog), 2026-12, L |
| Perplexity | voice mode button, shown only when the box is empty; a dictation microphone is disputed | web: panel with mute, collapse, end; Mac: a stop button replaces the voice button | **not confirmed** | [help](https://www.perplexity.ai/help-center/en/articles/2026110501-how-to-use-voice-mode-on-the-web-and-mac-app), undated, M |
| Meta AI | voice button; a "Start with voice" setting | mute, end | no toggle found, **not confirmed** | [help](https://www.meta.com/help/artificial-intelligence/590295364043611/), undated (search engine suggests late 2025), L |
| WhatsApp (Meta AI) | waveform in a circle | mute, voice settings, end; lock-screen notice; transcript in chat | **not confirmed** | [FAQ](https://faq.whatsapp.com/711493831174250/?cms_platform=android), 2026 (footer), M |

**What most of them do**

1. Two separate controls. A **microphone** means dictation: speech becomes text in the box, editable before sending. A **waveform** means a live spoken conversation.
2. During a conversation the typing controls give way to **mute** and **end** (X or Stop), with a transcript kept in the chat.
3. **Read aloud is an action on one reply** (speaker icon or "..." menu), with stop while it plays. None of the eight was confirmed to have a "read every answer" switch inside the message box.

How "on" looks beyond Stop/pause controls (colour, animation) is **not confirmed** from text sources; no product screen was seen.

**What fits us**
Use the common pair in the box: microphone for dictation, waveform for conversation; in conversation show mute and end, plus the agent's live status.
Put read aloud on each reply with a stop state. If an automatic "read answers" option is wanted, keep it in voice settings.

## Skipped, blocked and limits

- No page asked for a login.
- The Google tools page redirects to aistudio.google.com; the redirect was not followed, so its Gemini details rest on search summaries and OffNote.
- The Google Gemini Apps help page on the microphone and "Listen" came back cut off without those details.
- Long pages (OpenAI prompting guide, Anthropic caching, Agent SDK reference, three arXiv papers) were read only in their first part.
- Page text was read through a summarising fetch tool; check exact wording on the page before quoting it.
