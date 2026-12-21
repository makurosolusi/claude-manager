STATUS: DONE: I have a plan for speech providers in two phases: listening (STT) first, then the speaking fallback. It splits into 4 coder groups whose files don't overlap. This was read-only: I edited nothing and ran no tests.

- **Recommendation:**
  - Add a small `src/speech/` core. Both processes use it as a library: the host for Telegram voice notes and the dashboard server for the mic.
  - Three built-in providers:
    - `server`: today's nguomong address, `voice.baseUrl`, and the `tts-token` key;
    - `groq`: listening;
    - `openrouter`: listening and speaking.
  - Config only stores two ordered lists, `speech.listen` and `speech.speak`. The list order is the priority; an id missing from a list means that role is off.
  - **No migration:** the `server` row keeps reading `voice.baseUrl`, `voice.model` and `tts-token`, so today's setup keeps working with nothing rewritten.
  - **Audio formats:** no conversion is needed. Groq and OpenRouter accept ogg, webm and m4a. Telegram's `.oga` file is sent as `voice.ogg`.
- **Owner-facing behaviour:**
  - Dashboard mic is a toggle. The transcript goes into the text box for checking, not sent at once.
  - A Telegram voice note goes to the manager straight away, and the owner gets a short "Heard: …" reply so he can spot mistakes.
  - Usage gets a "Speech" panel.
- **Found:**
  - The host socket caps one message at 1 MB (`src/host/host.socket.io.ts:6`). That rules out sending dashboard audio through the host, so the server transcribes it itself. Raw uploads already work (`src/server/write.guard.ts:122`, `src/server/browser.api.ts:146`).
  - Nothing downloads Telegram files today: `getFile` is not found anywhere in `src`, and `TgMessage` has no `voice` field (`src/telegram/telegram.types.ts:89-105`).
  - Telegram currently answers anything without text with "Only text messages are read here." (`src/telegram/telegram.inbound.ts:206`).
  - The key-name list agents can't read is in `src/secrets/secrets.names.ts:15`; the new key names go there.
  - `docs/research/speech-providers.md` is actually a BLOCKED report with findings, not the full table.
- **Evidence:**
  - Groq docs: accepts ogg and webm; 25 MB; bills at least 10 s; returns 429 with `retry-after`. https://console.groq.com/docs/speech-to-text, https://console.groq.com/docs/rate-limits
  - OpenRouter STT accepts multipart; returns `usage.cost` and `seconds`; 25 MB. https://openrouter.ai/docs/guides/overview/multimodal/stt
  - OpenRouter TTS defaults to pcm output; Indonesian is listed only for `microsoft/mai-voice-2.1(-flash)`. https://openrouter.ai/docs/guides/overview/multimodal/tts
- **Risks:**
  - The Groq rate-limits page shows 10 requests/min, 100/day, 7.2K audio s/day without saying which plan; your brief says 20/min and 2K/day. Not settled, so the design reads the 429 and `retry-after` and hard-codes no limits.
  - Not verified: the OpenRouter turbo STT model id, the Indonesian voice id format, and whether OpenRouter ignores our extra `lang` field.
  - Not verified: the list of phrases Whisper invents on silence.
- **Next:** run group A, then B1, B2 and C in parallel (phase 1), then D (phase 2). The question below changes D only slightly.

## Details

**Options (short)**
- **Dashboard transcription path:**
  - (a) The server transcribes with the shared library. Chosen: no 1 MB socket cap and no temp files.
  - (b) The host does it through a verb: base64 hits the 1 MB cap.
  - (c) Hand a temp file path to the host: audio lands on disk, and a path argument is an exfiltration risk.
- **No-key fallback:**
  - Browser Web Speech: rejected. Audio goes to Google, it's a second code path, and accuracy for `id` is unknown.
  - Instead, a plain line pointing to Settings, with a "Get a free key" link.
- **Speaking fallback:** OpenRouter, not Google. One key covers both fallbacks, and the existing `synthesize` already speaks its OpenAI shape.

**Data shapes**
- **New `src/speech/speech.types.ts`** (types only):
  - `SpeechRole = "listen" | "speak"`
  - `SpeechProviderId = "server" | "groq" | "openrouter"`
  - `SpeechFail = "auth" | "billing" | "rate" | "server" | "network" | "timeout" | "input"`
  - `Heard { text; via; seconds: number | null; ms; notice: string | null }`
  - `HeardFail { why; notice: string | null }`
  - `UsageRow { at; id; role; ok; cls?; seconds?; chars?; usd: number | null; until?; fallback? }`
  - `ProviderView { id; name; can: SpeechRole[]; listen: number | null; speak: number | null; keySaved; keyUrl; status: "ready" | "needs-key" | "limit" | "refused" | "down"; until: string | null }`
  - `SpeechView { providers; listenReady; speakReady }`
  - `SpeechUsage { providers: { id; name; listen: { n, seconds }; speak: { n, chars }; usd; unpriced; fallbacks }[]; totalUsd }`
