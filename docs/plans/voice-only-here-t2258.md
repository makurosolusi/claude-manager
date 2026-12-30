# Voice runs on this computer only (T-2258)

The owner's order, 30 Dec 2026: "hapus yang lain sisakan hanya this computer". OpenRouter, OpenAI, a server of your own and the live conversation through
OpenAI go. What stays: tinyasr listens, Supertonic 3 speaks, both on the machine that runs claude-manager. The speed of dictation is a piece of its own
(`speech-local-t2258.md`).

Short names: `sp/` = src/speech, `sv/` = src/server, `wc/` = src/web/components, `wl/` = src/web/lib.

## What is true afterwards
1. Both roles always resolve to `["local"]`. No code path calls a speech service, whatever old settings or keys say. This is the promise the page makes, so a
   test proves it with old settings, fake keys and a `fetch` that throws on every address that is not this computer.
2. Old settings are read by nobody and make no error. They are never rewritten, so an older version still finds them. `voice.voice` stays in use.
3. Old service keys are never deleted by the app. They stay out of every process but the host, until the owner presses Remove.
4. The page: status, this computer, try it, your voice, more. No tabs, prices, order or "optional".
5. A machine or a language that can't gets one plain sentence, no warning colours and no homework.
6. No stand-in by the browser: its recogniser can send the sound to its maker. The `say` voice of macOS stays while files are missing; it is on the machine.
7. The files come by themselves: listening with the first visible dashboard, speaking when spoken replies are on or the Voice page is opened.
8. Chat models, their connections, keys and gateway are not touched.

## Stage A: behaviour and page (installed together, never one alone)
A1 commits the shared types first. A2 starts from that commit and from the merged dictation piece.

### A1, server
- sp/speech.types.ts: the types below. sp/speech.catalog.ts: `isProviderId` true only for "local" where `localHere()`; `OLD_KEYS` (openai, openrouter,
  server = "Custom", groq). The spec table stays until stage B.
- sp/speech.config.ts: `speechSettings` returns `["local"]` twice; `hereFirst` true; the rows of the services, order, cap, auto and live go.
- sp/speech.live.config.ts: always local; `onlyHere` always ready or waiting.
- sp/speech.usage.ts:92 goes over all of `SPEECH_PROVIDERS`, or past costs vanish from Analytics.
- sp/speech.view.ts, speech.listen.ts, speech.speak.ts: the new fields; no words about services or keys.
- sv/speech.api.ts: PUT key, address, order, auto and POST test, check go. DELETE key takes only `OLD_KEYS`. The owner guards stay.
- sv/speech.live.ts: only `startLocal`. sv/speech.models.api.ts: PUT choice and custom go; tries and preview ignore `id` and `model`.
- sv/speech.realtime.api.ts goes, with its line in sv/api.routes.ts.
- sv/voice.api.ts: `baseUrl`, `model` and PUT key go. `seen` with visible = true starts fetching the listening files, `setReplies` on = true the speaking ones:
  once per set, again after 10 minutes at the earliest, under the lock that is there (local.files.ts).
- src/host/host.voice.ts: `fetchFilesSoon` also gets the speaking files when replies or updates are on; no cap.
- src/voice/voice.config.ts, voice.explicit.ts (the preview calls a server address today and must use the local voice), voice.host.ts (every field of
  VoiceStatus stays filled for older nodes), voice.replies.ts.
- src/control/config.settings.ts, config.change.ts, sv/config.api.ts: `goneSetting(key)`; `config set` on one exits 2 with "speech.primary.listen is gone: this
  computer listens and speaks by itself, nothing to set." `config list` leaves it out.
- src/control/ops.catalog.ts, src/commands/guide.voice.ts, src/mcp/mcp.voice.ts: words and verbs.

### A2, page
- Goes: wc/speech.order, speech.providers (`HINT`, `TestResult` move to voice.step.tsx), speech.role, speech.realtime.try, wl/speech.realtime.client.ts.
- Changes in wc/: voice.page, voice.step, voice.step.connect, voice.step.try, voice.step.use (LanguageRow stays), speech.here (FilesRow, About and licences
  stay), speech.speak, speech.gallery, speech.voice.hero, speech.voice.card, live.preview.row (one switch), voice.status, voice.abilities, voice.button,
  speech.try, recording.start, recording.panel.
- Changes in wl/: live.options.ts (without the `speech.live` row it would fall back to the browser's recogniser: use only `live.onlyHere`, never
  `createLive`), speech.client, speech.here, speech.gallery, speech.models.client, voice.abilities, voice.client, companion.ready, conversation.keys,
  conversation.start, conversation.vad, mic.record: no service words, prices or key links.
