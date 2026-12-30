# Barge-in root cause and design (T-877)

Goal: the owner can talk over a spoken reply on his own Mac mic and speakers, and the reply ducks then stops. Constraints: browser only, no new paid service, evidence before tuning.
Assumptions: the owner uses Chromium on macOS 15 with built-in speakers. The brain notes Ego Lite on the office iMac (`brain.md:21-22`); the exact version is not verified.

## 1. Root causes, ranked

**R1. The talk-over mic is dead or silent on macOS (confidence medium-high, about 60%).**
- `bargeStream()` asks for `echoCancellation: "all"` (`src/web/lib/conversation.mic.ts:28`). The normal turn mic asks for `true` (`conversation.loop.ts:137`).
- Chromium implements "all" with a system-loopback echo reference. It is on by default and built only for Windows and Mac:
  - `kSystemLoopbackAsAecReference` is `FEATURE_ENABLED_BY_DEFAULT` ([media_switches.cc](https://raw.githubusercontent.com/chromium/chromium/main/media/base/media_switches.cc)).
  - The build option is `(is_win || is_mac)` ([media_options.gni](https://raw.githubusercontent.com/chromium/chromium/main/media/media_options.gni)).
- On macOS that loopback is a Core Audio tap gated by the "System Audio Recording" permission. A report on Chrome 155 for macOS (2026-11-16) says the track ended about 0.1 s later or delivered silence ([Stellarr PR #72](https://github.com/Arkazzae/Stellarr/pull/72)). Electron's docs note the same dead-stream behaviour ([desktopCapturer](https://www.electronjs.org/docs/latest/api/desktop-capturer)). There is also a Chromium issue titled "echocancellation='all' on macOS is unpredictable" (cited in `docs/research/full-duplex-barge-in-2026.md:14`).
- The code cannot notice this:
  - `openBarge` sets no `onended` handler (`conversation.loop.ts:267-269`); `listen` does (`:145`).
  - Nothing reads `getSettings()`, `readyState` or `muted`.
  - The result is prob 0 and rms 0, so `ownerSpeech` is false and the reply plays to the end.
- This fits all the facts: normal turns work, talk-over never does, and the synthetic proof replaced `getUserMedia`, so it skipped this exact path.

**R2. The echo-path gate locks shut when any echo reaches the mic (high confidence, given echo).**
- Echo of the reply is speech, so Silero scores it at 0.35 or above. `learn()` only takes ticks below `PROB_OFF` (`conversation.bargein.ts:98`), so it learns almost nothing while the reply sounds.
- `coupling()` therefore stays at `COUPLING_START = 1` (`:37`, `:103`).
- `ownerSpeech` then needs mic RMS above the peak-held digital play RMS ×1.5 (`:75`, `:91-94`), about 0.15–0.3. The file itself says the owner is about 0.02 (`:80-81`), so he can never cut in.

**R3. Thresholds were tuned on clean audio (medium).**
- The trigger needs `PROB` 0.8 for 500 ms with a 150 ms gap allowance, then 300 ms more (`:14`, `:18`, `:20`, `:24`).
- While the reply plays, the AEC3 suppressor plus `noiseSuppression` chop the near-end voice. Pipecat's default is confidence 0.7 with start 0.2 s ([dograh](https://www.dograh.com/hub/blogs/livekit-vad-vs-pipecat-vad)).

**R4. Main-thread ONNX drops frames (low, not measured).**
- `MAX_BACKLOG = 4` drops frames silently (`vad.probe.ts:8`, `:56`). A dropped frame breaks Silero's frame-to-frame context and lowers the probability.

**Ruled out or low:**
- Sample rate: the framer resamples any rate (`vad.probe.ts:13-29`).
- The worklet stopping: it is pulled through `ctx.destination` (`:89`).
- `LEVEL_TIMES`: it only applies when the model is off (`bargein.ts:74`).
- GAP/continuity rules: they are not a blocker.

**(a) Is the mic feeding the VAD during playback?**
- By code, yes, and the companion uses the same loop: `companion.layer.tsx:228,323` → `startConversation` (`conversation.app.ts:166`) → `playNext` → `openBarge` (`conversation.loop.ts:247`, `:258-270`) → `levelOf` (analyser + worklet, `conversation.mic.ts:37-43`) → `tick` → `bargeTick` (`conversation.loop.ts:364`, `:289-297`).
- Whether the stream is live at runtime is never checked.

**(c) Is there logging to watch it live?**
- In the app, none. There is only the `[vad]` failure warning (`vad.silero.ts:43`), the Settings line (`voice.status.tsx:121`) and `speechStops()` (`voice.stop.ts:58`).
- In the browser:
  - `chrome://media-internals` → Audio: the input stream and its effects.
  - `chrome://webrtc-internals`: the getUserMedia constraints, plus "diagnostic audio recordings" (an AEC dump).
  - Whether these exist in Ego Lite is not verified.

## 2. Design

**Getting the reply to the echo canceller (the root fix).**
- Ask for `echoCancellation: true`, never "all". The spec says `true` MUST cancel at least "remote-only", meaning peer-connection audio ([W3C](https://w3c.github.io/mediacapture-main/getusermedia.html)).
- Play replies as remote WebRTC audio so the canceller always has the reply as its reference:
  - Route: reply gain → `mouthTap(ctx)` analyser → `MediaStreamAudioDestinationNode` → `pcA` → `pcB` → a hidden `<audio>` element (its `srcObject`).
  - This is the documented pattern ([Inworld](https://docs.inworld.ai/realtime/usage/echo-cancellation)).
- Switch to the loopback only after `pcB` reaches "connected" and `audio.play()` has resolved. If that takes more than 2 s, stay on `ctx.destination` (mode "direct"). mDNS can block ICE in a loopback ([aicoworker #20](https://github.com/Neurons-AI/aicoworker/issues/20)).
- Opus quality: `sender.setParameters({encodings:[{maxBitrate: 64000}]})`.
- `mouthTap` needs no change: `conversation.out.ts` reconnects the analyser (`companion.mouth.ts:17-29`).
- Chrome-wide AEC (`kChromeWideEchoCancellation`, on by default for Win/Mac/Linux) may already cover direct Web Audio. The test measures both paths. The loopback is kept because it is the one reference every mode guarantees.

**VAD placement.**
- Keep the worklet framing and Silero; add a dropped-frame counter.
- Move inference to a Worker only if the test shows more than 2% drops (decide in task C).
- `@ricky0123/vad-web` runs the same Silero v5 on the same runtime and has no echo handling, so it is not worth adding.

**Interrupt policy (replaces `createEchoPath`). It mirrors LiveKit's `min_duration` / `min_words` / `resume_false_interruption`, where resume is the default ([LiveKit](https://docs.livekit.io/agents/build/turns/)).**
1. **Trigger:** prob ≥ 0.6 held for 250 ms (gaps up to 150 ms allowed) ducks the reply to 0.2, about −14 dB.
2. **Duck-and-see confirmation:** the echo falls with the duck; the owner's voice does not. Confirm when, within 400 ms after the duck, prob stays ≥ 0.6 and the mic RMS stays at or above 0.5× its pre-duck level. No confirmation within 1200 ms restores the volume.
3. **Cut = pause:** stop the source and keep `{id, buffer, offset}` and the queue. Do not tell the host yet.
4. **Transcript check when the turn's text arrives:**
   - Empty, under `MIN_SPEECH_MS`, or `echoOf(text, cutText)`: a false interruption. Resume from offset − 0.3 s and send nothing.
   - Otherwise: confirmed. Run `queue.cut()` and `stopAllSpeech({cut:true})`, then send with `INTERRUPT_MARK`.
- The host is told 0.5–1 s later than now; clips that arrive meanwhile wait in the queue.

**Fallbacks.**
- Push to interrupt: Space, Esc or a tap, which already exist (`bargein.ts:159`, `voice.stop.ts:49`).
- Headphones mode: the voice test stores the mode in localStorage `cm.voice.talkover` (`loopback` | `direct` | `headphones` | `off`). For `off`, open-mic talk-over is skipped and only tap/Space works.
- A spoken keyword: not recommended. It needs speech-to-text while the reply plays, and the transcript check already covers false triggers.
- Server-side VAD/STT: rejected. The server only gets the mic after the browser's echo canceller and has no reference signal. OpenAI Realtime and ElevenLabs also rely on the browser's WebRTC echo cancellation ([ElevenLabs](https://elevenlabs.io/blog/what-is-webrtc), [Forasoft](https://www.forasoft.com/blog/article/openai-realtime-api-voice-agent-production-guide-2026)).

**What to log.**
- Always:
  - `[barge] open` with the granted echoCancellation/AGC/NS, sampleRate, readyState, muted and the output mode.
  - `[barge] mic ended/muted` warnings.
  - One `[barge] reply` summary per reply: max prob, ticks ≥ PROB, and the furthest step reached (trigger, duck, confirm, cut, resume) or the gate that blocked it.
- With `localStorage cm.voice.debug=1`: a 10 Hz tick trace (rms, play, prob, step) in a 30 s ring buffer (`voiceTrace()`).

**Libraries:** none new; `RTCPeerConnection` is built in.

## 3. Plan

**Phase 1, run A and B in parallel. Agreed interfaces:**
- `createReplyOut(ctx, el): Promise<{ mode: "loopback"|"direct"; close(): void }>`
- `micReport(stream): { ec: string; agc: boolean|null; ns: boolean|null; rate: number|null; state: string; muted: boolean; label: string }`

**Task B: the reference (owns these files)**
1. `src/web/lib/conversation.out.ts` (new): the loopback above. Wait for connected and playing with a 2 s timeout, otherwise "direct". `close()` closes both peers and reconnects the analyser to `ctx.destination`.
2. `src/web/lib/conversation.mic.ts`: `bargeStream()` uses `echoCancellation: true` and drops the "all" retry; add `micReport`.
3. `test/conversation.out.test.ts` (new): fake peer connection that connects (→ loopback), that never connects (→ direct after 2 s), and `close()`.

**Task A: evidence (owns these files)**
1. `src/web/lib/voice.trace.ts` (new): debug flag, ring buffer, `traceTick` / `traceInfo`.
2. `src/web/lib/vad.probe.ts`: `stats(): {frames, dropped}`.
3. `src/web/lib/talkover.check.ts` (new): the test runner (section 4), built from pure measures (`echoDb`, `p95`, `verdictOf`) plus browser glue. It reuses `testVoice("here")`, `loadClip`, `levelOf`, `bargeStream`, `createBargeIn` and `createReplyOut`.
4. `src/web/components/voice.talkover.tsx` (new) and `src/web/components/voice.status.tsx`: a "Talk-over test" button, live prompts, the result list (reuses `CheckList`) and "Copy result (JSON)".
5. Tests: `test/talkover.check.test.ts`, `test/voice.trace.test.ts`.

**Phase 2: Task C, wiring and policy, after the owner runs the test (owns these files)**
1. `src/web/lib/conversation.loop.ts`:
   - `start()` calls `createReplyOut`; `end()` calls `close()`.
   - `openBarge` adds `onended` / `onmute` handlers and logs `[barge] open` with `micReport`.
   - The trace in `bargeTick`.
   - Cut becomes pause; `finishTurn` resumes or confirms.
2. `src/web/lib/conversation.bargein.ts`: remove `createEchoPath` and the coupling; add duck-and-see with the new `BARGE` values (PROB 0.6, TRIGGER 250, CONFIRM 400, GIVE_UP 1200, DROP 0.5). Tune the values to the test's numbers.
3. `src/web/lib/conversation.play.ts`:
   - `playClip(ctx, audio, done, id, from = 0)`.
   - `Playing.pause(): number` returns the offset in seconds.
4. Tests: `test/conversation.bargein.test.ts`, `test/conversation.bargein.loop.test.ts`, `test/conversation.harness.ts` (fake peer connection). Cases: echo that drops with the duck → restore; voice held through the duck → pause; echo transcript → resume; real words → host told.
5. Docs: update section 5 of `docs/research/full-duplex-barge-in-2026.md` with the measured result.

**Test command for every task:** `bun test test/conversation.* test/talkover.* test/voice.trace.test.ts`, then `bunx tsc --noEmit`.

## 4. Guided live test ("Talk-over test", Settings › Voice, about 60 s)

1. **Mic check (2 s):** open the mic exactly as the conversation does. Record the browser UA, the granted settings, and readyState/muted after 500 ms.
   - R1 probe: open a second mic with "all" for 2 s while a clip plays, and record readyState and RMS.
2. **Quiet (3 s):** "Stay silent." Measure the noise RMS and prob p95.
3. **Echo A/B (2 × 6 s):** "Stay silent." Play the `testVoice("here")` clip on loop, first direct, then through the loopback. For each path record:
   - echo dB = 20·log10(mic RMS / play RMS);
   - prob p95;
   - the share of ticks ≥ 0.6;
   - false triggers from the real detector.
4. **Talk over (10 s):** play on the better path. At 2 s show "Count aloud from 1 to 10 now." Record:
   - onset (first prob ≥ 0.5 after the prompt);
   - time to duck and time to cut;
   - the median owner prob during double talk;
   - dropped VAD frames.
5. **Verdict:** PASS when all of these hold:
   - the mic is live;
   - echo prob p95 < 0.5 on the chosen path;
   - no false triggers in step 3;
   - cut ≤ 1.5 s after onset.

   Otherwise FAIL with the first failing reason and a suggestion (headphones, or tap/Space). Save the mode, show the numbers, and offer JSON to paste to the manager.

## 5. Risks, rollback, estimate

**Risks:**
- The loopback cannot pair (mDNS): it falls back to direct, and the test shows it.
- Opus adds 40–80 ms of latency and a small subtitle drift.
- Ego Lite may differ from Chrome.
- During double talk the suppressor may still eat his voice; ducking eases this.
- Resume can glitch audibly.
- Safari is not covered (direct mode, best effort).

**Rollback:** turn off the existing "Interrupt by talking" switch (`speech.bargeIn`), set test mode `off`, or revert task C. Task B stays useful alone.

**Estimate:** A about 1 day, B about 0.5 day, C about 1–1.5 days, plus the owner's 2-minute test between phases.

## Revision (2026-12-22, after the owner's live test)

Live, talking over a reply only ducked it; it then played on at full volume. No speech-to-text call was made during any reply (`speech/usage.jsonl`), so the detector restored after the duck: the transcript check was never reached. Cause: confirmation needed 400 ms of unbroken speech whose 20 ms level stayed at half its pre-duck mean, with gaps of at most 150 ms. Real speech dips under that between syllables. On a recorded phrase, Silero still scored about 1.0 there, yet half of the tick phases restored.

Now (`conversation.bargein.ts`, `BARGE`):
- During the duck, speech (prob ≥ `SUSTAIN_PROB` 0.5) is summed across gaps.
- `CONFIRM_MS` (400) of it within the `GIVE_UP_MS` (800) window cuts the reply, as long as its mean level did not fall below `DROP` of the level before the duck.
- Otherwise the volume comes back: either a brief sound, or echo that fell with the duck.
- A cut is final at once: no pause, no wait for the transcript, and the host is told. The open mic, with its speech since he began, is his turn.
- An empty or echo transcript after a cut does not resume the reply; the loop listens on, and the next message is marked.
- Each duck logs one `[barge] decision` line with speechMs, meanProb, drop, the decision and its reason.

This supersedes steps 2–4 of the interrupt policy above. It also answers question 2: the host learns at once.

**Changed 2026-12-30 (T-2488):** a "cut" is no longer final at once. A friend, a ringtone or a TV ended the reply for good, so the confirmed voice now only pauses it:
- The clip keeps its place, the queue stays, and the host is not told. The open mic is his turn.
- His own words cut it for good, tell the host and mark the message. Held words ("Heard, not sent"), an echo or no words at all play it on, 0.3 s back.
- When live words work but none come, the turn ends after 1.2 s of quiet or 4 s of sound. The sound that paused it pauses it again only after 1 s of quiet, or after 10 s.
- A brief sound is written down while the reply stays ducked (at most 1.5 s): a stop word stops the reply. "Stop" over a reply never ends the conversation.
- Question 2 again: the host learns once the words are known.

## Questions for the owner
1. Which browser and version, and which speakers (iMac built-in)? This decides whether R1 can be confirmed right away.
2. Is it OK that the host learns about the interruption about 1 s later (after the transcript check), in exchange for the reply resuming after a false trigger?

Sources: [Chromium media_switches.cc](https://raw.githubusercontent.com/chromium/chromium/main/media/base/media_switches.cc), [media_options.gni](https://raw.githubusercontent.com/chromium/chromium/main/media/media_options.gni), [W3C getUserMedia](https://w3c.github.io/mediacapture-main/getusermedia.html), [blink-dev intent](https://www.mail-archive.com/blink-dev@chromium.org/msg14471.html), [Chrome 141 notes](https://developer.chrome.com/release-notes/141), [Stellarr #72](https://github.com/Arkazzae/Stellarr/pull/72), [sokuji #614](https://github.com/kizuna-ai-lab/sokuji/pull/614), [pi-web #1](https://github.com/LabidySabidy/pi-web/pull/1), [Inworld AEC](https://docs.inworld.ai/realtime/usage/echo-cancellation), [aicoworker #20](https://github.com/Neurons-AI/aicoworker/issues/20), [Electron desktopCapturer](https://www.electronjs.org/docs/latest/api/desktop-capturer), [LiveKit turns](https://docs.livekit.io/agents/build/turns/), [Pipecat speech input](https://docs.pipecat.ai/pipecat/learn/speech-input), [ElevenLabs WebRTC](https://elevenlabs.io/blog/what-is-webrtc), [Forasoft Realtime guide](https://www.forasoft.com/blog/article/openai-realtime-api-voice-agent-production-guide-2026), [tessaya #1839](https://github.com/RabHanz/tessaya/pull/1839).