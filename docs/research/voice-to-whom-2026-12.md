# Is this utterance for me? Addressee and turn-taking research (December 2026)

All sources read on 2026-12-30. "undated" means the page shows no date. Marks: **[vendor]** = the maker's own figure, not checked by others. **[search only]** = seen in a search summary, page not opened. **[my view]** = reasoning, not measured. Pages were read through an automatic summary, so check the source before quoting a number elsewhere.

## Summary

No single signal solves this. Text alone is weak when other people talk, no tested Indonesian addressee model was found, and the audio-only figures found are English. Use a cheap chain with three outcomes: **send**, **hold on screen**, **ignore**.

## Comparison of ways to decide "is this for me"

The last three columns are **[my view]** unless a number is given.

| Way | How it works | Measured quality | Delay | Cost | Friend talks to owner | Owner talks to friend | TV |
|---|---|---|---|---|---|---|---|
| A. Name required | Send only if "manager" or the name is in the text | Not found for this use | None | Free | Ignored (good) | Ignored unless the friend is told about "manager" | Mostly ignored; the word "manager" on TV passes. Also: owner forgets the name, ASR misspells it |
| B. Window after an answer | For a few seconds after the agent speaks, no name needed | Not found | None | Free | Passes if inside the window | Passes if inside the window | Passes if inside the window |
| C. Small LLM judges text + last turns | yes / no / unsure | Weak without speaker cues: 49% turn-taking on bare transcripts vs 98% with perfect speaker labels (section 2) | about 1 s; none extra if merged with the fast answer | One Claude call per utterance | Often passes if the words sound like a request | Catches clear chat; misses "can you send it tomorrow?" | Catches narration; dialogue with requests can pass |
| D. Audio classifier before ASR | Sound of the voice: device-directed or not | F1 0.86, English, 38 ms (SAS); weights not released | tens of ms | No usable open model found | Depends on his voice and distance | Main case it targets (speaking style) | Not measured for our setup |
| E. Audio + text + history model | Apple-style multimodal LLM | EER 39% better than text-only (Apple) | Not found | Needs training data; no open weights found | Should beat C and D; not tested on this case | Same | Same |
| F. Speech-to-speech model stays silent itself | Gemini "proactive audio", or a local full-duplex model | Open local models: 4% to 93% correct silence | Real time | Paid cloud, or hardware above 8 GB | Unreliable | Unreliable | Unreliable |
| G. Show, do not send | Unsure text stays on screen with "Send" | Not measured | One tap, only when unsure | Free | No harm: nothing runs | No harm | No harm; needs a cap on the list |

## Recommended combination [my view, not tested]

1. Speaker and echo signals from the other research come first. They matter most (section 2).
2. Free rules: push to talk or a name in the text means send. Empty text, a cough, or only "hm/ya/oke" with no open question means ignore. Mute means nothing is processed.
3. Everything else goes to the judge (C) with: last turns, whether the agent just asked something, seconds since it spoke, speaker match. Merge it with the fast answer call, so a "for me" utterance costs no extra second.
4. The window (B) and the name (A) only **lower the bar**. Neither is required, and the window alone never sends.
5. **Unsure is never executed** (G). The manager can act, so a wrong send costs more than one tap. The held line fades by itself and asks nothing.
6. Every sent line can be cancelled or marked "not for you". Keep those marks locally as the first Indonesian test set.
7. End of turn: try Smart Turn v3.2 next to the current rule. Interruption: lower or pause the voice first, decide after about 0.5 s (section 4).

**Why this beats the name alone:** the name is precise but must be said every time, and fails when ASR misspells it. Here it is a shortcut, not a gate.

**Still unproven:** judge accuracy on Indonesian and mixed speech; accuracy of tinyASR text as judge input; whether 1, 3 and 4 together handle a friend talking; Smart Turn in the browser; all thresholds and word lists. Measure false sends per hour with TV on and with a friend, and missed commands. TV for hours means many judge calls, so measure that too.

## 1. Device-directed speech / addressee detection

