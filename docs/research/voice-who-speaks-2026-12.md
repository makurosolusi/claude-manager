# How can a web voice conversation react only to its owner's voice? (research, 2026-12-30)

All pages were accessed on 2026-12-30. "n.d." means the page showed no date. Nothing was run or measured by us.
Marks: **[S]** = read only as a search summary, the page was not opened (check before relying on it). **[V]** = the maker's own claim or benchmark. **[P]** = preprint, not known to be peer reviewed.

## Short answer

No free component was found that is proven to do this in production. The parts exist, but none has published results for Indonesian, for an M1, or for a TV or ringtone in this setting.
A voice print alone cannot judge a very short interruption. In the one test found on real agent calls, error rates on short audio were about 30 percent or worse ([arXiv 2611.09516](https://arxiv.org/html/2611.09516v1), 2026-11-06, [P], one author).
So the decision must use several cues: echo removal first, then speech detection, then the voice print on 1 second or more of audio.

## Three best building blocks

| Name | What it does | Size | Licence | Where it runs | Evidence | Risk |
|---|---|---|---|---|---|---|
| CAM++ speaker embedding (WeSpeaker VoxCeleb `CAM++_LM`, ONNX) with sherpa-onnx | Says whether a speech segment sounds like the owner | 29.3 MB | Weights CC BY 4.0 per [WeSpeaker docs](https://github.com/wenet-e2e/wespeaker/blob/master/docs/pretrained.md) (n.d.), Apache-2.0 per [model card](https://huggingface.co/Wespeaker/wespeaker-voxceleb-campplus-LM) (n.d.). Both allow commercial use; keep the attribution | Local server (recommended). Browser only through a community wrapper | [Model file](https://api.github.com/repos/k2-fsa/sherpa-onnx/releases/tags/speaker-recongition-models) (2026-12-07); lab EER for the CAM++ design, not this exact file, 15.7 / 5.9 / 2.2 % at 0.5 / 1 / 2 s ([arXiv 2611.15288](https://arxiv.org/html/2611.15288), 2026-11, [P]) | Much worse on real calls; Indonesian and M1 speed untested |
| VoxLock (causal target-speaker extraction) | Keeps one voice and removes other voices, from a 3 s sample | 74 MB int8, 27M parameters | Apache-2.0 on the [model card](https://huggingface.co/arbazsiddiqui/voxlock) (n.d., paper dated 2026-10-29) | Local server, ONNX Runtime, one CPU thread | [arXiv 2610.40727](https://arxiv.org/html/2610.40727) (2026-10-29, [P][V]): background words leaked 9 in 85 minutes, against 5,674 unprocessed | English only, very new, one author's numbers, 61-77 % of a Xeon thread |
| LocalVQE (neural echo canceller fed with the played audio) | Removes the agent's own voice from the microphone signal | 203K parameters, 3 MB (echo only); 5-19 MB joint models | Weights Apache-2.0 ([model card](https://huggingface.co/LocalAI-io/LocalVQE), n.d.); the card states no separate code licence | Local server, or browser WebAssembly (GGML, not onnxruntime) ([demo page](https://localai-org.github.io/LocalVQE/), n.d., [S]) | Card: far-end echo reduction (ERLE) 11-15 dB echo-only, 41-51 dB joint; 19 times real time on a Ryzen 9 for echo-only [V] | No independent test; reference and microphone must be time-aligned in the browser |

## Recommended combination

1. Keep the browser echo cancellation. Measure on the Mac whether it removes the agent's own local playback. If it does not, add LocalVQE with the text-to-speech audio as reference.
2. Update Silero from v5 to the current v6 release (MIT, [licence](https://github.com/snakers4/silero-vad/blob/master/LICENSE), n.d.). This is the cheapest gain against noise (section 3).
3. In the local server, compare the transcript of a captured segment with the text the agent is saying. Drop it when they match. This costs no model.
4. In the local server, score each segment with CAM++ against the owner's vectors. For an interruption, lower the reply at once (as today), and stop it only when 1 to 1.5 s of speech passes. Otherwise raise it again.
5. Learn the voice only from button-pressed dictation. Until enough good audio exists, behave exactly as today, so the owner is never locked out.
6. Show rejected speech greyed out with one click "that was me" that sends it. Nothing is silently lost, and the click teaches the profile.
7. Add VoxLock later, only for the case "TV talks while the owner talks", after it passes a test on this Mac in Indonesian.

**Still unproven:** accuracy of any voice print on Indonesian; accuracy on this product's short turns, phones and microphones; speed and memory on an M1 8 GB beside other programs; whether Chrome cancels local playback on each system; LocalVQE and VoxLock quality outside their authors' tests; false alarms on ringtones and notifications; effect of a cold. The 1 to 1.5 s threshold is our proposal from the numbers in section 1, not a tested value.
**First step before building:** record the owner, a second person, the TV, ringtones and the agent's voice on the real devices, and measure steps 1 to 4 on those recordings.

## 1. Speaker verification on short speech

**Models and licences**
- CAM++: ONNX files of 28-30 MB; ERes2Net: 26-221 MB; TitaNet small 40 MB, large 101 MB; WeSpeaker ResNet34 26.5 MB ([sherpa-onnx release](https://api.github.com/repos/k2-fsa/sherpa-onnx/releases/tags/speaker-recongition-models), files dated 2024-10-14 to 2026-12-07).
- WeSpeaker VoxCeleb weights: CC BY 4.0 per docs, Apache-2.0 per some model cards (see table). The same conflict is raised in [issue 472](https://github.com/wenet-e2e/wespeaker/issues/472) (n.d., [S]). Toolkit code is reported as Apache-2.0 [S]. The sherpa-onnx code licence was not checked; check it before shipping.
- SpeechBrain ECAPA-TDNN: Apache-2.0 ([card](https://huggingface.co/speechbrain/spkrec-ecapa-voxceleb/blob/92ad335f481b0e92285b5a2f1811a34b062bd76b/README.md), n.d., [S]).
- TitaNet large: CC BY 4.0 ([card](https://huggingface.co/nvidia/speakerverification_en_titanet_large/blob/main/README.md), n.d., [S]).
- TitaNet small: the [NVIDIA page](https://catalog.ngc.nvidia.com/orgs/nvidia/nemo/models/titanet_small/-) (n.d., [S]) only refers to the NeMo Toolkit licence. Treat as **cannot be used** until confirmed.
- 3D-Speaker ERes2Net and CAM++ weights: weight licence not found (the ModelScope page could not be read). **Cannot be used** until confirmed.
- ReDimNet2: 1.1M to 12.3M parameters, repository MIT, weight licence not stated separately ([repo](https://github.com/PalabraAI/redimnet2), n.d., "Interspeech 2026"). **Cannot be used** until confirmed. A [conversion card](https://huggingface.co/causal/redimnet2-b3-vb2-vox2-cnc2-lm-mlx) (n.d., [S]) also warns that training-data terms may limit use. ONNX exports seen are from third parties ([example](https://huggingface.co/ne0xlabs/redimnet2-onnx), n.d., [S]).

**Runs in the browser?** The npm `sherpa-onnx` package ships only the Node WebAssembly build ([project note](https://github.com/espetro/dits/pull/40), n.d., [S]). A community wrapper, [sherpaw](https://github.com/shinohara-rin/sherpaw) (n.d., [S]), does speaker identification in the browser with CAM++. A ready transformers.js route: not found.

**Error rate by length** (equal error rate, EER, in percent, on VoxCeleb1-O; lower is better; [arXiv 2611.15288](https://arxiv.org/html/2611.15288), 2026-11, [P]; enrollment length not stated)

| Model | 0.5 s | 1 s | 2 s |
|---|---|---|---|
| ECAPA-TDNN | 18.6 | 7.4 | 2.9 |
| CAM++ | 15.7 | 5.9 | 2.2 |
| ERes2Net | 12.4 | 5.5 | 2.6 |
| ERes2NetV2 | 11.3 | 4.9 | 2.1 |
| ReDimNet-B4 | 11.3 | 4.2 | 1.6 |

**Sources disagree (protocols differ):**
- ERes2Net at 2 s is 3.28 % and ERes2NetV2 is 1.48 % in [arXiv 2406.02167](https://arxiv.org/html/2406.02167) (2024-06-04), against 2.6 and 2.1 above.
- ECAPA at 1 s with 5 s enrollment is 4.84 % in [DAME, arXiv 2601.13999](https://arxiv.org/html/2601.13999) (2026-01), against 7.4 above and 18.4 % for a WavLM front end in [arXiv 2609.25007](https://arxiv.org/html/2609.25007) (2026-07-26, [P]).
- Real calls ([arXiv 2611.09516](https://arxiv.org/html/2611.09516v1), [P]), 700 ms crops: TitaNet-Small 31.5 %, CAM++ 32.6-34.1 %, ECAPA 51.4 % (chance level). Full segments are only slightly better (30.6 / 31.3-31.8 / 51.3). The author advises raw audio (not denoised) and a threshold favouring precision (about 0.33 or higher for TitaNet-Small).

**Languages:** results on Indonesian speakers were not found. Search: "speaker verification Indonesian cross-lingual EER VoxCeleb". Speaking another language than at enrollment is reported as harder ([arXiv 2610.11099](https://arxiv.org/html/2610.11099v1), 2026-10, [S]).

**Time per check:** M1 figures were not found. Other hardware: CAM++ about 102 ms per utterance on a Pixel 6 with 4 threads ([card](https://huggingface.co/ldov/campplus-zh-en-onnx), n.d., [S]); 32.5 ms median on one Xeon thread ([pull request](https://github.com/sunososobro-hub/tinglongwu/pull/2239), n.d., [S]).

## 2. Personal VAD and target-speaker extraction

**Personal VAD (speech detector tied to one person)**
- Google's [Personal VAD](https://arxiv.org/abs/1908.04284) (2019) and [2.0](https://arxiv.org/abs/2204.03793) (2022) describe the method. A reproduction, [personal-vad 0.2.1](https://pypi.org/project/personal-vad/0.2.1/) (n.d., [S]), uses TFLite; its weight licence was not checked, so **cannot be used** yet.
- [fclearner/Personal-vad-2.0](https://github.com/fclearner/Personal-vad-2.0) (n.d., [S]): PyTorch, no ONNX seen, weight licence not checked: **cannot be used** yet.
- [Foreground VAD, arXiv 2609.19856](https://arxiv.org/html/2609.19856) (2026-09-17, [P]): 0.6M parameters, fires for the dominant speaker without enrollment. No code or weight release stated: **cannot be used**. Its two latency figures disagree (1-2 ms and 11-22 ms per frame). "Dominant" is not the same as "owner".

**Target-speaker extraction (removes other voices)**
- VoxLock ([paper](https://arxiv.org/html/2610.40727), [code](https://github.com/arbazsiddiqui/voxlock), [card](https://huggingface.co/arbazsiddiqui/voxlock)): usable. Int8 on one Xeon 2.2 GHz thread: 110 % at 20 ms chunks (too slow), 77 % at 40 ms, 61 % at 80 ms, plus 24 ms delay. Word error rate on real meetings fell from 43.0 to 10.6 %. With no background voice, it rose from 3.82 to 5.36 % in the phone-call scenario. TV and the agent's own echo were not evaluated. Its automatic sample fails if another voice dominates the first seconds, so give it the owner's own sample.
- Licence note: the paper says the base weights are Apache-2.0. The card also lists a WeSpeaker ECAPA base model, which the WeSpeaker docs put under CC BY 4.0.
- [voiceprint-focus](https://github.com/Ximo0519/voiceprint-focus) (n.d., [S]): streaming ONNX, weights "Research Use Only": **cannot be used**.
- [OpenSpeakerBeam-SS](https://github.com/helloooideeeeea/OpenSpeakerBeam-SS) (n.d., [S]): weights and licence not confirmed: **cannot be used** yet.
- [REAL-TSE challenge paper](https://arxiv.org/pdf/2607.15198) (2026-07, [S]): the current research baseline family is causal BSRNN, the one VoxLock builds on.

## 3. Speech against other sounds

- **Silero:** on the noise set ESC-50 (accuracy on non-speech clips), v6 0.87, v5 0.61, TEN VAD 0.42; on private noise 0.71, 0.44, 0.47 ([Silero quality page](https://github.com/snakers4/silero-vad/wiki/Quality-Metrics), 2026-03-26, [V]). No music figures.
- Releases ([list](https://github.com/snakers4/silero-vad/releases), no years shown): v6.0 (26 Aug) names "music with human voice-like instruments" as a known issue; v6.3 (23 Nov) reports fewer false positives on non-speech. v6.3 changed and removed some ONNX files. It is reported slightly stricter at the same threshold ([S]), so check thresholds again.
- **FireRedVAD:** Apache-2.0 ([weights card](https://huggingface.co/FireRedTeam/FireRedVAD), 2026-03), about 0.6M parameters, 2.2 MB, ONNX folder, streaming VAD; a separate non-streaming model labels speech, singing and music ([repo](https://github.com/FireRedTeam/FireRedVAD), 2026-03-03). False alarms on FLEURS speech: FireRed 2.69 %, Silero 9.41 %, TEN 15.47 % ([report 2603.10420](https://arxiv.org/pdf/2603.10420), 2026-03, [V][S]; Silero version not confirmed). This set is read speech, not music.
- **TEN VAD:** Apache-2.0 with extra conditions that forbid competing with Agora and limit third-party development ([LICENSE](https://github.com/TEN-framework/ten-vad/blob/main/LICENSE), n.d.). Do not use it in this product.
- [arXiv 2610.14607](https://arxiv.org/html/2610.14607) (2026-10-14, [P]) compares TEN and Silero in noise but gives no false-alarm rate on music.
- **Sound taggers:** CED-tiny, 5.5M parameters, Apache-2.0, 48.1 mAP on AudioSet ([card](https://huggingface.co/mispeech/ced-tiny), paper 2023-08-23). sherpa-onnx runs CED with 527 sound classes ([docs](https://k2-fsa.github.io/sherpa/onnx/javascript-api/examples/audio_tagging.html), n.d., [S]). Its accuracy on phone ringtones and notification sounds: not found.
- **Measured false alarms on ringing or music for these detectors: not found.** Searches: "TEN VAD vs Silero v6 vs FireRedVAD false alarm music noise 2026", "silero-vad v6.2 release music ringtone false positives", "CED YAMNet ringtone audio tagging ONNX browser".
- A ringtone or TV voice that passes the detector should still fail the voice print. This is our inference, not measured.

## 4. The agent's own voice

**Chrome**
- Since Chrome 141, `echoCancellation` also accepts `"all"` (remove all system audio) and `"remote-only"` (only WebRTC peer audio) ([Chrome blog](https://developer.chrome.com/blog/chrome-141-beta), 2025-09-04; [MDN](https://developer.mozilla.org/en-US/docs/Web/API/MediaTrackConstraints/echoCancellation), 2026-10-08). With plain `true` the browser decides; MDN says it should try to remove as much as `"all"`.
- Planned for Windows, Mac, Linux, ChromeOS and Android; no signal from Safari ([intent to ship](https://www.mail-archive.com/blink-dev@chromium.org/msg14462.html), 2025-08-22).
- **Conflict on local playback:** an older [issue](https://github.com/webrtc/samples/issues/1243) (n.d., [S]) says Chrome cancelled only peer-connection audio, not an audio element or Web Audio. MDN's wording suggests more. Current behaviour per system was not confirmed: measure it.
- **`"all"` on macOS is risky:** projects report about 170 ms extra delay, a permission error or a silent microphone ([PR](https://github.com/mazzucci/ebbfall/pull/546), n.d., [S]). Chromium [issue 479234114](https://issues.chromium.org/issues/479234114) could not be read.
- Desktop Chrome now uses a small neural residual-echo model by default. On a synthetic test set, median far-end-only suppression rose from 19.8 to 27.0 dB ([webrtcHacks](https://webrtchacks.com/chrome-neural-echo-cancellation/), 2026-10-06). Edge, Electron, Safari and Firefox do not get it.

**Safari, iOS, Android**
- WebKit [bug 326286](https://bugs.webkit.org/show_bug.cgi?id=326286) (2026-10-04, open): playback crackles with echo cancellation on, iOS 26.2 to 27. One commenter says 27.2 fixes it (2026-11-23).
- Android Chrome is reported to rely on the phone's own canceller and to switch to call audio mode ([PR](https://github.com/nwverse/persona/pull/38278), n.d., [S]). Measured quality on Android and iOS: not found.

**Native ways (the server would have to own microphone and speaker; this does not help a phone browser)**
- macOS voice processing (`setVoiceProcessingEnabled`). One [field report](https://barock.dev/2026/04/22/why-your-ios-voice-agent-still-hears-itself) (2026-04-22, iOS, [S]) says residual echo remains.
- Windows: [`IAcousticEchoCancellationControl`](https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nn-audioclient-iacousticechocancellationcontrol) (n.d., [S]), support depends on the device.
- Linux: PipeWire [echo-cancel module](https://docs.pipewire.org/page_module_echo_cancel.html) (n.d.), which uses the WebRTC canceller.

**Neural cancellers:** LocalVQE (table above). Microsoft released no DeepVQE weights ([LocalVQE card](https://huggingface.co/LocalAI-io/LocalVQE), [S] for this point). DTLN-aec licence: not found.

**Does anybody reject the agent's voice by voice print or by the played signal?**
- By voice print: only a proposal was found ([teaport issue 527](https://github.com/Teaspoon-AI/teaport/issues/527), n.d., [S]). No tested product.
- By the played signal: that is what an echo canceller does.
- By the spoken text: several projects drop transcripts that repeat the reply ([voiceloop](https://github.com/todoforai/voiceloop), which claims zero self-interruptions with echo cancellation off [V][S]; [hermes-agent PR](https://github.com/NousResearch/hermes-agent/pull/127056), [S]).

## 5. Learning the voice without setup

- **Best primary source:** Apple's [Hey Siri article](https://machinelearning.apple.com/research/personalized-hey-siri) (2018-04-16). It starts with 5 spoken phrases, then adds accepted real utterances up to 40 vectors, and scores against all of them. Imposter audio added early can corrupt the profile. Vectors stay on the device; the audio is also kept there so profiles can be rebuilt after a model update. EER 4.3 % for its best network. Apple does use a setup step; we would replace it with dictation.
- **Proposed rules (our design, not tested):** take only button-pressed dictation, with the agent silent; skip segments under 1.5 s or with inconsistent voices; keep several vectors and a fixed early anchor set, to limit drift; record the model version with each vector.
- **Never learn from hands-free audio** unless it already scores clearly as the owner.
- **More than one owner:** published method for automatic addition: not found. Proposal: one profile per person, accept any match; add a second only after button dictation by a clearly different voice on several separate days.
- **Cold:** a [Common Cold Corpus study](https://www.researchgate.net/publication/415800343_Common_Cold_Corpus_Health-Aware_Robustness_Study_of_Modern_Speaker_Embeddings_Under_Physiological_Domain_Shift) (n.d., [P][S]) reports performance stays high, best EER 1.51 %, although embeddings shift.
- **Another microphone:** real channel conditions badly hurt some models ([arXiv 2611.09516](https://arxiv.org/html/2611.09516v1)). Proposal: keep vectors per input device and fall back to today's behaviour on a new device until learned. A combined cold-and-microphone study: not found.
- **Privacy:** Indonesian law UU 27/2022 article 4 lists biometric data as "specific" personal data ([text](https://pasal.id/peraturan/uu/uu-no-27-tahun-2022/pasal-4), 2022, [S]). Whether it names voice was not confirmed. This is not legal advice.
- **How products delete it:** Google removes voice models when Voice Match is turned off ([help](https://support.google.com/accounts/answer/16467537?hl=en&co=GENIE.Platform%3DAndroid), n.d., [S]). Here: keep vectors only in a local file readable by the user alone, never in browser sync, logs or git; offer one visible "forget my voice" button that also deletes kept audio.

## 6. What voice products do

| Product | "Only my voice" or background-voice removal | Open and free? |
|---|---|---|
| ChatGPT Voice | No. "Not yet optimized" for several speakers; suggests headphones and iPhone Voice Isolation ([help](https://help.openai.com/en/articles/20001274-chatgpt-voice), n.d., shown as recently updated) | No |
| Gemini Live | Not found | - |
| Alexa+ | Not found | - |
| Siri | Recognizes different users on HomePod ([support](https://support.apple.com/HT204753), n.d., [S]); an "only my voice" filter in conversation: not found | No |
| LiveKit | Adaptive interruption tells real interruptions from "mm-hmm" and noise; it is not owner recognition. Hosted model: self-hosted agents get a development allowance of 40,000 requests a month, then pay ([docs](https://docs.livekit.io/agents/logic/turns/), n.d., [S]). Background voice cancellation needs LiveKit Cloud ([docs](https://docs.livekit.io/transport/media/noise-cancellation/), n.d., [S]) | Framework open; these two parts are cloud services, not usable here |
| Krisp VIVA | Removes noise and other voices ([Pipecat docs](https://docs.pipecat.ai/pipecat/features/krisp-viva), n.d., [V] vendor claim) | No: vendor SDK with API key, open source not stated. Not usable |
| Pipecat | Offers Krisp; VoxLock ships its own Pipecat filter ([card](https://huggingface.co/arbazsiddiqui/voxlock)) | Framework and VoxLock: yes |

Searches without a result for Gemini Live and Alexa+: "Alexa+ Gemini Live Siri 2026 ignore TV only your voice"; "Google Home Gemini Voice Match delete, Alexa+ voice ID, Gemini Live background conversations"; "Siri iOS 2026 ignore other voices, Alexa+ background TV".