- **Catalog (`speech.catalog.ts`):**
  - `server`: can speak; key name `tts-token`; base address from `voice.baseUrl`.
  - `groq`: can listen; base `https://api.groq.com/openai/v1`; key name `speech-key-groq`; model `whisper-large-v3-turbo`; $0.04 per hour, 10 s minimum; key link https://console.groq.com/keys; key check `GET /models`.
  - `openrouter`: can speak and listen; base `https://openrouter.ai/api/v1`; key name `speech-key-openrouter`; key link https://openrouter.ai/keys; listen model chosen from `GET /audio/transcriptions/models` (prefer `whisper-large-v3-turbo`, then `whisper-large-v3`); speak model `microsoft/mai-voice-2.1-flash`.
- **Config:**
  - `speech.listen` defaults to `["groq","openrouter"]`; `speech.speak` defaults to `["server","openrouter"]`.
  - Both are type `list` (as `telegram.kinds` is) and owner-only.
  - Ids that can't do that role, and duplicates, are dropped. An empty or broken list reads as the default.
  - Lists are read fresh on every load, nothing is written back, so re-reading is safe.
- **Fallback policy (`speech.health.ts`, in memory per process, clock injected):**

  | Failure | Detected by | What happens |
  |---|---|---|
  | rate | 429 | cool down for `retry-after`, clamped 30 s to 24 h; without the header, 60 s × 2^strikes, max 30 min |
  | billing | 402 | cool down 1 h |
  | server / network / timeout | 5xx, fetch error, timeout | move on now; a 2nd failure in a row cools it down 5 min |
  | auth | 401 / 403 | refused until the key's fingerprint changes |
  | input | 400 / 413 / 415 / 422 | no cooldown; try the next provider once |

  - **Order of tries:** enabled providers in list order that have a key and are not cooling down. If all are cooling down, try the one that recovers first, once. A refused key is never tried.
  - **When a notice shows:** only when the first provider in the list changes state, so each problem shows once and is withdrawn when it recovers.
  - **Notice texts:**
    - "Listening now uses OpenRouter: Groq's free limit is used up until 07:00."
    - "Groq refused its key. Paste a new one in Settings › Speech providers. Listening uses OpenRouter meanwhile."
    - "To use voice, add a free Groq key in Settings › Speech providers."
- **Listening pipeline (`speech.listen.ts`):**
  - **Signature:** `transcribe(audio: Uint8Array, mime, hint: { seconds? }, d: ListenDeps): Promise<Heard | HeardFail>`.
  - **Format mapping:** audio type to file name: webm → `voice.webm`; ogg/opus → `voice.ogg`; mp4/m4a/aac → `voice.m4a`; mpeg → mp3; wav → wav. Anything else gives a plain "can't read" answer.
  - **Limits:** 20 MB (the Bot API download maximum) and 600 s.
  - **Request:** one OpenAI-shaped multipart client for both providers, with fields `file`, `model`, `language` (from `pickLang(ownerLanguage)`, as in `src/host/host.voice.ts:68`), `response_format=verbose_json` and `temperature=0`. Timeout 60 s, redirects not followed.
  - **Length and cost:** length is `duration`, else `usage.seconds`, else the hint. Cost is `usage.cost`, else the catalog price.
  - **Silence filter:** an empty result, or one of the phrases Whisper invents on silence (for example "terima kasih telah menonton"), gives "Didn't catch any words."
- **Privacy:**
  - Audio stays in memory only and is never written to disk or to the Telegram history copies (`MEDIA_EXT` has no audio types).
  - Logs keep only provider, seconds, ms and character count, never the transcript or the key.
  - The transcript then lives in the chat like typed owner text, masked by the existing paths.
- **Mic:**
  - A toggle, not press-and-hold: holding is awkward with keyboard and touch.
  - Size: 44 px on touch (`max-sm:size-11`); on desktop 32 px like the other icons in the row, which departs from your 44 px. Not verified with you.
  - Labels: "Talk", then "Stop and write it down", with `aria-pressed` and an m:ss timer. Esc discards. Recording stops by itself after 300 s, and clips under 0.7 s are dropped.
  - Recording format: webm/opus, then mp4 for Safari.
  - Wording: the tooltip says "your browser will ask to use the microphone". If he blocks it: "Microphone is blocked for this page. Allow it in the address bar, then try again."
