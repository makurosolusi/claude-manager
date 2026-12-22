### Research (Dec 2026, official first; verified where noted)
- OpenAI pricing (verified 2026-12-22, developers.openai.com/api/docs/pricing): GPT-Live `gpt-live-1.2` $0.05/min active, $0.07/min active+video, $0.02/min standby. GPT-Realtime token-priced: `gpt-realtime-2.1` audio $32/$64 per 1M in/out, `-mini` $10/$20; `gpt-realtime-whisper` and `gpt-live-transcribe` $0.017/min live transcription; `gpt-transcribe` $0.0045/min; `gpt-4o-transcribe` $6/$10 per 1M in/out; TTS `tts-1` $15/1M chars, `tts-1-hd` $30/1M chars, `gpt-4o-mini-tts` $12/1M audio out.
- OpenAI API (developers.openai.com/api/docs): WebRTC (`/v1/realtime/calls`), WebSocket, `POST /v1/realtime/client_secrets` (ephemeral, per session), GPT-Live sessions at `v1/live/sessions`, delegation modes: `responses` (OpenAI runs backend) vs `client` (your app runs backend). Client delegation events: `session.delegation.created` (metadata only, no utterance/audio), return via `session.commentary.append` / `session.thinking.append` / `session.instructions.append` (500-token cap, `delegation_id` required; `null` = session-wide steering). Transcript via `session.input_transcript.delta` / `session.output_transcript.delta`. No documented delegation timeout/cancel event; interrupting speech does not stop backend work. Indonesian: supported by live/realtime voice models; not separately verified per-model for Indonesian (mark unverified).
- OpenRouter (openrouter.ai/docs): STT `POST /api/v1/audio/transcriptions`, TTS `/api/v1/audio/speech`, discovery `GET /models?output_modalities=transcription` and `/audio/{transcriptions,speech}/models`. No realtime/live (audio endpoints return single JSON, no streaming/realtime documented). Capability is told by the `output_modalities` metadata field (not model name) for STT; TTS catalog has no realtime flag — unverified whether any OpenRouter audio model is realtime.
- Delegation pattern (openai/openai-realtime-agents Chat-Supervisor, plus official live-delegation guide): known weakness is added latency per delegated turn and stale-result risk; context to supervisor is app-managed, so the owner's exact words must be forwarded by the host.

### Part A — Settings › Voice in three steps

