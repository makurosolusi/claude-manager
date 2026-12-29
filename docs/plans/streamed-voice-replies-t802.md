<!-- T-802 plan by architect; decisions by the manager at the end -->
## Details: Plan T-802 Streamed voice replies

**1. Where the latency comes from**
- Speaking starts only at the end of the turn: `src/voice/voice.replies.ts:230-234` (`turn_end` → `speakReply`). The text deltas already reach this module (`src/host/host.wiring.ts:184`, `delta` in `src/host/chat.events.ts:48`, `--include-partial-messages` in `src/host/chat.argv.ts:18`), but `onEvent` ignores them (`voice.replies.ts:221-229`).
- A model rewrite runs on every reply: `speak(..., {summarize:true})` (`voice.replies.ts:147`) → `spokenReply` (`voice.explicit.ts:134`) → `oneshot` with the claude CLI (`voice.speech.ts:110`). The earlier plan put this at 2–10 s (`docs/plans/conversation-mic-t756.md:141`).
- One TTS call covers the whole text (`voice.host.ts:190`). It waits for the full body (`voice.tts.ts:76`), with a 20 s timeout and one retry (`voice.host.ts:153-160`).
- `serial` makes it wait behind notices (`voice.host.ts:288`). The tab then fetches, decodes and plays (`conversation.loop.ts:175-182`).

**2. Design**
- **Chunker** (new `src/voice/voice.chunks.ts`, pure): `createChunker({firstMin=12, min=80, max=260})` with `push(delta)` and `flush()`, each returning `string[]`.
  - A chunk ends at `[.!?…]`+space or at a newline.
  - The first chunk goes out at the first sentence end with at least 12 chars. Later chunks merge sentences until they reach 80 chars.
  - With no end mark by `max`, it cuts at the last comma or space, never inside a word, so no secret is split.
  - Fenced code is dropped while the fence is open, and so are `|` table lines.
- **Per chunk**: `createRedactor(secrets)` → `cleanForSpeech(chunk, 260)` (masking, code, links, paths, ids). No model is involved, so KEEP_NAMES holds by itself because the text is spoken as written.
- **What gets spoken**: only `delta` events with kind text. The `message` event flushes the chunker; `turn_end` does `flush()` + `end()`.
  - The speak/no-speak decision uses the same rule as today (`voice.replies.ts:144-145`), made once per turn at the first delta.
  - A turn without any delta (e.g. `telegram.pending.ts:74-76`) is chunked at `turn_end` from `turnReply(msgs)`.
- **TTS**: send each chunk through `c.serial(() => c.guarded(where, cfg, text, {count:false, managerId, turn, seq}))`.
  - On the browser route, `guarded` returns once the clip is announced. Chunk n+1 is then synthesized while the tab plays chunk n, with one request in flight and the order guaranteed by FIFO. No extra concurrency is needed.
  - The first failed chunk stops the rest of that turn.
  - The language and `cfg` are fixed once per turn.
- **Provider streaming audio (chunked mp3/pcm): rejected.** Clips are fetched by id and decoded with `decodeAudioData`, which needs a whole file. Per-sentence clips already reach ~1–2 s, and they work the same on every provider (Groq/OpenRouter/server). Provider streaming support is not verified.
- **End of reply**: a new `voice` frame `{id: uuid, text: "", managerId, turn, end: true}` is sent after the last chunk through `serial`, browser route only. The hub needs no change: the type stays `voice` and the uuid passes the dedupe at `managers.hub.ts:104`.
- **Cancellation (host)**: only the owner stops a report (T-2345): his new message, Stop, his interrupt, voice replies off, the manager's exit. Queued `serial` calls check this before TTS, and the tabs get the `stop` frame.
- **Cancellation (tab)**: a newer turn drops the older ones, unless it `follows`: then it waits behind them (T-2345).
- **Caps** (since T-2345):
  - `EXPLICIT_PER_HOUR` counts one hit per message, not per chunk.
  - `REPLY_STREAM_MAX_CHARS=20_000` per message, a technical limit; what is left out is logged.
  - Clips are kept for 60 minutes and up to 150 MB (`voice.clips.ts`), not by number.
