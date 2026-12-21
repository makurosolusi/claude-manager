# Conversation mic (T-756)

**Goal:** a "conversation" mic. Once it is on, the owner and the manager take turns speaking until he switches it off.
**Constraints:**
- Zero setup.
- No new dependencies.
- Works in Safari and Chrome.
- 44 px buttons on phones.
- Plain English UI.
- Files stay under 350 lines.
- Builds on T-753 (`dictated`).

**Assumptions:**
- T-753 is merged first. It adds `onSend(text, images, question, dictated)` (`src/web/components/workspace.composer.tsx:97`). `ownerText(..., dictated)` turns replies on (`src/voice/voice.replies.ts:219`).
- The transcription language change (no forced language) needs nothing from this plan.

### Options (short)
- **End of the owner's turn:**
  - (a) `AnalyserNode` RMS with an adaptive noise floor. **Chosen:** no dependency, enough for one person at a desk.
  - (b) `@ricky0123/vad-web` (Silero ONNX): better in noise, but adds a wasm and model of several MB plus a dependency.
  - (c) Web Speech API: Chrome/Google only. Already rejected in T-736.
- **Playing the reply:**
  - (a) The conversation claims its manager's clips and plays them through its own AudioContext. **Chosen:** it is unlocked in the start click (Safari), the end of playback is known exactly, and nothing plays twice.
  - (b) Reuse the global `ClipPlayer` with end callbacks: an `<audio>` started after an async gap is blocked on iOS.
