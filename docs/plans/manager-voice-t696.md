STATUS: DONE: Manager voice is designed in 9 steps and 4 coder groups that own separate files. Nothing was edited, no test was run, and neither the TTS server nor Telegram was called.

Summary: one new module `src/voice/` hooks into two places that already exist:
1. **Telegram notifier push.** Every owner notice already passes through `push` (`src/telegram/telegram.host.ts:168`). Asks, failures, done, node milestones and owner alerts all arrive there, already filtered for "kind on", "dashboard watched" and dedupe.
2. **Closing cards.** The board hook (`src/host/host.wiring.ts:248`) gives the laptop its "done" and "needs you" signal. Telegram deliberately ignores cards (`telegram.host.ts:304`).

For each batch a cheap model (`tiers.basic`, haiku) writes 2–4 spoken sentences, and the TTS server reads them through the OpenAI-style `POST /audio/speech`. Where it plays depends on presence:
- the owner is active at this Mac or a dashboard → text only;
- this Mac is idle and unlocked → plays on this Mac with afplay, using `playerArgv` from `sounds.play.ts:46`;
- the Mac is locked → Telegram voice note. This needs a `"sendVoice"` method in `sendPhoto` (`telegram.outbox.ts:174,181`).

Quiet hours and sleep mode mean no voice at all.

The simpler route, already in the plan: the dashboard tab runs on the same Mac, so afplay gives the same sound without autoplay permission or a new WebSocket frame. Tab Web Audio is left out of v1. "Start before the download ends" is done by sending one TTS request per sentence and playing each as it arrives, so no stream parsing is needed.

Task split:
- **A** (engine, new `src/voice/*` plus config, secret-name and URL-check edits)
- **B** (Telegram taps)
- **D** (API and web)

A, B and D run in parallel. **C** (host wiring and verb registry) runs after A and B.

Cost per spoken update: about $0.002 for the summary, $0 on nguomong, or about $0.005–0.008 with OpenAI TTS. With the default cap of 6 per hour that is at most about $0.06 per hour. Prices were not re-checked.

Questions for the owner:
1. Is it OK to drop the dashboard-tab Web Audio playback in v1 and use afplay on this Mac?
2. Should `tts-token` be host-only, so agents cannot use it with `secret exec`?

Details

**Current state (path:line)**
- Owner notices: `createNotifier` at `src/telegram/telegram.notify.ts:98`. `wanted()` at :116 checks kind on, Telegram enabled, and "watched unless AFK". Quiet hours hold items (:130). Node kinds are mapped at :34, and progress is never relayed.
- Every item goes through `push` at `telegram.host.ts:168`. Milestones, owner alerts and owner text go through `channel.push` at :286, which also calls `push`.
- Milestone kinds `done, ask, blocker, alert` are defined at `telegram.milestone.ts:31`. The plain-words cleaner `ownerText()` is at :72.
- Closing cards: `Card` at `src/board/board.types.ts:57`; the hook is wired at `host.wiring.ts:248`.
- Quiet hours: `inQuietHours()` at `telegram.config.ts:58`. Sleep mode: `sleeping()` at `host.wiring.ts:293`. AFK flag: `telegram.host.ts:217`. Dashboard watching: `subscribers.has` at `host.wiring.ts:314`.
- Telegram file upload: `sendPhoto()` at `telegram.outbox.ts:184`, with methods photo/document/video/animation only. There is no sendVoice today.
- Secrets:
  - `readVaultValue()` at `src/feedback/feedback.vault.ts:10` (3 s timeout, never prompts);
  - `HOST_ONLY_SECRETS` and `SECRET_CODE_NAMES` at `src/secrets/secrets.names.ts:15,22`; the comment there requires every new module that reads a secret to be added;
  - `secret exec` refuses host-only names (`src/commands/secret.command.ts:48`); `secret set` allows them.
