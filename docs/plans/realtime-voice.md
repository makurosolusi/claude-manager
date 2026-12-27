# Realtime voice: OpenAI speaks, the manager thinks (T-975)

**Goal.** With one switch (off by default), OpenAI hears the owner and reads the manager's replies aloud. The manager does all thinking and work.
**Constraints.** Key, meter and cap stay on the host. Voice never approves. Every failure falls back to today's chain.

## 1. Model and API

| Option | Own words possible? | 10 min of talk* | Verdict |
|---|---|---|---|
| **A. `gpt-realtime-2.1-mini` as a checked reader + today's live transcription** | It never hears the owner; a sentence that differs is not played | ~$0.17 | **Pick** |
| B. `gpt-live-1.2`, client delegation | Yes | $0.50 | Reject |
| C. Today's chain | No | ~$0.12 | Default and fallback |

*Assumes 4 min owner, 4 min manager, 2 min quiet. A with full `gpt-realtime-2.1`: ~$0.38.

**Why not B**
- Commentary is "trained to paraphrase", and nothing prevents "independent model speech" ([delegation](https://developers.openai.com/api/docs/guides/live-delegation)). Only a prompt would hold it back.
- Standby pricing needs WebRTC ([sessions](https://developers.openai.com/api/docs/guides/live-conversations)). Over our WebSocket relay, waiting an hour costs about $3.

**How A is held to the manager's words**
1. The reader session gets no microphone audio, history or tools. The module has no function that sends audio.
2. Each sentence is one `response.create` with `conversation: "none"`, `input: []`, `tool_choice: "none"` and instructions "Say exactly the following…" ([pattern](https://developers.openai.com/api/docs/guides/realtime-conversations)).
3. The host holds the whole sentence and compares the model's transcript with the manager's text. If they differ, today's provider speaks it.

OpenAI itself says speech "may not match your text word for word" and to compare the complete recording ([deprecations](https://developers.openai.com/api/docs/deprecations)).

**Limit.** The transcript is the model's own account of its audio. Step 2 checks it with an independent transcription.

**What the owner gains**
- An OpenAI voice after 2027-01-06, when `tts-1` and `gpt-4o-mini-tts` stop.
- A quick "I heard you", and an open mic while waiting.
- Not a faster turn end: that is still 3 s, or 1.5 s after a finished sentence (`src/web/lib/conversation.vad.ts:18-20`). Interrupting already works today.
- Phase 2 brings the real speed gain.

**The relay.** OpenAI recommends WebRTC for browsers ([WebSockets](https://developers.openai.com/api/docs/guides/voice-websockets)). That matters for streamed duplex audio. Here the browser fetches finished sentences, so the relay is fine.

## 2. The turn
1. The owner speaks. Audio goes through the existing `/api/speech/live` (`src/server/speech.live.ts:19-23`), and the final text is sent as a dictated message. Central uses the same path (`src/web/lib/conversation.app.ts:83-94`).
2. The manager is already told to open with one short sentence (`src/commands/hook.context.ts:22`). If nothing came after 4 s, the host speaks a fixed line: "Oke, sebentar." / "Okay, one moment."
3. While that turn runs, 60 s after the last speech and then every 120 s: "Masih dikerjakan." / "Still working on it." These are host constants.
4. The reply is cut into sentences as today (`src/voice/voice.reply.stream.ts:118-136`). Each is read, checked and played.
5. Interruption: today's talk-over cuts playback (`src/web/lib/conversation.barge.loop.ts:196-205`). `voice.stop` also cancels reader responses in flight. The manager's work goes on.
6. Two speakers at once: the owner wins. Other people in the room count as the owner, as today.
7. Waiting costs nothing: Realtime bills per response ([costs](https://developers.openai.com/api/docs/guides/voice-latency-cost)), and the ears send only speech.
8. The chat keeps the owner's words and the manager's full text. Host lines are not chat messages. Subtitles show the checked sentence.

## 3. Audio
- **Ears:** unchanged, PCM16 mono 24 kHz in 40 ms frames.
- **Mouth:** PCM16 24 kHz, wrapped as WAV, one clip per sentence through the existing clip store. At most 260 characters, about 0.8 MB.
- **Jitter:** none inside a sentence; the next clip is fetched while one plays.
- **Echo, Safari, phones:** same AudioContext and loopback output as today (`src/web/lib/conversation.out.ts:19`).
- **Tunnel:** about 384 kbit/s while speaking. The live ears accept only this computer or the owner's ssh tunnel; elsewhere today's listening is used and the mouth still works.

## 4. Cost
- **Prices** ([pricing](https://developers.openai.com/api/docs/pricing)): mini audio out $20 per 1M tokens at 1,200 tokens a minute = $0.024/min, plus a little text. Ears: $0.017/min of speech.
- $10 buys about 590 minutes at the mix above.
- **Mouth meter:** `response.done` usage gives audio, text and cached tokens. One ledger row per sentence, role `live`, also when cancelled. If the socket dies first, estimate from bytes received (1 token per 50 ms).
- **Ears meter:** unchanged, written every 10 s.
- **Cap:** checked before each sentence. The sentence being made finishes; the next uses today's voice. Overshoot is at most three sentences plus 10 s of ears, about $0.02.

## 5. Failures

| Failure | What happens |
|---|---|
| Ears fail | The clip is still recorded; today's provider writes it down (`conversation.loop.ts:167-168`) |
| Reader not ready in 3 s, sentence not done in 8 s, socket drops | Today's provider speaks it; reader rests 60 s |
| Words differ, audio too long, status not `completed` | Today's provider speaks that sentence |
| Key refused, no credit, model gone, cap, ledger not writable | Today's way; the page says so |
| Send fails | Words stay in the draft, as today |
| No other speaking key after 2027-01-06 | The reply stays as text |

## 6. Settings and UI
Settings › Voice › step 3, new row **Realtime voice**:
- Line: "Off" / "On, about $0.02 a minute of talk"
- Switch: "Let OpenAI listen and read replies aloud"
- Hint: "OpenAI writes down what you say and reads your manager's replies. Your manager still does all the thinking and the work. Each sentence is checked against your manager's text before you hear it. Approvals stay typed or clicked."
- Price: "$0.017 a minute while you speak, $0.025 while your manager speaks, nothing while it is quiet. Your speech and the replies go to OpenAI."
- Below: the existing monthly limit.
- No key: "OpenAI has no key yet: add one in step 1."
- Cap: "This month's limit is reached. Talking goes on the usual way until next month, or until you raise it."

In a conversation, a **Realtime** chip sits beside the state and in the companion. Tooltip: "OpenAI reads the replies. $1.20 of $10.00 used this month." It goes away when a clip comes from another voice, with the note "Realtime voice stepped aside. Talking goes on the usual way."

## 7. Tasks
Order: A → step 2 (gate) → B, C and D in parallel → owner's test.

**A. Reader and config**
1. Files:
   - `src/speech/speech.reader.ts` (new): the session. One socket to `/v1/realtime?model=gpt-realtime-2.1-mini`, turn detection null, voice from `speech.voices.openai` if Realtime has it, else `marin`. `max_output_tokens` 1024, reasoning `minimal`. Closes after 60 s idle, reopens before 55 min.
   - `src/speech/speech.reader.check.ts` (new): `sameWords(text, transcript)`. Lower case, no punctuation, then exactly equal word by word. Also rejects audio longer than 2 s + 0.12 s per character.
   - `src/speech/speech.openai.ts`: the mini's token prices.
   - `src/speech/speech.live.config.ts`: `speech.realtime` (bool, default false, owner only) and `realtimeOn(c)`.
   - `src/speech/speech.live.meter.ts:22`: source is `openai` when `realtimeOn(c)`.
   - `src/speech/speech.types.ts`: `LiveUseView.realtime?`.
   - Tests (new): `test/speech.reader.fake.ts` (modelled on `test/speech.live.fake.ts`), `test/speech.reader.test.ts`.
2. `scripts/voice.reader.check.ts` (new): 100 Indonesian sentences with numbers, negations, names and "done/approved", using the real key. Transcribe the audio independently with `gpt-transcribe`. **Gate:** at least 97 pass `sameWords`; no passed sentence has an added or changed claim; median time per sentence no worse than today's voice.

**B. Host**
3. `src/voice/voice.host.ts:307`: `synth` tries the reader when on, else (or on any error) `tts`. At `:203`, mark clips the reader made. In `voice.stop` (`:343`), call `reader.cancel()`; close it in `dispose`. Also `src/voice/voice.types.ts` (`BrowserClip.realtime?: true`) and `src/host/host.voice.ts` (wiring).
4. `src/voice/voice.replies.ts`: the 4 s line and progress lines, only for a dictated owner turn with realtime on. They use the turn's own reply stream, so `turnEnded` (`:192`) must handle a stream opened before any delta. Clear timers at turn end.
5. `src/host/host.dispatch.ts:192`, `src/host/host.orders.ts:19`: a dictated message never writes an order; a spoken "jangan push" still revokes. Applies with the switch off too.
   Tests: `voice.host`, `voice.replies`, `host.orders`, `host.dispatch`.

**C. Conversation page**
6. `src/web/lib/live.options.ts:25`: realtime on means OpenAI ears and live words on. This includes the chat mic.
7. `src/web/lib/conversation.loop.ts:93`: with realtime on, `think` keeps the mic open between the short line and the answer. `conversation.start.ts` returns the flag; `voice.browser.ts:16` gets `realtime?`; `conversation.app.ts` keeps the chip's state.
8. `src/web/components/conversation.button.tsx`, `companion.balloon.tsx`: the chip and note.
   Tests: `conversation.loop`, `conversation.addon`, `conversation.words`, `conversation.app`.

**D. Settings**
9. `src/web/components/realtime.row.tsx` (new), `voice.step.use.tsx:45`, `live.preview.row.tsx` (export `MonthlyLimit`; show it in one row only), `src/web/lib/settings.registry.ts:125`, `docs/configuration.md:84`.
   Tests: `web.voice.steps`, `settings.registry`.

**Interface**
```ts
interface Reader {
  read(text: string): Promise<Uint8Array<ArrayBuffer>>; // checked WAV; throws, the caller falls back
  made(audio: Uint8Array): boolean;
  cancel(): void;
  close(): void;
}
```
No migration: an absent `speech.realtime` reads as false.

**Tests with the fake provider**
- Only `session.update`, `response.create` and `response.cancel` are ever sent, always with `conversation: "none"` and empty `input`.
- One changed word, one added sentence, or "belum" missing: not played, today's provider is called.
- Cap reached between sentences; socket cut mid-sentence still writes a cost row.
- A dictated "push" writes no order.

Run: `claude-manager test --changed`, then `bunx tsc --noEmit`.

**Only a real key can prove:** match rate, speed, that responses with empty input behave as documented, and that our sums match OpenAI's bill.
**Only a real microphone can prove:** Indonesian sound quality, echo, talk-over on Safari and a phone, and a voice change mid-reply when a sentence falls back.

## Phase 2: faster turn end
`semantic_vad` ends a turn by meaning, but `gpt-live-transcribe` does not support it ([transcription](https://developers.openai.com/api/docs/guides/realtime-transcription)). It would need a second listening session with `create_response: false`. Measure on recorded Indonesian speech first. Build it only if it saves at least 1 s per turn without cutting the owner off; the 3 s pause stays as the upper limit.

## Risks and rollback
- Strict matching may reject good sentences ("3" read as "tiga"). Step 2 shows how often; fix the text cleaning, not the check.
- Rollback: turn the switch off. No data changes. The order fix (task 5) stands on its own.
## Decisions (2026-12-22)
- Manager: option A (checked reader). `gpt-live` is out: it can speak on its own.
- Manager: agents can't use the owner's key, so the gate of step 2 runs in the dashboard, by the owner's click: Settings › Voice › step 2 Try gets the use "Realtime" (type a sentence, hear it, see whether it was read word for word) and "Check 20 sentences" with its price first. No script reads the key.
- Manager: only group A and that trial are built first. B, C and D wait for the owner's trial: the gain over today's chain is small in version 1 (a voice that lasts after 2027-01-06, "I heard you", an open mic while waiting; the pause at the end of a turn stays 3 s).
- Corrections while building group A, from the API reference (2026-12-22):
  - `response.cancel` without a `response_id` reaches only the default conversation. Our responses are outside it, so a cancel always names one.
  - `Reader.read` returns the audio with its transcript, `same`, the fault, time and cost instead of throwing on different words; the caller of group B must check `same`. `made()` waits for group B. One sentence at a time, so the overshoot of the cap is one sentence.
  - Usage rows of the mouth carry `chars`, not `seconds`: seconds count what the ears sent.
  - The word check also counts a minus before a number, `%` and currency signs as words.
  - The trial's match uses the model's own transcript. The independent transcription of task 2 is not built; the owner's ear on single sentences is the only check of the sound itself.
  - The mini's model page doesn't say which reasoning efforts it takes; `minimal` is in the API reference only. A real key shows it.
- Open, for the owner: does a spoken "push" or "release" still count as an order, or does it then need a click?