- **Usage ledger:**
  - Stored in `<appDir>/speech/usage.jsonl`, mode 0600, appended to.
  - Over 2 MB it keeps 90 days, pruned under `src/storage/file.lock.ts`.
  - The Settings status for each provider comes from the last ledger row for that provider and role.

**Steps**

A. Core (merge first)
1. New files in `src/speech/`, as above: `speech.types.ts`, `speech.catalog.ts`, `speech.config.ts` (`speechSettings(c)` and `SPEECH_SETTINGS`), `speech.health.ts`, `speech.listen.ts` and `speech.usage.ts` (append, read since, summarise, prune; uses `appDir` from `src/app.paths.ts`).
2. `src/voice/voice.tts.ts:22-51`:
   - Add `"rate" | "billing" | "input"` to `TtsErrorCode`, and `retryAfterS?` to `TtsError`.
   - Map 429 and 402 in `call()`.
   - Export `call` so `speech.listen` reuses it.
3. `src/config/config.store.ts:90,137`: add a `speech?` field, passed through raw. `src/control/config.settings.ts:91`: spread `SPEECH_SETTINGS`.
4. `src/secrets/secrets.names.ts:15`: add `speech-key-groq` and `speech-key-openrouter` to `HOST_ONLY_SECRETS`.

B1. Server and Settings
5. New `src/server/speech.api.ts`. All routes are owner-only, from this computer or the owner's ssh tunnel; an agent gets 409 before the body is read.
   - `GET /api/speech` returns `SpeechView`.
   - `PUT` / `DELETE /api/speech/key/:id`: the key is checked with `isTokenShape`, stored with `storeSecret`, then a 5 s key check returns `{ saved, works, why? }`.
   - `PUT /api/speech/order { role, ids }` writes through `changeSetting`.
   - `POST /api/speech/transcribe`: raw body (`checkWrite` with `raw:true` and a 20 MB cap), `Content-Type: audio/*`, optional `x-audio-seconds`. Returns `Heard` or 422 with `{ error, notice }`.
6. New `src/server/speech.usage.api.ts`: `GET /api/usage/speech?since=` returns `SpeechUsage`. Register both modules in `src/server/api.routes.ts`.
7. Web:
   - New `src/web/lib/speech.client.ts`.
   - New `src/web/components/speech.providers.tsx` (≤150 lines): per row, status, a Listens/Speaks toggle, "Use first", a key field and a "Get a free key" link.
   - Mount it in `src/web/components/settings.sections.tsx:160`.
   - `src/web/components/voice.settings.tsx`: remove `KeyRow` (lines 54-107) and replace it with a link to Speech providers.
   - `src/web/lib/settings.registry.ts:82`: new search entries `speech-groq`, `speech-openrouter` and `speech-server`.

B2. Mic and Usage panel
8. New `src/web/lib/mic.record.ts`: `useMic({ onText })`, the format pick, and the upload (reuses the headers of `src/web/lib/workspace.attach.ts:65` `uploadFile`). New `src/web/components/mic.button.tsx`.
9. `src/web/components/workspace.composer.tsx:295`: add `<MicButton>` before Send. It appends the text and moves the cursor to the end (about 4 lines; the file is at 323).
10. New `src/web/components/speech.usage.tsx`. Mount it under `TeamSpendPanel` in `src/web/pages/analytics.page.tsx:132`, hidden when there are no rows.

C. Telegram and docs
11. `src/telegram/telegram.types.ts`: add `voice?: { file_id; duration; mime_type?; file_size? }` to `TgMessage`, and an optional `file?(path, maxBytes, timeoutMs?)` to `TgApi`. Optional so existing test fakes don't break.
12. `src/telegram/telegram.api.ts`: implement `file`. It downloads `GET {base}/file/bot{token}/{path}`; the path must match `^[\w./-]{1,200}$` with no `..`. The read is size-capped and errors go through `clean()`, never with a `cause`.
13. New `src/telegram/telegram.listen.ts`, which turns a voice note into `{ text } | { why }`:
    - Check duration and size first: "Voice notes up to 10 minutes are read; this one is 14 minutes. Send it in parts or type it."
    - Then a best-effort `sendChatAction typing`, `getFile`, the download, and `transcribe` as `audio/ogg`.
14. `src/telegram/telegram.inbound.ts:202-206`: add `listen?` to the inbound deps.
    - For a voice message without text: `say("Heard: …")` (cut to 300 characters), then `onText(text, forwarded, by)`. Push orders still need the Confirm button.
    - It is recorded with `{ ...m, text }` after transcription, and commands never come from voice.
    - With no key: the Settings line.
