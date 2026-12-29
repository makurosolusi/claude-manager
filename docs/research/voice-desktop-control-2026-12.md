# Voice control of the desktop: how to reach the first action in about 1 s

## What this means for us
1. No model for direct commands (match the spoken name against the tree): in Freefall's bench a scroll without a model starts after 23 ms, a typing step with one after 1,232 ms. Two different actions, so a direction, not a factor ([claim](https://github.com/walidboulanouar/freefall), 29 Dec 2026) [M]
2. Replay solved tasks with a screen check before each step: 8.5-13x faster ([PreAct, claim](https://arxiv.org/abs/2606.17929), 16 Jun 2026) [H]
3. Keep one warm session: a new process adds about 270 ms, an empty config folder about 400 ms more ([test](https://github.com/zgeoff/nixie/pull/12), 8 Oct 2026) [M]
4. Haiku 5.5 for routine steps (0.57 s median to first text, [same test](https://github.com/zgeoff/nixie/pull/12), 8 Oct 2026); Sonnet 5.6 always thinks, so use it for hard tasks ([docs](https://platform.claude.com/docs/en/build-with-claude/thinking/turn-off), read 30 Dec 2026) [M]
5. Act on each step as it streams. A single list argument is held until complete unless eager input streaming is on ([docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/fine-grained-tool-streaming), read 30 Dec 2026). Whether the Agent SDK can turn it on: not verified.
6. While he speaks, do read-only work only: median first audio 5.79 to 4.60 s ([paper, claim](https://arxiv.org/html/2610.07641), 6 Oct 2026) [H]
7. Hard tasks: a small actor keeps working while a larger one checks: 146 s vs 313 s per task ([SpeedCUA, claim](https://arxiv.org/html/2612.41976), 25 Dec 2026) [H]
8. Safety costs little time: a local speaker check takes 10-50 ms ([proposal, claim](https://github.com/skydivelight/SkydiveLight/issues/6), 28 Dec 2026); ask before send, delete, pay.

All pages read on 30 December 2026. "claim" = the maker's or author's own number. Confidence: H = primary page opened, M = third-party or project page opened, L = search snippet only (page not opened).

## 1. Skydive and rivals

| Product | What is published about time | How | Conf. |
|---|---|---|---|
| OpenAI Skydive (14 Dec) | Response 17x faster (Default), 26x (Fastest) than GPT-6.1 Terra on the Fast tier; task about 2 min vs 11 min on OSWorld 2.1. All [claim](https://openai.com/index/meet-skydive/) | Speech goes in as audio tokens; live video of the desktop; often starts step one while you still talk | H |
| Freefall 0.4.0 (29 Dec) | Key release to first acknowledged action, simulated app, speech-to-text excluded: instant 23/27 ms (p50/p95), typing 1,232/1,408 ms, pixel click 1,678/1,816 ms. [claim](https://github.com/walidboulanouar/freefall) | Runs each command line as it arrives; small decision model beside the planner | M |
| MiniSkydive (21 Dec, paper) | Frame intake to first token 865 ms (baseline 1,786 ms); action latency 1.10 s (2.67 s before). Speech recognition about 45 ms. [claim](https://arxiv.org/html/2612.35593), on H800 GPUs | One model, a no-thinking burst mode and a checking mode | H |
| Google Gemini for Mac (free since 15 Dec) | No time published ([MacRumors](https://www.macrumors.com/2026/12/15/gemini-mac-computer-use-free/), 15 Dec) | The article mentions no voice; own virtual display; one-click stop | M |
| Wispr Flow | Dictation only: under 700 ms p99, [claim](https://www.baseten.co/resources/customers/wispr-flow/) (undated) | No computer control found | L |

- No maker above states "end of speech to first action" in seconds for a real app.
- Conflict: [TechCrunch](https://techcrunch.com/2026/12/14/openais-skydive-offers-high-speed-voice-controlled-computer-use/) (14 Dec) says 17x is against OpenAI's Voice offering. OpenAI's own page says it is against Terra on the Fast tier. Trust OpenAI's page.
- Acting early has a cost. On 19 Dec a [user reported](https://community.openai.com/t/skydive-feels-magical-but-it-still-has-problems/1442215) that Skydive acts before he finishes and once clicked an update button. Support (20 Dec) suggested muting and typing.
- Anthropic, Microsoft and Apple: see "Not found".

## 2. Fast and slow pairs

| Work | Design | Speed and success (all claim) | Disagreement |
|---|---|---|---|
| [SpeedCUA](https://arxiv.org/html/2612.41976) (25 Dec) [H] | 4B executor and 27B supervisor run at the same time; advice is applied at the next decision point | vs 27B alone: OSWorld-Verified 146.2 s vs 313.0 s, score 65.6% vs 62.6%; OSWorld 2.0 2,569 s vs 4,302 s, but 26.5% vs 28.6% | Supervisor says ok, intervene or complete. It can reject "done". After 6 interventions in a row it takes over for up to 8 steps |
| [HybridSpec-CUA](https://arxiv.org/abs/2612.00870) (1 Dec) [H] | Weak model proposes and runs; strong model reviews at risky points | 1.27x faster, 87.8% fewer strong-model tokens, score 2.24 points lower (OSWorld 2.0) | No rollback. The strong model corrects from the current state. Irreversible calls are held |
| [MiniSkydive](https://arxiv.org/html/2612.35593) (21 Dec) [H] | One model, shared context, two modes | 47.2% strict success on OSWorld-Verified | Checks after a burst or a stall. New speech cancels pending commands |
| [Freefall](https://github.com/walidboulanouar/freefall) (29 Dec) [M] | Decision model answers: for me? done? risky? plan stale? | 0.4 s median safety decision | Bad or empty decider reply means "ask", not "run" |

## 3. Speculative acting

| Work | Done early | Wrong guess | Numbers (claim) |
|---|---|---|---|
| [On-device voice agent](https://arxiv.org/html/2610.07641) (6 Oct) [H] | Read-only tools (mainly search) from partial transcript, after 6 words or a 300 ms pause | Read-only, so nothing to undo; stale results are filtered after a self-correction | Median 5.79 to 4.60 s; p99 19.76 to 15.10 s; result ready 47.7% of the time; 146 synthetic utterances |
| [Heartbeat Thinking](https://arxiv.org/html/2610.26233) (19 Oct) [H] | A thinker runs every 500 ms on the partial transcript and may call tools | Unfinished jobs are cancelled at end of speech; the answer step rejects stale readings | Final response 6.90 to 4.39 s; 4.0% of recordings used a wrong or outdated early result |

- The second paper warns that an item added to a cart before the sentence ended is not undone by a later search.
- Our inference, not a finding: safe early = read the tree, rank candidate controls, warm the session, draft the plan. Not safe = clicking, typing, sending.
- No paper found that undoes a wrong early GUI click.

## 4. Small local models (M1, 8 GB)

| Model | Size | Licence | Speed | Accuracy | Indonesian |
|---|---|---|---|---|---|
| [LFM2.5-350M](https://huggingface.co/LiquidAI/LFM2.5-350M) (2026) [H] | 350M, under 1 GB RAM (claim) | LFM Open License 1.0 | 313 tok/s on an AMD CPU (claim); no Apple figure | BFCLv3 44.11, BFCLv4 21.86 (claim) | Not in its 9 languages |
| [LFM2.5-1.2B-Instruct](https://huggingface.co/LiquidAI/LFM2.5-1.2B-Instruct/blob/main/README.md) [L] | 1.2B | LFM 1.0 | not read | BFCLv3 49.12 (claim, [launch blog](https://www.liquid.ai/blog/introducing-lfm2-5-the-next-generation-of-on-device-ai)) | Not in its 8 languages |
| [FunctionGemma](https://www.ertas.ai/blog/functiongemma-dedicated-tool-calling-models) [L] | 270M, under 200 MB quantized | not read | not read | Built to be fine-tuned (same page) | not found |
| [Needle](https://cactuscompute.com/blog/needle) (May 2026) [L] | 26M | Apache 2.0; other sites say MIT | 1,200 tok/s decode (claim) | no figure found | not found |

- Speed reference for this Mac class: Qwen3 1.7B writes 45 tok/s on an 8 GB M1 ([author's test](https://unfoldai.substack.com/p/what-actually-runs-on-an-8-gb-m1), 23 Dec 2026) [M]; not a function-calling test. Our arithmetic: a 30-token action is then about 0.7 s, reading the prompt not counted.
- None of these has a shown Indonesian score. Plan to test them on our own sentences, likely after fine-tuning.

## 5. Recipes: solve once, replay without a model

| Work | Replay | How it notices a changed screen | Numbers (claim) |
|---|---|---|---|
| [EchoPath](https://arxiv.org/abs/2609.16635) (15 Sep, v2 10 Dec) [H] | Verified runs become callable memories with inputs | Matches the remembered target image and corrects coordinates; unclear steps go to repair or a new plan | Median tokens down over 90%, time down about 60% |
| [PreAct](https://arxiv.org/abs/2606.17929) (16 Jun) [H] | Run compiled into a state machine | Each step checks the expected screen; a mismatch returns control to the agent | 8.5-13x faster; keeping only programs that pass a clean re-run is worth 1.75-2.6 tasks per benchmark |
| [REFLEX](https://wpnews.pro/news/reflex-demonstrate-a-gui-workflow-once-replay-it-with-zero-llm-calls) [L] | Recording compiled to a visual state machine | Template matching; one model call to repair when blocked | 100 of 100 runs with moved windows and rows |

For us: check by control name and role in the tree, not by pixels; re-plan only the failed step (our inference).

## 6. Claude Code and Agent SDK: fastest first tool call

| Lever | What is published | Source, date |
|---|---|---|
| Pre-started process | `startup()` spawns and initialises early; its handle serves one query. `prewarm()`/`claim()` (alpha, 0.3.282+) keeps a spare of about 230-260 MB | [SDK reference](https://code.claude.com/docs/en/agent-sdk/typescript), read 30 Dec [H] |
| Live session (streaming input) | SDK adds about 10 ms on a live process, 270 ms on a new one | [test, SDK 0.3.293](https://github.com/zgeoff/nixie/pull/12), 8 Oct [M] |
| Model | First text, median: Haiku 5.5 live 0.57 s (p90 1.24 s); Sonnet 5.5 low about 2 s; Haiku 4.5 thinking off about 0.8 s, on about 2 s. 10 samples per cell, hardware not stated | [same test](https://github.com/zgeoff/nixie/pull/12), 8 Oct [M] |
| Thinking off | Haiku 5.5: `disabled` at high effort or lower. Sonnet 5.5: `between_tools`. Sonnet 5.6 and Opus 5.6: cannot | [docs](https://platform.claude.com/docs/en/build-with-claude/thinking/turn-off), [effort](https://platform.claude.com/docs/en/build-with-claude/effort), read 30 Dec [H] |
| Effort | Default is medium on Haiku 5.5 and Sonnet 5.6; `low` is fastest. With thinking off, a skipped or plain-text tool call can happen | [effort](https://platform.claude.com/docs/en/build-with-claude/effort), [thinking](https://platform.claude.com/docs/en/build-with-claude/thinking/turn-off), read 30 Dec [H] |
| Fast mode | Not for Haiku or Sonnet. Does not change time to first token. On a subscription it bills usage credits. Do not use | [API](https://platform.claude.com/docs/en/build-with-claude/fast-mode), [Claude Code](https://code.claude.com/docs/en/fast-mode), read 30 Dec [H] |
| Prompt cache | Subscription, within plan: 1 hour for the main conversation (SDK turns included), 5 min for subagents. A model switch re-reads everything | [docs](https://code.claude.com/docs/en/prompt-caching), read 30 Dec [H] |
| Streamed tool arguments | `eager_input_streaming` per tool on the Messages API; JSON may be partial or invalid | [docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/fine-grained-tool-streaming), read 30 Dec [H] |

- Suggested shape (our inference): two live sessions, Haiku 5.5 for routine and Sonnet 5.6 for hard. Each keeps its own cache. Do not switch models inside one session.
- Public Sonnet 5.6 first-token figures conflict badly ([1.2 s](https://aihubmix.com/compare/claude-sonnet-5-6/claude-sonnet-5-5) vs [127.9 s](https://benchlm.ai/models/claude-sonnet-5-6), read 30 Dec) [L]. Measure with our own prompt.
- The 0.57 s is first text, not first tool call. Add time to write the arguments.

## 7. Voice control without a model

| Product | Matched directly | Names and numbers | Stop | Conf. |
|---|---|---|---|---|
| [Apple Voice Control](https://support.apple.com/guide/mac-help/use-voice-control-commands-mh40719/mac) | "Click <name or number>", the name alone, "Drag .. to .." | "Show names", "Show numbers", "Show grid" | "Stop listening" / "Start listening" | H |
| [Windows Voice Access](https://support.microsoft.com/en-us/accessibility/windows/voice-access/voice-access-command-list) | "Click <name>", "Undo that" | "Show numbers", then say the number | "Stop" ends scrolling or pointer motion; "Voice access sleep" or "Mute" | H |
| [Talon](https://talonvoice.com/docs/reference/voice-control.html) | Fixed grammar, "click <label>" | "Show names", "Show numbers" from accessible controls | "Stop listening" or "Go to sleep"; "Wake up" | H |

Pages read 30 Dec 2026. For us: match these first, offer numbers when two controls share a name, and keep "stop" outside any model (our inference).

## 8. Safety: wrong hearing and other voices

| Measure | Who | Source, date |
|---|---|---|
| Review request and a pause of a few seconds before sends or permanent deletes | Skydive | [OpenAI](https://openai.com/index/meet-skydive/), 14 Dec [H] |
| Stop button, Esc twice within 1 s, shortcut; moving the mouse takes over | Skydive | [docs](https://learn.chatgpt.com/docs/features/skydive), read 30 Dec [H] |
| Real-time safeguards on actions. Built for misuse; the page read says nothing on mishearing or bystanders | Skydive | [system card](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive), 14 Dec appendix [H] |
| "Is this for me?" check; asks before send, delete, payment, credentials; no answer means no | Freefall | [repo](https://github.com/walidboulanouar/freefall), 29 Dec [M] |
| Speaker check: 30 s enrolment, 10-50 ms per utterance, threshold 0.45; owner 0.6-0.9, others 0.0-0.3 (claim). Needs about 0.5 s of speech, so one-word commands may be dropped | SkydiveLight proposal, not shipped | [issue](https://github.com/skydivelight/SkydiveLight/issues/6), 28 Dec [M] |

For us (inference): speaker check for actions, but never for "stop"; show what was heard; prefer undo to confirmation.

## Not found
| Item | Searches or pages tried |
|---|---|
| Seconds from end of speech to first action for Skydive or Gemini; independent stopwatch test | "Skydive hands-on test measured latency seconds first click review"; launch page |
| Voice desktop control from Google, Anthropic, Microsoft or Apple, Oct-Dec 2026 | "voice control computer agent launch December 2026 Google OR Anthropic OR Microsoft OR Apple"; "Gemini Mac ... voice computer use"; "Microsoft Copilot Vision voice actions ... Apple Siri onscreen actions". Weak or old results only; not proof that none exists |
| Wispr voice actions on the computer | "Wispr Flow December 2026 voice actions computer control latency" |
| Indonesian function-calling score for any model | "Indonesian function calling benchmark small language model 2026"; "LFM2.5 ... Indonesian" |
| Sub-2B action model measured on an M1 | "on-device function calling model ... Apple M1 benchmark 2026" |
| Official Claude time to first token; time to first tool call | "Claude Agent SDK time to first token warm session"; "Haiku 5.5 Sonnet 5.6 ... time to first token" |
| Agent SDK or Claude Code option for eager input streaming | SDK reference read only in its first 100,000 of 350,442 characters |
| Undo of a wrong speculative GUI click | "voice agent acts while user is still speaking ... rollback"; "speculative actions agents 2026" |
| Not checked | FunctionGemma official model card; Apple Foundation Models; full text of arXiv 2607.28399 and 2610.09683 (PDF unreadable) |