- **SAS** (arXiv v1, 2026-04-09; a company paper, treat as **[vendor]**): audio-only F1 0.86 (precision 0.89, recall 0.83), with camera F1 0.95; 38 ms median; under 20 MB; ARM CPU. English evaluation only, private test set, weights not released: **cannot be used**. In its ambient setting about 8% of speech segments were for the device. https://arxiv.org/html/2604.08412
- **Apple, follow-ups** (2024-11): an LLM that sees the first request cuts false alarms 20-40% at 10% false rejects, using ASR text and ASR uncertainty. Closest to our design. https://machinelearning.apple.com/research/device-directed
- **Apple, multi-signal LLM** (date not read, **[search only]**): audio + text + confidence; EER 38.9% better than text-only, 20.5% better than audio-only. https://machinelearning.apple.com/research/llm-device-directed-speech-detection
- **Amazon** (2021-11-18): Conversation Mode fuses head orientation and audio; ambient false wakes down 80% against a visual-only model. **[vendor]** https://www.amazon.science/blog/new-alexa-feature-enables-natural-multiparty-interactions
- **Amazon Alexa+ follow-up mode, 2026 method or numbers:** not found.
- **Google** (undated): proactive audio lets Gemini "decide not to respond"; always on for Live 3.8 and 4, optional on 2.5 Flash Live; Indonesian is a listed Live language. No accuracy on that page. Paid cloud. https://aistudio.google.com/docs/live-api/capabilities
- **OpenAI** (undated): a prompt-level pattern, see section 2. Detector accuracy: not found. https://developers.openai.com/api/docs/guides/voice-prompting
- **VGBench** (2026-09-26): six audio LLMs rarely hold back when the speaker changes (best 14%); the raw models handle side-talk correctly only 32-41% of the time (Gemini-3.8-flash 32.4%). A trained gate reaches 91.3% on speaker switch but 68.4% on side-talk. Language not stated. https://arxiv.org/html/2609.32536
- **Open addressee model or data for Indonesian:** not found. Searches: "device-directed speech detection dataset open model huggingface 2026 addressee Indonesian"; "arXiv 2026 addressee detection LLM not addressed voice agent benchmark false accept side conversation TV". Indonesian hits were ASR datasets only.

## 2. A language model as judge

- **MP-Bench** (2026-09-11): in a game where the agent must work out from context when to answer, realtime agents score 46-53% (chance 50%). A text pipeline on transcripts without speaker labels scores 49.22%; with perfect speaker labels 98.44%. No false-response rate in the part read. https://arxiv.org/html/2609.13076
- **Addressee benchmark** (v2 2025-03-18): GPT-4o 80.9% where chance is 80.6%, on human multi-party talk. https://arxiv.org/html/2501.16643
- **"Who is talking to the agent?"** (2026-10-06): models of 24B and more (no small ones; latency not reported). Clear turns 98.6-99.5% correct (two models). On ambiguous "trap" turns about 55-70% without an extra cue. With a "who looks at whom" line, cases where the cue is right reach 96-99% but cases where it misleads fall to 6-15%: the model trusts the cue far too much, and a warning barely helps (to 18%). So pass speaker scores as weak evidence and keep hard rules outside the model. https://arxiv.org/html/2610.07732
- **Error rate and delay of a small model on "for me / not / unsure" in Indonesian:** not found. Searched: "small LLM classify utterance addressed to assistant prompt accuracy latency 2026 Claude Haiku OR GPT-mini OR Qwen side conversation gate".
- **Silent token in realtime interfaces** (OpenAI, undated): a no-op tool `wait_for_user` with no parameters, for "silence, background noise, hold music, TV audio, side conversation" and speech not addressed to the assistant; do not answer after calling it. Unclear speech is a separate case: do not guess. https://developers.openai.com/api/docs/guides/voice-prompting
- **GPT-Live guide** (undated): "Respond when the user asks about [topic] or addresses you directly. Otherwise, keep listening." and "Do not treat a cough, music, or nearby conversation as a new request." https://developers.openai.com/api/docs/guides/live-prompting.md

**Starting prompt [my view, untested].**
"You are <name>, a voice assistant that runs the owner's projects. The microphone is always open: the owner also talks to friends, and TV may play. Given the last turns and a new transcript (Indonesian or English, may contain ASR errors), answer FOR_ME, NOT_FOR_ME or UNSURE. If unsure, say UNSURE. After FOR_ME, give the reply."
Examples: after "Mau saya jalankan testnya?", "iya, jalankan" = FOR_ME. "Bro, udah makan belum?" = NOT_FOR_ME. "Besok kirim aja" with no context = UNSURE.