- **Mic between turns:**
  - Released while thinking and speaking, opened again for each listening turn. **Chosen.**
  - Reason: iOS routes playback to the earpiece at low volume while the mic is live ([WebKit 230902](https://bugs.webkit.org/show_bug.cgi?id=230902), [iOS voice-mode notes](https://samueleddy.com/writing/ios-safari-audio-sessions/)).
- **Knowing which clip is the reply:**
  - Add `managerId` to the browser clip event (4 small host edits). **Chosen.**
  - Safety net: a 30 s timeout after the turn ends, for replies that are never spoken.

### State machine (`ConvState`)
`off → starting → listening ⇄ hearing → sending → thinking → speaking → listening …`

| From | Event | To |
|---|---|---|
| off | click | starting: AudioContext created and resumed synchronously in the click; key checks |
| starting | mic granted | listening |
| starting | refused, or no key | off, with a note |
| listening | ≥250 ms of speech | hearing |
| listening | 15 s with no speech | recorder restarted, still listening |
| listening | 120 s total quiet | off ("quiet") |
| hearing | 1.5 s of silence, or 120 s turn cap | sending; mic released |
| sending | transcript is an end word | off ("words"); nothing sent |
| sending | transcript is empty, or code `silence` | listening |
| sending | code `no-key` | off |
| sending | other error | note, then listening; 2 errors in a row: off |
| sending | text | `send(text)`. If it returns false: off; otherwise thinking |
| thinking | claimed clip | speaking |
| thinking | `working` true→false with no clip yet | wait `REPLY_WAIT_MS` = 30 s, then note "The reply was not read out. Your turn." and listening |
| thinking | `working` never true within 20 s and no clip | treated as turn end |
| speaking | clip ended, more queued | speaking |
| speaking | clip ended, `working` still true | thinking |
| speaking | clip ended, turn over | wait 300 ms (iOS lag), then listening |

- **Clips that arrive while listening:**
  - Before any speech: drop the recording, release the mic, play the clip.
  - While hearing: hold the clip until the owner's message is sent.
- **Any state → off when:**
  - the button is clicked;
  - Esc is pressed (capture phase plus `preventDefault`, so the composer does not stop the turn);
  - `visibilitychange` reports hidden, or `pagehide` fires;
  - the component unmounts, or `managerId` changes;
  - 60 min `SESSION_MAX_MS` is reached.
- **Turning off:**
  - Clears timers, discards the recorder, stops the tracks, calls `ctx.close()` and `claimClips(null)`.
  - Sets `audioSession` back to `"auto"`.
  - If voice replies were off at start (`wasOn === false`), calls `putReplies(managerId, false)`. Turning off is always allowed (`voice.replies.ts:186`).

### Data shapes
- **Host, `src/voice/voice.types.ts:25`:** `BrowserClip { id; text; at; managerId?: string }`.
- **`src/host/host.event.types.ts:36`:** voice event gets `managerId?: string`.
- **`src/voice/voice.explicit.ts:46`:** `DeliverOptions.managerId?: string`. `speak(text, scope, o: { summarize?: boolean; managerId?: string })`.
- **Web, `src/web/lib/voice.browser.ts`:**
  - `VoiceEvent.managerId?: string`
  - `claimClips(fn: ((ev: VoiceEvent) => boolean) | null): void`
  - `audioReady()` becomes `unlocked && (browserVoiceOn() || claim !== null)`.
- **New `src/web/lib/conversation.vad.ts` (pure):**
  - `ConvState`, `CONV` constants, `CONV_SAY` texts.
  - `rmsOf(Float32Array)`.
  - `createVad()` returning `{ feed(rms, t): "quiet"|"speech"|"end"|"idle"|"max" }`.
  - `endWords(text): boolean`.
  - `labelOf(state)`.
- **Constants:**
  - `TICK_MS` = 50, `SPEECH_START_MS` = 250, `END_SILENCE_MS` = 1500
  - `MIN_SPEECH_MS` = 400, `IDLE_RESTART_MS` = 15000, `IDLE_END_MS` = 120000
  - `TURN_MAX_MS` = 120000, `SESSION_MAX_MS` = 3600000
  - `REPLY_WAIT_MS` = 30000, `POST_PLAY_MS` = 300
  - Threshold: `max(0.015, floor*3)`. The floor is an average of the quiet frames.
- **End words:** the whole transcript, normalised, must be one of: stop, selesai, berhenti, sudah, udahan, cukup, pakai teks, text only, end conversation, that's all. An optional "dulu", "ya" or "percakapan" may follow. "stop the build" is sent as a normal message.
- **No config keys, no schema, no migration.**

### Steps
**Group A (host):**
1. `src/voice/voice.types.ts:25` and `src/host/host.event.types.ts:36`: add the optional `managerId` field.
2. `src/voice/voice.explicit.ts:127-137`: `speak` passes `{ count:false, managerId: o.managerId }` to `guarded`. `DeliverOptions` gets the field.
3. `src/voice/voice.host.ts:192`: `toBrowser({ id, text, at, ...(o.managerId ? { managerId: o.managerId } : {}) })`. The file is at 345 lines; this adds at most 1.
4. `src/voice/voice.replies.ts`:
   - `speakReply` calls `x.speak(text, scope, { summarize:true, managerId })`.
   - The `voice.speak` handler passes `{ managerId: a.managerId }`.

**Group B (web):**
5. `src/web/lib/voice.browser.ts`:
   - add `claim`, `claimClips`, and the `audioReady` change;
   - `claimClips` dispatches `PREF_EVENT` so `use.voice.seen.ts` sends `audio:true` at once and the host routes to this tab;
   - in `onVoiceEvent`, after validation: `if (claim?.(ev)) return;`.
6. New `src/web/lib/conversation.vad.ts`, about 130 lines, as described above.
7. New `src/web/lib/conversation.loop.ts`, at most 250 lines: `useConversation({ managerId, send, working })` returns `{ state, note, noteHref, start, stop }`.
   - **Reuses:** `sendAudio`, `pickMime`, `micError`, `keepStream` and `MIC_SAY` (`mic.record.ts`); `listenReady`; `getSession`/`loadSession`; `fetchClip` and `noteInput` (`voice.browser.ts`); `getReplies`, `putReplies` and `VOICE_KEY_HREF` (`voice.replies.ts`).
   - **Start:** `getReplies` sets `wasOn`. If `state.ready === false`, show the note "Spoken replies need the speech key first." with a link.
   - **Playback:** `fetchClip`, then `decodeAudioData`, then a `BufferSource`. If decoding fails, the clip is skipped.
   - **Mic:** `getUserMedia({ audio: { echoCancellation:true, noiseSuppression:true } })`. When `navigator.audioSession` exists, it is set to `"play-and-record"` at start (not verified).
   - **Timers:** a `setInterval` of 50 ms drives the VAD. A small `useSyncExternalStore` store exports `useConversationOn()`.
8. New `src/web/components/conversation.button.tsx`, about 70 lines:
   - Icon `AudioLines` (falls back to `Headphones` if lucide lacks it).
   - Classes like `BTN` in `mic.button.tsx:6`: `max-sm:h-11 max-sm:min-w-11`, `aria-pressed`.
   - While on, a visible state label inside `role="status"`: "Listening…", "Hearing you…", "Sending…", "Waiting for the reply…", "Speaking…".
   - Tooltip: "Conversation: I listen, send what you say and read the reply aloud, until you stop (Esc)".
   - The note popover is like the one in `mic.button.tsx:34-42`.
9. `src/web/components/workspace.composer.tsx:298`: before `<MicButton>`, add `{managerId && !blockedReason && <ConversationButton managerId={managerId} working={working} send={(t) => onSend(t, [], false, true)} />}`. That is 1–2 lines.
10. `src/web/components/mic.button.tsx`: `disabled` while `useConversationOn()` is true. 2 lines.
11. Docs: `docs/configuration.md` (mic section: Conversation) and `docs/whatsnew.md`.

### Parallel split
- **A:** `voice.types.ts`, `host.event.types.ts`, `voice.explicit.ts`, `voice.host.ts`, `voice.replies.ts`, plus their tests.
- **B:** `voice.browser.ts`, `conversation.vad.ts` (new), `conversation.loop.ts` (new), `conversation.button.tsx` (new), `workspace.composer.tsx`, `mic.button.tsx`, the 2 docs, plus their tests.
- **No shared files.** B works with an old host: a clip without `managerId` that arrives while thinking or speaking is claimed.

### Tests
- **A:**
  - `test/voice.replies.test.ts`: the reply's `speak` gets `managerId`.
  - `test/voice.explicit.test.ts`: `guarded` gets `managerId`.
  - `test/voice.host.test.ts`: the `toBrowser` clip carries `managerId`.
- **B:**
  - New `test/conversation.vad.test.ts`: synthetic RMS sequences (end after 1.5 s; a 150 ms cough does not end; idle at 15 s; max at 120 s; adaptive floor), the `endWords` table, and the `labelOf` texts.
  - New `test/voice.browser.test.ts`: a claimed event is neither queued nor toasted; with no claim, behaviour is unchanged; `audioReady` with a claim.
  - `test/mic.record.test.ts` still passes.
- **Commands:** `bun test test/conversation.vad test/voice.browser test/voice.replies test/voice.explicit test/voice.host test/mic.record` and `bunx tsc --noEmit`.

### Risks
- **Latency per turn:** about 1 s to transcribe, then the manager's turn, then 2–10 s to summarise the reply (`spokenReply`), then 1–3 s of TTS. The UI shows the state at every step.
- **Echo:** the mic is closed while a clip plays. Another open tab or device still plays the broadcast clip (existing behaviour); QC with one tab.
- **Safari / iOS:**
  - The AudioContext must be resumed inside the click.
  - The mic is released while speaking because of the earpiece routing.
  - Not verified: whether Safari asks for permission again on each `getUserMedia` within one page. If it does, fall back to one stream on desktop with `track.enabled=false`.
- **Cost:** Groq bills each turn as at least 10 s, about $0.0001. The manager's turns cost far more. The 2-minute quiet stop and the 60-minute session cap bound it.
- **Caps:** 30 spoken replies per hour (`voice.explicit.ts:15`). Past that, the owner hears "not read out" and his turn starts again.
- **Whisper noise:** speech under 400 ms is dropped; the server already filters silence.
- **Rollback:** revert A and/or B. No data or config to undo.

### QC checklist
1. Chrome on a Mac and Safari on iPhone. With no speech key and no listening key, the note links to Settings.
2. One click: one permission prompt, then "Listening…". Saying a sentence sends it after about 1.5 s of silence, and the chat shows it as a dictated message.
3. The voice-replies chip turns on. The reply plays in this tab, not on the Mac speakers, at normal volume on iPhone. The mic is off while it plays, and the browser's mic indicator shows that.
4. After the reply, listening starts again. A 4–5 turn conversation works.
5. Each of these ends it: the button, Esc (the turn is not stopped), "stop" / "selesai" / "pakai teks" (not sent), a hidden tab, leaving the chat, and 2 minutes of quiet. Each shows its note.
6. If replies were off before, they are off again after it ends.
7. "stop the build" is sent as a normal message.
8. Phone: the button is 44 px and the state is readable. Keyboard focus is visible and `aria-pressed` is correct.
9. The normal mic is disabled during a conversation.


### Manager decision (2026-12-21)
- The hourly cap on spoken replies (voice.explicit.ts, 30/h) rises to 120/h. Spoken replies only run when the owner asked for them (voice words, a voice note, the mic or a conversation), so the cap guards against loops, not against normal talk; 30 turns an hour would cut a conversation short. The 60-minute session cap and the 2-minute silence still end a conversation. Group A owns this change.
