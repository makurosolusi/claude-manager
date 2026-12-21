STATUS: DONE: Manager voice access is designed as a plan in 3 coder groups that own separate files. I edited nothing and ran no tests or typecheck.

- **Recommendation:**
  - The host spots the owner's voice words in his own messages (dashboard `send` with `owner:true`, and Telegram messages he did not forward) and turns "voice replies" on or off per conversation. Agent and peer text never reach that code.
  - Four new host verbs (`voice.speak`, `voice.replies`, `voice.samples`, `voice.use`) serve MCP tools and one CLI command, `claude-manager speak`.
  - None of them works unless the owner wrote to that manager in the last 15 minutes. That rule covers abuse, quiet hours and sleep in one place.
- **Engine reuse:** all speech goes through the existing engine (`guarded`, the clip broadcast, afplay, `sendVoice`, `cleanForSpeech`).
- **Voice samples:** gender comes from the F/M prefix, plus any extra fields the server sends. He picks a number by ear; there is no built-in trait table.
- **Findings:**
  - `src/voice/voice.host.ts` is at 401 lines, so the owner-asked test and preview move into a new `voice.explicit.ts`.
  - `src/telegram/telegram.host.ts` is at 349 and `src/host/host.wiring.ts` at 368; the plan adds at most about 5 lines to each.
  - The `send` verb already carries `owner` (`src/server/managers.id.api.ts:109`, `src/host/host.dispatch.ts:181-193`).
  - `CLIP_MAX = 5` (`src/voice/voice.clips.ts:4`) would drop samples, so it goes to 12.
- **Risks:** a wrong match on his words is visible (chip) and one word undoes it. A Telegram answer from the status shortcut and the manager's own follow-up turns are not spoken in v1.
- **Next:** run group A first, then B and C in parallel against the shapes below.

## Details

**Options and trade-off**

Turning the mode on:
1. **Code check of his words** (chosen): no cost, instant, fixed behaviour, fed only from owner channels.
2. **Manager prompt rule only**: understands any wording, but costs a turn, can be forgotten, and injected text could talk a manager into it.
3. **Both** (chosen as the backup): code catches the listed phrases; the manager toggles for other wordings with `speak --replies`, under the same 15-minute rule.