- wl/settings.registry.ts and its `.id.ts`: removed `covers` and spots go.
- docs/{configuration,notes,privacy,troubleshooting}.md, one changes/ fragment.
- Stays: voice.settings, voice.cues, voice.talkover, voice.speed, speech.usage, speech.player.

### Types and routes
```ts
// SpeechView, new
cant: Record<SpeechRole, "machine" | "language" | null>;
oldKeys: { id: "openai" | "openrouter" | "server" | "groq"; name: string }[];
```
- Stay: `providers` (0 or 1 entry), listenReady, speakReady, builtInVoice, last, live. Until stage B, for a tab that is still open: auto = true, saved,
  monthUsd = 0, notice and retired = null.
- Routes that stay: GET /api/speech, /models, /usage, live; POST files, transcribe, try/listen, try/speak, preview, warm; DELETE key/:id. The voice is saved
  with PUT /api/voice/settings `{key:"voice"}`.
- Settings that stay: speech.livePreview, bargeIn, endOnLeave, cues.*; voice.enabled, where, awayMin, maxPerHour, whenPresent, voice, lang.

### The page, top to bottom
1. Status, one of:
   - "Voice is ready. You can talk and your managers can talk back, all on this computer."
   - Fetching: the words `waitingLine` has today.
   - "Your managers can talk to you. This computer can't hear French yet. It hears Indonesian, Malay, English, Spanish, Italian and Portuguese."
   - "Voice can't run on this computer. It needs 64-bit macOS, Windows, or Linux with glibc. Text works as always."
2. **This computer**: "Listens and speaks here. Nothing you say or hear leaves it." Rows Listening and Speaking with the state of their files and "Get it now" or
   "Try again"; About these voices; Licences. Only if there are any: "Old keys (OpenAI, OpenRouter) are still saved. Nothing uses them." [Remove]
3. **Try it**: "Trying changes nothing." The dictation try of the speed piece, "Upload a clip", "What it should say", Play.
4. **Your voice**: the ten cards Play, Use, In use; Language; Show words while I speak.
5. **More voice settings**, closed: as today without the services.

### Cases
1. OpenRouter chosen and a key saved → `["local"]`; the key is kept and offered for removal.
2. The owner's install → voice F3 stays, his server address is ignored; only the page changes.
3. French → speaks (local.tts.ts), does not hear (local.pins.ts): the French line above.
4. Alpine → nothing local runs: the mic says the "can't run" line, reading aloud is silent, text and recordings are kept.
5. Telegram voice notes and meeting recordings → they read the same order, so they are written down here.
6. `config set` on a removed key → the sentence above, exit 2.
7. An old link or palette entry to a removed part → the Voice page opens at its top.
8. An older laptop or node → status fields stay filled; unknown verbs are answered as today.

### Tests
- New, A1: test/speech.only.here.test.ts (the promise in 1: transcribe, speak, preview, Telegram, notes), gone settings, DELETE of each old key, the fetches ahead.
- New, A2: no service names on the page; the French, Alpine and old-keys states; the browser's recogniser is never made.
- Go, A1: speech.custom (and its fake), voice.custom, voice.address, speech.realtime.api. A2: web.speech.{providers,role,realtime}, qc25.voice.models.

## Stage B: the dead code goes
Done (B2 and B1): the files named under B1 are gone, but for live.meter, which stays and only counts the seconds.
- **B2 first**: src/notes/notes.rec.text.ts (price, cap, keys), notes.rec.host.ts, notes.rec.types.ts (old "cap" and "no-key" values stay readable),
  src/telegram/telegram.listen.ts, dead exports in wl/.
- **B1 then**: sp/ address, models.fetch, models, openai, pick, probe, rank, reader, reader.check, reader.trial, why, keys, live.meter (about 1,550 lines) with
  their tests and fixtures. Before that the local part of `speakConfig` moves to speech.speak.ts, `LIVE_RATE` and `LIVE_BYTES_PER_S` to speech.live.ts;
  speech.voices.known keeps the sample text, voice.tts keeps synthesize. `SpeechProviderId` becomes "local", `UsageRow.id` a string.
- Never goes: `readJsonCapped` (models.sources.ts uses it), `SpeechCallError` (local.run.ts), `THANKS` (tasks.autofile.ts), speech.languages, speech.health,
  the names in secrets.speech.names.ts.

## Risks
- A1 without A2 would bring the browser's recogniser back: they are installed together.
- Who used a service for a language this computer can't hear loses dictation; the status line says so.
- First use fetches about 34 MB for listening and 157 MB for speaking.
- Undo: revert the merge of the stage. Settings and keys were never rewritten, so the old setup works again.