## 3. End of turn

| Model | Size / runs on | Licence | Indonesian | Verdict |
|---|---|---|---|---|
| Smart Turn v3.2, audio (undated) | about 8M parameters, 8 MB int8 ONNX; CPU from 10 ms **[vendor]** | BSD-2-Clause | Yes, 23 languages | Usable. Browser support not stated |
| Namo v1 Indonesian, text (card cites 2025) | about 135 MB; under 15 ms **[vendor]** | Apache 2.0 | Yes | Usable; test it on tinyASR text |
| LiveKit v1.1-mini, audio | local CPU, about 310-340 MB RAM | LiveKit Model License: only with LiveKit Agents | Yes, 14 languages | **Cannot be used** unless the product adopts LiveKit Agents |
| LiveKit v1.1 | LiveKit cloud | paid beyond allowance | Yes | Not suitable (paid service) |
| TEN Turn Detection | 8B, GPU example (card cites 2025) | Apache 2.0 | No (English, Chinese) | Not usable |
| UltraVAD | size and licence not read | not checked | Scored for `id` in eot-bench | **Cannot be used** until the licence is checked |

Sources: https://github.com/pipecat-ai/smart-turn ; https://huggingface.co/videosdk-live/Namo-Turn-Detector-v1-Indonesian ; https://docs.livekit.io/agents/logic/turns/turn-detector/ ; https://huggingface.co/livekit/turn-detector/blob/main/LICENSE ; https://huggingface.co/TEN-framework/TEN_Turn_Detection