Voice traits:
- (a) Read extra fields from `/audio/voices` if the server sends them (`gender`, `age`, `description`): free, no setup. Chosen.
- (b) A built-in trait table: rejected. No official description exists. The only "clear / warm / deep" labels come from a community app for the older F1/F2/M1/M2 set, and Supertonic 3 has F1–F5 and M1–M5 ([Android app](https://github.com/SUP3RMASS1VE/SuperTonic-TTS-Andriod), [supertonic-py](https://supertone-inc.github.io/supertonic-py/quickstart/), [HF supertonic-3](https://huggingface.co/FluidInference/supertonic-3-coreml)).
- (c) Play every voice of the asked gender and let him pick by number. Chosen together with (a). If he describes a voice ("this one sounds older"), the manager saves it to its brain, which already exists, so no new storage.

**Rules**
- **Fresh window:** the owner wrote to that manager within `FRESH_MS = 15 min` (per manager, with the channel he used).
- **What speech ignores:** speech for a fresh owner message ignores quiet hours, sleep, the "away only" rule, `whenPresent`, `voice.enabled`, `voice.telegram` and `maxPerHour`.
- **Replies to turns he did not start:** these follow quiet hours and sleep, and are spoken only in the dashboard conversation.
- **Caps:**
  - `EXPLICIT_PER_HOUR = 30` across the host (a constant, not a setting);
  - `speak`: one per 5 s per manager, at most 1000 characters;
  - samples: one call per 30 s, at most 10 voices;
  - spoken replies: at most 450 characters.
- **Masking:** vault values are masked first (`createRedactor` + `readableVaultValues`), then `cleanForSpeech`.
- **Where it plays:**
  - web: a ready tab, else this Mac if unlocked and able to play, else nothing (`why` explains);
  - telegram: a voice note if Telegram can send.
- **Turning on and off:** off is always allowed. Turning on (words, tool or API) requires the fresh window.
- **No speech key:** the mode still turns on, with `ready:false` and why "add the speech key in Settings › Notifications › Manager voice". The chip and the Telegram line say so. No terminal commands are ever suggested.
- **No double speech:** if `speak` ran during a turn, that turn's reply is not spoken again.

**Data shapes** (`src/voice/voice.types.ts`)
```ts
type VoiceScope = "web" | "telegram";
interface ReplyMode { on: boolean; at: number; by: "owner" | "manager" }
interface RepliesState { web: Record<string, ReplyMode>; telegram: ReplyMode | null; ready: boolean; why: string | null }
interface SpeakResult { spoken: boolean; where: "browser" | "computer" | "telegram" | null; why?: string }
interface VoiceInfo { id: string; gender: "female" | "male" | null; description?: string }
interface VoiceSample extends VoiceInfo { n: number }
```

New verbs (`voice.verbs.types.ts`):
- `voice.speak {managerId, text}` → `SpeakResult`
- `voice.replies {managerId?, scope?, on?, by?}` → `RepliesState` (no `on` = read)
- `voice.samples {managerId, match?}` → `{samples, where, why?}`
- `voice.use {managerId, voice}` → `{voice}`

Other interfaces:
- Host event (`host.event.types.ts`): `{type:"voiceMode"; id; managerId: string|null; scope; on; ready; at}`, sent to every tab.
- State file: `<appDir>/voice/replies.json`, written 0600 with `writeSecretFile`, shape `{version:1, web:{[id]:ReplyMode}, telegram:ReplyMode|null}`. A missing or broken file reads as everything off; forgotten managers are dropped when it loads. No migration.

**Steps**

**A. Engine** (merge first)
1. New `src/voice/voice.words.ts`: `voiceSwitch(text): "on"|"off"|null`.
   - On: bacakan, bacain, pakai/gunakan/pake suara, pakai/gunakan tts, mode suara, nyalakan suara, read it to me, read aloud, voice mode, use voice.
   - Off: pakai/gunakan teks/text, stop/matikan suara, tanpa suara, jangan bacakan, cukup teks, text only, stop voice.
   - "diam", "stop" and "mute" count only when the whole message is 4 words or fewer.
   - Off wins over on. Ignore code blocks, quoted text, messages over 400 characters, and anything `isDeliveredPrompt` flags.
2. New `src/voice/voice.explicit.ts`: `createExplicit(core)` with `speak(text, scope, {summarize})`, `samples(scope, match)` and `voices()`, plus the moved `test`/`preview`.
   - Each sample says "Ini suara nomor N, perempuan/laki-laki…", one after another. On Telegram the caption is `N - F2, female`.
   - The `match` text decides gender only.
3. `src/voice/voice.host.ts`: build `core` from `guarded`, `ttsCfg`, `tabReady`, `canPlay`, `probe` and `offer`; expose `explicit`. Must end at 400 lines or fewer.
4. `src/voice/voice.speech.ts`: `spokenReply(text, lang, o)`. A short, clean reply is spoken directly at no cost; otherwise a cheap model writes a first-person version; if that fails, use `cleanForSpeech`. Language comes from `s.lang`, else `plainLang`.
5. `src/voice/voice.tts.ts`: `listVoiceInfo` keeps `gender`/`description` when the server sends them; gender otherwise from the F/M prefix.
6. Small edits: `src/voice/voice.clips.ts` (`CLIP_MAX = 12`); the types and verb names in `voice.types.ts` and `voice.verbs.types.ts`.
7. New `src/voice/voice.replies.ts`: `createVoiceReplies(d)` with `ownerText(id, text, scope) → {flip, line}`, `onEvent(e)` and `handlers` for the 4 verbs.
   - Turn tracking: collect `message` events between `user` and `turn_end`, then `turnReply` (`telegram.relay.ts:121`).
   - Channel: a user event starting with `TELEGRAM_LABEL` or `FORWARDED_LABEL` is telegram, anything else web.
   - Holds the gates and caps above. `voice.use` writes `voice.voice` with `applyConfig`, only within the fresh window and only for a voice the server lists.

**B. Host, Telegram, tools**
8. `src/host/host.voice.ts`: `startRepliesFor({voice, list, sleeping, emit, log})`; `stoppedVoice` gets an `explicit` stub.
9. `src/host/host.wiring.ts` (about 5 lines): create `replies`; `onEvent` calls `replies?.onEvent`; add `voiceOwner` to the dispatch deps and `voiceWords` to the `startTelegram` deps; spread `...replies?.handlers`.
10. `src/host/host.dispatch.ts:181`: when `ownerArg(a)` is true, call `d.voiceOwner?.(id, text)`. Line 57: add `voiceMode` to the "send to all" list. Edit `src/host/host.event.types.ts` too.
11. `src/telegram/telegram.inbound.ts` `onText`: for a non-forwarded message, `const line = d.voiceWords?.(target, text); if (line) say(line)` before the status shortcut. Edit `src/telegram/telegram.host.ts`: pass `voiceWords` through.
12. New `src/mcp/mcp.voice.ts` with tools `speak {text?, replies?: "on"|"off"}`, `voice_samples {match?}` and `voice_use {voice}`; register them in `src/mcp/mcp.tools.ts`.
13. New `src/commands/speak.command.ts`: `speak "<text>"`, `--replies on|off`, `--samples [--match <t>]`, `--use <voice>`. Manager id comes from `HOST_SESSION_ENV`, as in `show`. Register in `src/commands/commands.registry.ts`.
14. `src/features/features.registry.ts`: a voice entry with words suara, bacakan, tts, voice, contoh suara and command `speak`. `src/roles/prompts/manager.prompt.ts:68`: one "Owner words" sentence for voice.

**C. Server and web**
15. `src/server/voice.api.ts`: `GET /api/voice/replies` and `PUT /api/voice/replies {scope, managerId?, on}`, behind the same owner guard as the existing voice routes.
16. `src/server/managers.hub.ts:98,109,169`: add `"voiceMode"` to the types `announce` passes on.
17. New `src/web/lib/voice.replies.ts` (`useVoiceReplies(managerId)`: initial GET plus live `voiceMode` frames) and new `src/web/components/voice.replies.chip.tsx` (speaker icon + "Voice replies"; a click turns it off; when not ready, a warning style that links to the voice settings).
18. `src/web/components/workspace.active.tsx:228`: mount the chip. Document the behaviour in `docs/configuration.md` (Manager voice).

**Parallel split:** A, B and C own the files listed under them; no file is in two groups. B and C code against the shapes above and merge after A.

**Tests**
- A: new `test/voice.words.test.ts` (phrase table, negation, quoted text, short "diam"); new `test/voice.replies.test.ts` (on/off flips, 15-minute gate, quiet hours with and without a fresh message, cap of 30, no double speech, persistence, telegram vs web channel); new `test/voice.explicit.test.ts` (where it plays, sample order and labels, gender filter); extend `test/voice.speech.test.ts` and `test/voice.tts.test.ts`.
- B: extend `test/telegram.inbound.test.ts` (forwarded text never flips) and `test/host.dispatch.test.ts` (`owner:false` never flips); new `test/mcp.voice.test.ts` and `test/speak.command.test.ts`; `test/features.map.test.ts` must still pass.
- C: extend `test/voice.api.test.ts` (agent gets 409, request from another machine refused).
- Commands: `bun test test/voice. test/telegram.inbound test/host.dispatch test/mcp.voice test/speak.command test/features.map` and `bunx tsc --noEmit`.

**Risks and rollback**
- Wrong word matches are visible and undone with one word.
- Several open tabs may each play the same clip (today's behaviour).
- An agent can speak only while the owner is talking to its manager, within the caps.
- Cost is at most about $0.06 per hour at the cap (estimate, not re-priced).
- Rollback: revert the 3 groups and delete `~/.claude-manager/voice/replies.json`. A `voice.voice` the owner picked stays in config.

**Questions for the owner**
1. Should the manager's own follow-up turns (a worker finishing) also come as voice notes on Telegram while voice replies are on? The plan says no for v1.
2. Should voice replies switch themselves off after a long quiet stretch, for example overnight? The plan keeps them on until he says "pakai teks" or clicks the chip.

Sources: [SuperTonic Android](https://github.com/SUP3RMASS1VE/SuperTonic-TTS-Andriod), [supertonic-py quickstart](https://supertone-inc.github.io/supertonic-py/quickstart/), [supertonic-3 on Hugging Face](https://huggingface.co/FluidInference/supertonic-3-coreml)
## Manager decisions (2026-12-21)
- Q1: yes, while voice replies are on for a Telegram conversation, the manager's own follow-ups there also go as voice notes.
- Q2: yes, voice replies switch off by themselves after 6 hours with no owner message in that conversation (chip and Telegram line say so).