- **Telegram** is unaffected: `modeIn` is null for telegram (`voice.replies.ts:115`).
- **Tab** (`conversation.loop.ts`):
  - The queue holds `{id, turn}`.
  - `onClip` handles `end` by setting `endedTurn` and returning true.
  - `afterPlay`: queue empty and the current turn ended → listen; else working → think; else the old behaviour.
  - `tick` in thinking: ended and nothing queued → listen at once, so there is no 30 s `noReply`.
  - The next clip is prefetched and decoded during playback.
  - `onVoiceEvent` (`voice.browser.ts:113`) never shows a toast for or enqueues an `end` frame.

**3. Rewrite step**: it must go from this path, since one model call per chunk would bring the latency back. Remove `spokenReply`, `REPLY_SYSTEM`, `REPLY_INPUT_CHARS` and the `summarize` option. `spokenSummary` stays for notices (`voice.host.ts:238`).

**4. Tasks (disjoint)**
- **A** — `src/voice/voice.chunks.ts` (new), `test/voice.chunks.test.ts` (new).
  - Tests: first-chunk threshold, merging, hard cut, fenced code split across deltas, table lines, `flush`.
- **B** — `src/voice/voice.replies.ts`, `voice.explicit.ts`, `voice.host.ts` (`deliver` passes turn/seq; `endReply`), `voice.types.ts` (`BrowserClip` gets `turn?`, `seq?`, `end?`), `voice.clips.ts`, `voice.speech.ts`, plus tests in `test/voice.{replies,explicit,host,speech}.test.ts`.
  - New interface: `Explicit.openReply(scope, managerId): { say(chunk): void; end(): void; cancel(): void }`, returning synchronously and checking readiness inside `serial`.
  - Tests: deltas give ordered clips before `turn_end`; one cap hit per turn; a new user message cancels; the `end` frame comes last; Telegram is silent; the no-delta fallback.
  - Depends on A's signature only.
- **C** — `src/web/lib/voice.browser.ts`, `src/web/lib/conversation.loop.ts`, `test/conversation.loop.test.ts`, `test/voice.browser.test.ts`.
  - Tests: clips play in order; `end` → listen without `noReply`; a stale turn is dropped; `end` makes no toast.
- Command: `bun test test/voice.chunks.test.ts test/voice.replies.test.ts test/voice.explicit.test.ts test/voice.host.test.ts test/voice.speech.test.ts test/conversation.loop.test.ts test/voice.browser.test.ts && bunx tsc --noEmit`.

**Risks and rollback**
- Long replies are now read close to verbatim (up to 1500 chars) instead of as a short summary.
- Short interim lines before tool calls ("Saya cek dulu.") are spoken too.
- More TTS requests per turn, so a higher cost per character on providers with a per-request minimum.
- The computer route (no tab) gets gaps between sentences, because `playSentences` blocks.
- Rollback: revert B+C. A can stay, since it is pure.

**Questions for the owner**
1. Is it OK to drop the short summary, so the reply is read as written up to about 1500 chars per turn?
2. Should the short lines before tool calls be read aloud?

Backlog: managers could be told to write in a speech-friendly style while voice replies are on.

Files: /Users/bip/Projects/claude-manager/src/voice/voice.replies.ts, /Users/bip/Projects/claude-manager/src/voice/voice.explicit.ts, /Users/bip/Projects/claude-manager/src/voice/voice.speech.ts, /Users/bip/Projects/claude-manager/src/voice/voice.host.ts, /Users/bip/Projects/claude-manager/src/web/lib/conversation.loop.ts, /Users/bip/Projects/claude-manager/src/web/lib/voice.browser.ts
## Manager decisions (2026-12-21)
- No speech rewrite: the reply is read as written, capped at 1500 characters per turn.
- Short lines before tool calls are read too (they are the live progress the owner asked for); code, tables and tool output are skipped.
- Provider audio streaming stays out of scope; one clip per sentence chunk.