- **Indonesian results in eot-bench** (LiveKit's own benchmark, **[vendor]**, undated). Delay at 5% wrong cut-offs: LiveKit v1.1 755 ms, v1.1-mini 873 ms, UltraVAD 939 ms, Smart Turn v3.2 945 ms, silence-only VAD 1100 ms. At 10%: 481, 630, 741, 748, 800 ms. So Smart Turn gains only about 50-150 ms over silence here. https://raw.githubusercontent.com/livekit/eot-bench/main/output/livekit__eot-bench-data__validation__min_silence_100ms/language_comparison/report.md
- **Caveat** (2026-12-10): gains on this benchmark only partly carry over to independently recorded calls (English test). https://arxiv.org/html/2612.17185
- **Sources disagree:** Namo's Indonesian card says 87.12% accuracy; its multilingual card says 90.22% on 971 samples **[search only]**. https://huggingface.co/videosdk-live/Namo-Turn-Detector-v1-Multilingual
- Newer research (2026-10-29) on frozen speech encoders covers no Indonesian. https://arxiv.org/html/2610.39755

## 4. Interruption

- **LiveKit adaptive** **[vendor]** (release 1.5.0, 19 March, year not shown): 86% precision, 100% recall at 500 ms of overlap; rejects 51% of VAD false positives. Audio model that needs LiveKit cloud keys: not for us. https://github.com/livekit/agents/releases/tag/livekit-agents@1.5.0 ; https://docs.livekit.io/agents/logic/turns/adaptive-interruption-handling/
- **Sources disagree:** an outside test (2026-11-14, Spanish, default settings, 15 calls per system) saw LiveKit stop on 21 of 22 backchannels, Pipecat 26 of 28, GPT-Live 20 of 29. Whether the adaptive mode was active is not stated. Cough not tested. https://arxiv.org/html/2611.19118
- **LiveKit defaults worth copying** (undated): interrupt after 0.5 s of speech; call it false after 2.0 s and resume where it stopped. https://docs.livekit.io/agents/logic/turns/tuning/
- **Krisp IP v1** **[vendor]** (2026-05-06, updated 2026-12-01): false positives 5.9% vs 66.3% for plain VAD; a **minimum word count** gets 3.6% and 0% on non-verbal sounds but takes 1.5 s vs 0.8 s. English only. Paid SDK: not recommended; the word-count result is the useful part. https://krisp.ai/blog/voice-ai-turn-taking-interruption-prediction/
- **OpenAI semantic_vad** (undated): judges from the words whether the user finished; eagerness low / auto (= medium) / high. It is end of turn, not a backchannel measure. Timeouts and accuracy not on that page. https://developers.openai.com/api/docs/guides/realtime-vad
- **Full duplex** (AmphionLive 9B, 2026-12-08): keeps talking through 92.9% of backchannels, but still answers 88% of side conversations. https://arxiv.org/html/2612.13684

**Proposed for this product [my view, untested]:** voice heard while speaking: lower or pause, do not stop. Stop words ("stop", "tunggu", "berhenti", "bukan") stop at once. Only "hm, ya, iya, oke, sip, he'eh" or no text: resume. Otherwise wait for a few words and ask the judge. If the agent asked a yes/no question, "ya" is an answer, not a backchannel.

## 5. Screen and correction

**Proposed [my view]:**
- Always visible state: Listening / Hearing you / Thinking / Speaking / Paused / Muted, with one-click mute and pause.
- Live lines: **sent** (with Cancel) and **heard, not sent** (greyed, with Send, fades, capped list).
- Hold-a-key push to talk next to hands-free. A spoken "diam dulu" pauses listening, with a button to resume.
- Name: optional shortcut that skips doubt. Window after an answer: show it while open.
- No setting is needed at first run.

**What products do and users complain about:**
- Claude voice mode added hands-free and push-to-talk (2026-06-17; Indonesian not listed, third-party news). https://dataconomy.com/2026/06/17/anthropic-claude-voice-mode-multilingual-push-to-talk/
- ChatGPT voice still disrupted by cars, clocks, doors; "Sorry, I heard background noise" interruptions and lost context (user forum, 2026-06-24). https://community.openai.com/t/feature-request-major-improvements-to-voice-mode-audio-handling-scene-awareness/1384660
- Noise cuts the spoken reply and it never resumes, even when the transcript is empty (bug report, 2026-11-05). https://github.com/getpaseo/paseo/issues/8869
- Alexa+ joins household conversations even with follow-up mode off (one user's post, about September 2026, **[search only]**). https://chrisrbailey.medium.com/has-amazon-made-alexa-worse-5897e9bf4f20
- "Tap to send" in a shipping product, or a study of held-utterance screens: not found.

## 6. Local speech-to-speech on 8 GB with Indonesian

**Answer: none found. Do not replace the chain.**

| Model | Indonesian speech | Memory | Licence of weights | Verdict |
|---|---|---|---|---|
| MiniCPM-o 4.5 (2026) | No (English, Chinese) | int4 about 11 GB; Mac full duplex needs M4 Max 24 GB | Apache 2.0 | Does not fit |
| AmphionLive (2026-12-08) | No (10 languages) | Not stated; run on an A100 | Not found in the text read | **Cannot be used** |
| NemotronLabs VoiceChat (v2 2026-10-01) | No (English) | about 10.6B; timed on H100 | Not stated in paper | **Cannot be used** |

https://huggingface.co/openbmb/MiniCPM-o-4_5 ; https://arxiv.org/html/2612.13684 ; https://arxiv.org/html/2609.21967

- Staying silent is poor too (Duplex-MPE, v2 2026-11-02): correct silence MiniCPM-o 93%, Voila 84%, Freeze-Omni 82%, Moshi 28%, PersonaPlex 4%. https://arxiv.org/html/2609.31948
- GoTo's 27B Indonesian model (2026-10-19, **[search only]**) is text only and too big. https://technode.global/2026/10/19/goto-releases-27b-indonesian-language-model/
- Searches tried for Indonesian: "speech-to-speech full-duplex model Indonesian local 2026 open weights 8GB"; "full-duplex speech Indonesian 2026 arXiv spoken dialogue model Bahasa Indonesia"; "model suara-ke-suara bahasa Indonesia 2026 speech-to-speech lokal full-duplex rilis Sahabat-AI OR Qwen Omni Indonesian speech output". Hugging Face was not browsed model by model.

## Limits of this research

30-minute cap. Several documentation pages are undated. Long papers were read only up to the first 100,000 characters. Not checked: Smart Turn or Namo on tinyASR output, Moshi and PersonaPlex licences, Alexa+ release notes.