**A0. Schema: one source, capabilities.**
New union in `src/speech/speech.types.ts`: `VoiceUse = "listen" | "speak" | "live" | "realtime"` (live = live transcription, realtime = speech-to-speech conversation; keep `SpeechRole = "listen" | "speak"` for today's pipeline). Extend `SpeechModel` with `uses: VoiceUse[]` and keep `role` for back-compat. Provider catalog (`src/speech/speech.catalog.ts:36-47`) gains per-provider capability declaration:
- `openai` (new): `base: "https://api.openai.com/v1"`, key vault `speech-key-openai`, `keyUrl: "https://platform.openai.com/api-keys"`, `uses: ["listen","speak","live","realtime"]`, `listenModel: "gpt-4o-transcribe"`, `speakModel: "tts-1"`.
- `openrouter`: unchanged base `https://openrouter.ai/api/v1`, `uses: ["listen","speak"]` (realtime "unknown/0" from metadata; honest label "not offered" unless `output_modalities` proves otherwise).
- `server` (Custom): `uses` derived from its `/models` + `/audio/*` probes; unknown → "unknown".
Remove `groq` from `SPEECH_PROVIDER_IDS` (was `"server" | "groq" | "openrouter"`, `src/speech/speech.types.ts:4`).

**A1. Migration from Groq (never lose working voice).**
- Stored key: the Groq key is never copied or reused for OpenAI, because that would send a credential to another company. The vault entry stays untouched and the page offers to remove it.
- Chosen Groq model (`speech.models.listen.groq`, `speech.models.speak.groq`, `speech.voices.groq`): rewrite to `"auto"` (empty), and drop `groq` from `speech.listen`/`speech.speak`/`speech.primary.*` if present; insert `openai` where `groq` was. Config rewrite runs idempotently in `config.apply`/startup, logs one line.
- Free-tier hint: remove `free: true` Groq card and `HERO_KEY = "groq"` (`src/web/lib/voice.abilities.ts:100`, `voice.status.tsx:112-119`); hero now points at `speech-openai` (reword: no free tier — "Add an OpenAI key").
- `GROQ_KNOWN`/`fromGroq`/fixtures (`src/speech/speech.catalog.ts`, `speech.models.ts:41-50,169-182`, `test/fixtures/speech/groq.models.json`): delete; replace with `OPENAI_KNOWN` where OpenAI's `/models` gives no price/modality (prices from the table above, `OPENAI_PRICES_AS_OF = "Dec 2026"`).
- Docs/tests: `docs/configuration.md` (8 groq refs), `docs/research/speech-providers.md`, `CHANGELOG.md`; tests `speech.api.test.ts`, `speech.config.test.ts`, `speech.models*.test.ts`, `speech.pick.test.ts`, `speech.listen.test.ts`, `secrets.test.ts`, `settings.registry.test.ts`, `qc23/qc25.voice.*.test.tsx`, `mic.record.test.ts` — swap groq fixtures for openai ones.

**A2. New page layout (1440 / 390 ASCII).**
One page, three numbered steps, everything else in one fold at the bottom ("Advanced").
```
1440                                       390
┌ status line … [Fix it] ┐                ┌ status line ┐
│ 1 Connect               │                │ [Fix it]    │
│  [OpenAI] [OpenRouter] [Custom]  ← tabs │ 1 Connect   │
│  Key  [........] [Reset] [Test]         │  tabs 1-col │
│  Address [https://…]  [Reset]           │  Key  full  │
│  STT n · TTS n · Live n · Realtime n · Other n│        │
│ 2 Try                                   │ 2 Try       │
│  Provider [▼] Use [▼] Model/Voice [▼]   │  one per row│
│  [mic] or text…   ≈$0.0004  [Play]      │             │
│ 3 Use                                   │ 3 Use       │
│  Listens: OpenAI · gpt-4o-transcribe    │  one line   │
│  Speaks:  OpenAI · tts-1 · voice        │  each        │
│  Live words: browser (fallback OpenAI)  │             │
│  Fallback: OpenRouter → Custom          │             │
│ ▸ Advanced (cues, interrupt, subtitles, │ ▸ Advanced  │
│   companion, spoken updates, talk-over) │             │
```
Today's items placement (nothing lost): "What voice can do" abilities (`voice.abilities.tsx`) → the status line + step 3; Provider cards/keys (`speech.providers.tsx`) → step 1 tabs; Try (`speech.try.tsx`, preview, gallery, compare) → step 2; Listening/Speaking model+voice picks (`speech.role.tsx`, `speech.speak.tsx`) → step 3; Sound cues, Interrupt, End-on-leave, Subtitles, Companion, Spoken updates, Response speed, Talkover test → Advanced fold. Keep `data-spot` ids so ⌘K still lands (update `settings.registry.ts` labels: `speech-groq`→`speech-openai`, `voice-server`→`speech-custom` alias).
Exact wording: Step 1 title "Connect", per-tab "Key" with placeholder "Paste the key", "Address" placeholder "https://…/v1" with "Reset" (returns to config default), "Test connection" (proves key + lists model counts). Step 2 "Try a model": "Provider", "Use" (Speech to text / Text to speech / Live / Realtime), "Model or voice", "Record" or text, "≈ $…" before the button. Step 3 "Use in conversation": "Listens with", "Speaks with", "Live words", "If it fails". Empty state: status "Voice needs an OpenAI key first" + one Fix-it button. Error: provider line "OpenAI refused the key — paste a new one"; loading: "Checking…".

**A3. One-state rule (bug can't return).**
`SpeechChoice.primary` is the only selection state; every visible list derives from it. Fix speaking: `SpeakView` (`src/web/components/speech.speak.tsx`) must pass `VoiceGallery`/`VoiceHero` the models filtered by `primary` (reuse `RoleView`'s group derivation in `speech.role.tsx:211-213`). Add a component test asserting: pick OpenAI → only OpenAI models render; pick Automatic → all render.

### Part B — Realtime as ears/mouth, manager as brain

Options compared (10 min, Indonesian):
1. **Today's chain + live transcription** (browser → STT provider → manager → TTS): lowest cost (~$0.0045/min transcribe + TTS), full manager tools, but latency ~1-2 s/turn, no true full-duplex, interruption quality depends on local VAD. Quality: good.
2. **Realtime model as ears/mouth, manager as brain (client delegation)** — RECOMMENDED: GPT-Live full duplex, natural barge-in, owner's exact words forwarded to manager, manager does all work via its tools, answers spoken by GPT-Live. Latency: first word fast, full answer waits on manager turn (minutes, bridged by "still working" commentary). Cost: ~$0.05/min active + backend LLM/tools.
3. **Realtime model alone**: fastest and cheapest-feeling, but it cannot do the manager's real work (no repo/tools/approvals) — fails the goal "manager keeps doing the thinking and the work", and risks the voice model inventing results or approving things.

Sequence (recommended, WebRTC + client delegation):
```
Browser(WebRTC)          Host (key only here)          OpenAI GPT-Live        Manager (Claude session)
  |-- connect ------------>| POST /v1/live/sessions (delegation: client) ---->|
  |<-- ephemeral secret ----|                                                
  |-- offer/answer + audio ->|   session.input_transcript.delta  ──────────────|
  |                         |   session.delegation.created ────────────────────|
  |                         |   host builds task: owner's exact words (transcript)
  |                         |   + delegation_id ─────────────────────────────>│ manager works (tools, minutes)
  |<-- "still working" -----|   session.thinking.append (delegation_id) ───────│  (manager: keep talking via
  |                         |   session.commentary.append (result) <────────────│   worker sends progress)
  |<-- spoken answer -------|   GPT-Live speaks the appended result ───────────│
```
- Owner's exact words: host collects `session.input_transcript.delta` and maps them to the delegation; the delegated message to the manager is that verbatim text (plus `SPOKEN_LINE`-style note, reuse `src/voice/voice.spoken.ts`).
- Keeping the realtime model from answering about work: system/instructions for the live session say "You are a voice front-end only; never answer work questions, never invent results, never approve; for anything beyond small talk, delegate and speak only what the backend returns." No work tools are registered on the live session, so it physically cannot act.
- Long manager turn (minutes/workers): host sends `session.thinking.append` progress (e.g. "Still working… checking the server") every N seconds and a final `session.commentary.append`; GPT-Live speaks progress, keeping the channel warm; standby `session.wake_policy` for silence.
- Key on host: the real API key lives in the vault (`speech-key-openai`, host-only, already in `HOST_ONLY_SECRETS`); browser only receives the short-lived `client_secret` returned by the host. Browser never has a durable key.
- Fit: conversation mode (replace/augment the mic loop), companion and Central (same WebRTC surface), spoken updates (unchanged, still manager→TTS); spoken approvals stay typed — voice can relay but never authorizes.
- Provider types: OpenAI (Live/Realtime) supports this; OpenRouter today does not (no realtime) — leave as "not offered"; Custom only if the server implements the OpenAI Live/Realtime wire protocol.
- Limits/guards: cap session length (e.g. 10 min, extendable), standby after 60 s idle, cost guard = reuse `voice.maxPerHour`-style monthly cap, log usage minutes.

### File-by-file tasks (disjoint ownership, order A then live then realtime)
1. `src/speech/speech.catalog.ts` + `speech.types.ts` + `speech.models.ts` — add `VoiceUse`, `uses`, `openai` provider, drop `groq` (owner: A-worker). Tests: `speech.models*.test.ts`.
2. `src/speech/speech.config.ts` + `config.apply` — defaults `listen: ["openai","openrouter"]`, `speak: ["server","openai","openrouter"]`; migration of groq key/model/lists (A-worker). Tests: `speech.config.test.ts`.
3. `src/server/speech.api.ts` + `speech.models.api.ts` — counts-per-use on check, key/address writes for openai, base URL reset (A-worker). Tests: `speech.api.test.ts`, `speech.models.api.test.ts`.
4. `src/web/components/voice.page.tsx` + new `src/web/components/voice.steps.tsx` — three-step layout + Advanced fold (A-worker). Tests: `qc23/qc25.voice.*.test.tsx` (update fixtures).
5. `src/web/components/speech.speak.tsx` + `speech.role.tsx` + `speech.gallery.tsx` — primary-filtered lists (bug fix) (A-worker). Tests: `web.speech.gallery.test.tsx`, new filter test.
6. `src/web/lib/voice.abilities.ts`, `voice.status.tsx`, `settings.registry.ts`, `conversation.keys.ts`, `conversation.vad.ts`, `mic.record.ts` — hero/keys/⌘K wording Groq→OpenAI (A-worker). Tests: `settings.registry.test.ts`, `mic.record.test.ts`.
7. `src/secrets/secrets.names.ts`, `ops.catalog.ts`, `docs/*` — vault name, ops reason, docs (A-worker). Tests: `secrets.test.ts`.
8. Live transcription (new): `src/server/speech.live.api.ts` (OpenAI live-transcribe session via host) + `src/web/lib/live.words.ts` client (L-worker; parallel with 9). Tests: `speech.live.api.test.ts`.
9. Realtime (new, last): `src/server/realtime.api.ts` (client secret + session create), `src/voice/voice.realtime.ts` (host delegation handler → manager send), `src/web/lib/realtime.client.ts` (WebRTC) (R-worker). Tests: `realtime.api.test.ts`, `voice.realtime.test.ts`. CSP: allow `wss://*.openai.com` and the WebRTC endpoints in the dashboard's CSP (extend `src/server/files.serve.ts` CSP map; verify current header first).

### Tests
`bun test` (~1 s); targeted `claude-manager test --changed` after each group; `bunx tsc --noEmit`.

### Risks and rollback
- Groq removal breaks voice: mitigated by config migration and keeping stored secrets; rollback = revert `speech.catalog.ts` (single file) plus migration guard.
- Realtime cost run-away: session-length and monthly cap before enable; disable via config flag `speech.realtime` default off.
- CSP/WebRTC failures: feature gated behind config; conversation mode falls back to today's chain unchanged.
- Unverified: per-model Indonesian support for live/realtime voices and OpenRouter realtime = none (stated as "unknown"/"not offered").

### Questions for the owner (recommended answers)
1. Real-time cost model: OK to bill ~$0.05/min while a voice conversation is active? (Recommended: yes, with a monthly cap and a visible "in call" meter.)
2. Should realtime replace conversation mode by default, or be an opt-in mode behind a switch? (Recommended: opt-in switch, today's chain stays default.)
3. Keep Groq available as a hidden/legacy option during a transition window, or fully remove the UI now? (Recommended: fully remove UI now; migration keeps data.)

Sources: [OpenAI pricing](https://developers.openai.com/api/docs/pricing), [GPT-Live model](https://developers.openai.com/api/docs/models/gpt-live-1.1), [GPT-Live guide](https://developers.openai.com/api/docs/guides/live), [Live conversations](https://developers.openai.com/api/docs/guides/live-conversations), [Live delegation](https://developers.openai.com/api/docs/guides/live-delegation), [Realtime agents](https://developers.openai.com/api/docs/guides/realtime), [OpenRouter audio](https://openrouter.ai/docs/guides/overview/multimodal/stt), [OpenRouter audio announcement](https://openrouter.ai/blog/announcements/announcing-audio-apis/), [openai-realtime-agents](https://github.com/openai/openai-realtime-agents).

### Decisions (2026-12-22)
- Owner: realtime is a switch that starts off, with a monthly cost cap. Today's way of talking stays the default.
- Owner: realtime is only ears and mouth; the manager stays the brain and does the work.
- Owner: Groq is removed, OpenAI takes its place.
- Manager: the cap starts at $10 a month (about 200 minutes at $0.05), can be changed next to the switch, and shows what is used. At the cap realtime stops and talking goes on the usual way.
- Manager: order is the new page, then live transcription, then realtime.