- Cheap model call: `oneshot()` at `src/claude/claude.oneshot.ts:119`; example `brain.summarize.ts:76` with `tiers.basic` (`brain.consolidate.ts:162`).
- Owner language: `configuredLanguage`/`pickLang` at `telegram.lang.ts:23,31`. Masking: `maskText` (used at `nodes.outbox.ts:95`) and the vault redactor at `telegram.host.ts:165`.
- Config: setting rows at `src/control/config.settings.ts:72-90`; dotted keys are written generically (`config.change.ts:54`); `Config` at `config.store.ts:47`. URL check `assertUrlUsable()` at `feedback.config.ts:24` allows loopback only under test.
- Settings UI: Notifications section at `src/web/components/settings.sections.tsx:151`; registry at `src/web/lib/settings.registry.ts:76-79`. Route pattern to copy: `src/server/telegram.api.ts`. Verb registry: `src/host/host.types.ts:75,226,240`.
- No camera or microphone is used anywhere. `.codegraph/` is absent.

**Design**
1. **Events.** `VoiceItem {key, kind: "done"|"ask"|"alert", who, text, at}`.
   - From Telegram pushes: approvals/questions → ask; failed → alert; done → done; summary/other are skipped. The text is vault-redacted first.
   - From cards: state done, nothing open and at least one done line → done; state done-debt with owner debt → ask; chat managers only, not unattended ones. Key: `card:<id>:<sha16(done)>`.
2. **Gate.**
   - Dedupe a key for 6 h. Hold at most 1 done per manager per 10 min.
   - Batch: flush 30 s after the first item, or 5 s after an ask/alert; at most 5 items per batch.
   - Cap: `voice.maxPerHour`. Drop items older than 15 min.
   - Decide the route before summarizing, so a "text" route costs nothing. Only runs when this machine is not a node (`readRole()`).
3. **Spoken summary.** `oneshot` with `tiers.basic`, `budgetUsd` 0.02, schema `{speech: string}`.
   - Rules: 2–4 sentences, at most 450 characters, owner language (`voice.lang` or `pickLang`, default id); no code, ids, links, paths or hashes; numbers in words; say who and what the owner must do.
   - Input is cleaned and masked before the call, and the output is cleaned again with `cleanForSpeech`.
   - If the model fails, a fixed template is used instead, e.g. "Kabar dari {who}: {first line}".
4. **Presence.** `probePresence()` runs only when a decision is due, on macOS only, with a 2 s timeout. No TCC prompt is needed (this has not been tested on the machine).
   - `ioreg -c IOHIDSystem -d 4` reads `HIDIdleTime` in nanoseconds.
   - `ioreg -n Root -d1 -a` reads `CGSSessionScreenIsLocked`.
   - `pmset -g assertions`: if another app holds `PreventUserIdleDisplaySleep`, the owner is treated as present (watching a video). caffeinate and claude-manager do not count.

   `route()` is a pure function:
   - quiet hours or sleep → text
   - dashboard input seen within `awayMin` → text
   - HID idle < `awayMin` → text
   - owner wrote on Telegram in the last 2 min → text
   - where is auto or computer, and the Mac is unlocked with a player → computer
   - where is auto or telegram, and Telegram can send → telegram
   - otherwise → text