15. `src/telegram/telegram.host.ts`: wire `listen`, about 3 lines (the file is at 350).
16. Docs: `docs/configuration.md` (Speech providers), `docs/privacy.md` (audio handling), `docs/whatsnew.md`.

D. Speaking fallback (phase 2, after A)
17. New `src/speech/speech.speak.ts`:
    - `speakChain(d)` tries `speech.speak` in order: `server` with today's settings, then `openrouter` through the existing `synthesize`.
    - The OpenRouter voice comes from `GET /audio/speech/models`, cached 24 h: an `id-ID` voice, else that provider is skipped with a plain note.
    - Usage rows record character counts.
18. `src/voice/voice.host.ts`:
    - `tts()` (lines 146-154) uses the chain and drops the same-provider retry when a fallback exists.
    - The key check in `process()` (line 226) passes when any speaking provider has a key.
    - Notices go through `say()`.
19. `src/voice/voice.replies.ts:116`: ready means any speaking key. `src/host/host.voice.ts`: pass the chain deps.

**Parallel split**

| Group | When | Files it owns |
|---|---|---|
| A | first | `src/speech/{types,catalog,config,health,listen,usage}.ts`, `voice.tts.ts`, `config.store.ts`, `config.settings.ts`, `secrets.names.ts` |
| B1 | after A | `speech.api.ts`, `speech.usage.api.ts`, `api.routes.ts`, `speech.client.ts`, `speech.providers.tsx`, `settings.sections.tsx`, `settings.registry.ts`, `voice.settings.tsx` |
| B2 | after A | `mic.record.ts`, `mic.button.tsx`, `workspace.composer.tsx`, `speech.usage.tsx`, `analytics.page.tsx` |
| C | after A | `telegram.types.ts`, `telegram.api.ts`, `telegram.listen.ts`, `telegram.inbound.ts`, `telegram.host.ts`, the 3 docs |
| D | after A | `speech.speak.ts`, `voice.host.ts`, `voice.replies.ts`, `host.voice.ts` |

**Tests** (fake servers with `Bun.serve` on localhost, base address passed as a parameter, as in `test/voice.tts.test.ts`)
- **A:**
  - New `test/speech.listen.test.ts`: Groq ok; 429 with `retry-after` moves to OpenRouter and gives one notice; 401 is refused until the key changes; a 400 gives one next try; type mapping; the silence filter; logs never contain the transcript.
  - New `test/speech.health.test.ts`, `test/speech.config.test.ts` and `test/speech.usage.test.ts` (pruning).
  - Extend `test/voice.tts.test.ts` for 429 and 402.
- **B1:** new `test/speech.api.test.ts`: agent gets 409 before the body is read, another machine is refused, the 20 MB cap, the key is never echoed, the order is checked.
- **B2:** pure helpers in `test/mic.record.test.ts` (format pick, appending text).
- **C:** new `test/telegram.listen.test.ts` (duration cap, download cap, token scrubbed); extend `test/telegram.inbound.test.ts` (a voice note is delivered and echoed; with no key a plain line) and `test/telegram.api.test.ts`.
- **D:** new `test/speech.speak.test.ts`; extend `test/voice.host.test.ts` (primary 5xx leads to OpenRouter).
- **Commands:** `bun test test/speech. test/telegram.listen test/telegram.inbound test/telegram.api test/voice.tts test/voice.host test/voice.api test/mic.record` and `bunx tsc --noEmit`.

**Risks and rollback**
- An empty Groq/OpenRouter answer or a hallucinated one would reach the manager; the filter, the "Heard:" echo and the Confirm step for push orders limit the damage.
- Free-tier caps reached (by the docs, possibly 100 notes a day): fall back to OpenRouter and show one notice.
- Rollback: revert the groups. Config `speech.*` is ignored by older code, and keys stay in the vault; delete `<appDir>/speech/`.

**Questions for the owner**
1. When he sends a voice note (Telegram or mic), should voice replies turn on by themselves for that conversation? Recommended: yes on Telegram, no from the dashboard mic. The plan currently leaves the mode unchanged.

Sources: [Groq STT](https://console.groq.com/docs/speech-to-text), [Groq rate limits](https://console.groq.com/docs/rate-limits), [OpenRouter STT](https://openrouter.ai/docs/guides/overview/multimodal/stt), [OpenRouter TTS](https://openrouter.ai/docs/guides/overview/multimodal/tts), [OpenRouter audio](https://openrouter.ai/docs/features/multimodal/audio)
## Manager decisions (2026-12-21)
- A Telegram voice note turns voice replies on for that Telegram conversation; the dashboard mic does not.
- Mic: 44 px on touch, row height on desktop (as planned).