5. **Playback.**
   - Computer: synthesize each sentence; sentence n plays with afplay while n+1 downloads. Temp files are mode 0600, under 5 MB and deleted after playing. Volume is `soundVolume`. A player is killed after 60 s.
   - Telegram: one mp3 for the whole text, sent with `sendVoice`, caption = the spoken text. Telegram accepts MP3 as a voice note ([Bot API](https://core.telegram.org/bots/api)).
   - One playback at a time; new batches wait in the queue.
6. **TTS client.** `POST {baseUrl}/audio/speech`, Bearer token, JSON `{model, voice, input, response_format: "mp3", lang}`, 20 s timeout ([OpenAI spec](https://developers.openai.com/api/reference/resources/audio/subresources/speech/methods/create): input ≤ 4096 characters, formats mp3/opus/wav/pcm). `GET {baseUrl}/audio/voices` returns a list of strings or `{id|name}` objects; on 404 or an unknown shape the client falls back to `F1..F5, M1..M5`.
7. **Failures.**
   - 401/403: pause 30 min and show one host notice, "Manager voice: the speech server refused the token; run `claude-manager secret set tts-token`".
   - Network error or 5xx: retry once after 2 s. After 3 failures in a row: pause 15 min and show one notice, "speech server not answering; updates stay text only". A success removes the notice.
   - Without a token, nothing runs and Settings shows the command.
   - The token is never logged or returned. The URL check allows https only, no user or password in the URL, and loopback only under test.

**Config keys** (`voice.*`; owner-only for `baseUrl`, `model` and `enabled`)

| Key | Default | Notes |
|---|---|---|
| `enabled` | true | Works as soon as `tts-token` exists |
| `where` | "auto" | auto / computer / telegram |
| `awayMin` | 5 | range 1–120 |
| `maxPerHour` | 6 | range 1–30 |
| `baseUrl` | https://nguomong.malikkurosaki.com/v1 | |
| `model` | supertonic-3 | |
| `voice` | F1 | |
| `lang` | null | null = owner language |

Token: vault name `tts-token`. No migration: a missing `voice` object means the defaults.

**Interfaces**
- `src/voice/voice.config.ts`: `VoiceSettings`, `VOICE_DEFAULTS`, `voiceSettings(c)`, `VOICE_SETTINGS: Setting[]`, `TTS_TOKEN_SECRET`, `FALLBACK_VOICES`.
- `voice.tts.ts`:
  - `synthesize(cfg: {baseUrl, model, voice, lang, token}, input, o?: {fetch?, timeoutMs?}): Promise<Uint8Array>`
  - `listVoices(cfg, o?): Promise<string[]>`
  - `TtsError{code: "auth"|"server"|"network"|"timeout"|"format"}`
- `voice.speech.ts`: `spokenSummary(items, lang, {model, claudeBin, run?, signal?}): Promise<{text, costUsd, via: "model"|"template"}>`, `cleanForSpeech`, `splitSentences`.
- `voice.presence.ts`: `PresenceFacts {hidIdleMs, locked, mediaAwake, webSeenAt, telegramAt}`, `route(facts, settings, {now, quiet, telegram, canPlay}): "text"|"computer"|"telegram"`, `probePresence({platform?, run?})`.
- `voice.host.ts`: `startVoice(d: VoiceDeps): VoiceHost {offerItem(item: OutItem), onCard(id, card), handlers, dispose()}`.
  - `VoiceDeps`: `settings`, `token`, `lang`, `quiet`, `telegram: {sendable, sendVoice(blob, caption), ownerActiveAt}`, `nameOf`, `isChat`, `notice`, `withdraw`, `log`, `now`, `claudeBin`, `volume`.
  - Test seams: `fetch`, `run`, `probe`, `play`.
- `voice.verbs.types.ts`: `VOICE_VERBS = ["voice.status", "voice.test", "voice.seen"]`.
  - `voice.status` → `{enabled, token: boolean, route, presence, lastSpokenAt, lastError, spokenThisHour, voices}`.
  - `voice.test` takes `{where?}`, speaks a fixed sentence, at most once per 10 s, and returns `{ok, ms}`.
  - `voice.seen` takes `{}`.
- Telegram host: `TelegramHostDeps.voice?: (item: OutItem) => void`; `TelegramHost.sendVoice(audio: Blob, caption: string): Promise<number>`, `ownerActiveAt(): number | null`, `voiceSendable(): boolean`.
- HTTP:
  - `GET /api/voice` → `{settings, status | null, hostDown?}`
  - `PUT /api/voice/settings` with `{key, value}`
  - `POST /api/voice/test` with `{where?}`
  - `POST /api/voice/seen`
  - Owner only, from this computer or the owner's tunnel (same guard as `telegram.api.ts`).

**Steps and parallel split**

- **A — engine**
  - Files: new `src/voice/voice.config.ts`, `voice.tts.ts`, `voice.speech.ts`, `voice.presence.ts`, `voice.host.ts`, `voice.verbs.types.ts`; edit `src/config/config.store.ts` (`voice?: Partial<VoiceSettings>`), `src/control/config.settings.ts` (`...VOICE_SETTINGS`), `src/secrets/secrets.names.ts` (add `"tts-token"` to `HOST_ONLY_SECRETS` and `"voice.tts"`/`"voice.host"` to `SECRET_CODE_NAMES`), `src/feedback/feedback.config.ts` (`assertUrlUsable(value, key = "feedbackUrl")`).
  - Tests: new `test/voice.tts.test.ts` (fake `Bun.serve` port 0: checks Bearer header and body, 401→auth, 500→server, slow→timeout, voices fallback), `test/voice.speech.test.ts` (fake `run`: model path, template on failure, cleaning strips URLs, paths and hex ids, masks a vault value), `test/voice.presence.test.ts` (ioreg/pmset output parsing, route table), `test/voice.host.test.ts` (batching, dedupe, cap, quiet hours, stale drop, token missing, fake play and fake sendVoice, failure notices once).
- **B — Telegram taps**
  - Files: `src/telegram/telegram.outbox.ts` (`"sendVoice"` method, field `voice`); `src/telegram/telegram.host.ts` (`push` calls `d.voice?.({...item, text: redact(item.text)})`; add `sendVoice`, `ownerActiveAt` (wrap `record` at :248) and `voiceSendable`; stub them in `offHost` :151). The file is at 346 lines, so keep the addition to about 8 lines.
  - Tests: `test/telegram.outbox.test.ts` (sendVoice form field), new `test/telegram.host.voice.test.ts`.
- **C — wiring** (after A and B)
  - Files: `src/host/host.wiring.ts` (start voice; pass `voice: (i) => voice?.offerItem(i)` to `startTelegram` :314; `onCard` :248 also calls `voice?.onCard`; `notice`/`withdraw`; add `voice.handlers` to handlers :320; dispose in `onStopping`); `src/host/host.types.ts` (`VoiceVerbs` in `HostVerbs` :75, `...VOICE_VERBS` :237, `voice.status` in `SHUTDOWN_SAFE` :243).
  - Test: extend `test/telegram.host.voice.test.ts`. Ownership: C adds the wiring case in a new `describe`, after B is merged.
- **D — API and web**
  - Files: new `src/server/voice.api.ts`; `src/server/api.routes.ts` (register the module); new `src/web/lib/voice.client.ts`, `src/web/lib/use.voice.seen.ts` (visible tab plus pointer/key input → POST at most every 60 s); new `src/web/components/voice.settings.tsx` (status, on/off, where, away minutes, voice picker, Test voice, Advanced: baseUrl/model/lang, the `secret set tts-token` hint); `src/web/components/settings.sections.tsx` :158 (add a "Manager voice" group); `src/web/lib/settings.registry.ts` (entry covering the voice.* keys); `src/web/app.tsx` (mount the hook); `docs/configuration.md`.
  - Tests: new `test/voice.api.test.ts` (fake host caller; agent gets 409; non-local refused; settings key whitelist), `test/web.voice.test.ts`.

Commands: `bun test test/voice. test/telegram.outbox.test.ts test/telegram.host` and `bunx tsc --noEmit`. A manual check that sound plays on this Mac is left to the owner.

**Privacy and safety**
- Only masked, summarized text leaves the machine. No camera, microphone or screen capture.
- `ioreg` and `pmset` are read-only.
- Tests can never reach a non-loopback URL. The token is read only inside the host.

**Risks and rollback**
- Unwanted speech: an idle but unlocked Mac in a meeting. Covered by the `pmset` check; the owner can also set `where` = telegram.
- A Telegram text and a voice note for the same event arrive together. This is intended: the voice note is the short version.
- `voice.seen` could be faked by an agent to keep voice silent. Low impact.
- `ioreg` key names can change between macOS versions. If they cannot be read, the route falls back to telegram or text.
- Rollback: `claude-manager config set voice.enabled false`, or revert `src/voice/` and the few changed lines. No stored data changes.

Sources: [OpenAI createSpeech](https://developers.openai.com/api/reference/resources/audio/subresources/speech/methods/create), [Telegram Bot API](https://core.telegram.org/bots/api), [gramio sendVoice](https://gramio.dev/telegram/methods/sendvoice)