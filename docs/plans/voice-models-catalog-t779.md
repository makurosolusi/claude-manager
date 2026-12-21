# Settings › Voice: providers, models, prices, try it (T-779)

## Goal and constraints
- **Goal:** The owner chooses OpenRouter, Groq or Custom separately for listening (STT) and speaking (TTS). Models come live from the provider with readable prices. Voices belong to each model. He can try any model in place. Automatic fallback stays, and with zero choices made voice still works exactly as it does today.
- **Constraints:** English UI. 44 px tap targets on phones. Files ≤350 lines. Bun and React only, no new dependency. Keys are never echoed. Only the owner, only from this computer (the same guards as `src/server/speech.api.ts:187-207`).
- **Assumptions:**
  1. The provider id `server` stays in code and only its display name becomes "Custom". Its address stays `voice.baseUrl` and its key stays `tts-token`, so no data moves.
  2. Spending on Try it is real money, so it counts in the month's spend. It does not count in health or ranking.
  3. Tests run in each group: `bun test <files> && bunx tsc --noEmit`.

## Facts checked
- **Today**
  - Groq only listens, with a fixed model (`speech.catalog.ts:35-38`).
  - OpenRouter picks its listening model from `/audio/transcriptions/models` (`speech.listen.ts:92-107`) and its voice from `/audio/speech/models` (`speech.speak.ts:87-99`).
  - The Female/Male grid is `FALLBACK_VOICES` (`voice.config.ts:33`), or the server's `/audio/voices`, rendered at `voice.settings.tsx:100-115`.
  - A speech-server speak reads `voice.model`/`voice.voice` (`voice.host.ts:145-147`). Voice replies also write `voice.voice` (`host.voice.ts:120`).
- **Groq** ([Orpheus docs](https://console.groq.com/docs/text-to-speech/orpheus), [STT docs](https://console.groq.com/docs/speech-to-text))
  - Speaking:
    - `canopylabs/orpheus-v1-english` costs $22 per 1M characters. Its voices are autumn, diana, hannah, austin, daniel and troy.
    - `canopylabs/orpheus-arabic-saudi` costs $40 per 1M characters.
    - Both speak through `POST /openai/v1/audio/speech`, return **wav only**, and take **at most 200 characters** per call. **Neither speaks Indonesian.**
  - Listening: `whisper-large-v3-turbo` costs $0.04 per hour and `whisper-large-v3` costs $0.111 per hour. Every call is billed for at least 10 s.
  - `GET /openai/v1/models` returns no prices or modalities ([models docs](https://console.groq.com/docs/models)). So Groq prices come from a built-in table with a date.
- **OpenRouter**
  - `GET /api/v1/models?output_modalities=speech|transcription` returns `architecture.input_modalities`/`output_modalities` and a `pricing` object whose values are strings ([models API](https://openrouter.ai/docs/api/api-reference/models/get-models)).
  - Voices and languages:
    - Voices are in `GET /api/v1/audio/speech/models`, under `output_modalities[].supported_parameters.voice.values`.
    - Languages are a `languages` list of BCP-47 tags ([TTS guide](https://openrouter.ai/docs/guides/overview/multimodal/tts)).
  - Most speaking models are priced per character. A per-second rate is reported in `pricing.completion`.
  - A transcription answer includes `usage.cost` and `usage.seconds` ([STT guide](https://openrouter.ai/docs/guides/overview/multimodal/stt.md)).
  - A speech answer reports no cost, so we compute it from characters × price.
  - Examples: MAI-Voice-2.1-Flash costs $15 per 1M characters ([page](https://openrouter.ai/microsoft/mai-voice-2.1-flash)); Whisper-1 costs $0.0001 per second ([page](https://openrouter.ai/openai/whisper-1)).
- **Not verified:**
  - Which `pricing` key holds the per-character price.
  - Whether OpenRouter's audio model lists answer without a key.
  - **Step A0 checks both** before any parser is written.

## Recommendation
- Keep one data model: every provider offers models per role (`listen` or `speak`). Each model carries languages, voices and a price.
- Each role gets an optional **first choice** (`speech.primary.<role>`) and a model and voice per provider. The rest of the role list falls back as T-770 already does (Automatic or My order). That editor moves into a fold called "Fallback order".
- The Female/Male grid disappears. A voice list shows only under the chosen speaking model.
- One pure `recommend()` drives the "Recommended" badge, the automatic model choice at run time and the "Using" line, so what the screen says and what actually runs never differ.
- No config is rewritten: missing new keys mean "automatic", which is today's behaviour.

## Information architecture (top to bottom)
1. Voice status: the T-770 hero. The "Speaks with" fact gains the model name.
2. What voice can do: unchanged.
3. **Providers** (step 1, connect): cards for OpenRouter, Groq and Custom with key, health and this month's use. The Custom card also has Address and "No key needed". Last comes the fold "Fallback order" (today's OrderMode and OrderEditor).
4. **Listening · speech to text** (step 2): the line saying what is used, the provider choice, the models with prices, and Try it.
5. **Speaking · text to speech** (step 2): the same, plus Voice and Language.
6. Spoken updates: the switch, Where, Away after, and More options. The voice grid and the "Speech server" fold are removed.

### Desktop (1440)
```
Listening · speech to text                                   This month $0.03 · 42 min
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ Using  Groq · Whisper Large v3 Turbo · $0.04 per hour of audio                       │
│        If it fails: OpenRouter.                                                      │
│ Choose with  [ Automatic ][ OpenRouter ][ Groq ][ Custom ]          (radiogroup)      │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ 2 listening models from Groq                         [✓] Only Indonesian   [Refresh] │
│ (◉) Whisper Large v3 Turbo  $0.04 per hour · min 10 s · Many languages  Recommended [Try] │
│ (○) Whisper Large v3        $0.111 per hour · min 10 s · Many languages             [Try] │
│ Prices from Groq's price list (Dec 2026).                                            │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ Try it   [● Record 5 seconds] [Upload a clip]                                         │
│ ┌ “Halo, tolong cek build terakhir.” ─────┐ ┌ “Halo, tolong cek build terakhir.” ──┐ │
│ │ Groq · Whisper Large v3 Turbo · 0.6 s · $0.0001 │ │ OpenRouter · Whisper 1 · 1.4 s · $0.0005 │ │
│ └──────────────────────────────────────────┘ └──────────────────────────────────────┘ │
│ Same clip with [ OpenRouter · Whisper 1 ▾ ] [Run]                                    │
└──────────────────────────────────────────────────────────────────────────────────────┘
Speaking · text to speech                                 This month $0.01 · 3,100 characters
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ Using  OpenRouter · MAI Voice 2.1 Flash · Gadis · $15 per 1M characters              │
│ Choose with  [ Automatic ][ OpenRouter ][ Groq ][ Custom ]                           │
│ (◉) MAI Voice 2.1 Flash  $15 per 1M characters · Speaks Indonesian  Recommended [Try] │
│ (○) Orpheus English      $22 per 1M characters · English only                  [Try] │
│ Voice  6 voices in Indonesian · [Show all 97]   [Find a voice…]                      │
│ (◉) Gadis   Female · Indonesian                                                [▶]   │
│ (○) Ardi    Male · Indonesian                                                  [▶]   │
│ Language [ Same as managers (Indonesian) ]                                           │
│ Try it  [ Halo, ini suara manajermu. Tugasmu sudah selesai dan siap dicek.    ]       │
│         [▶ Speak it]   OpenRouter · MAI Voice 2.1 Flash · Gadis · 1.2 s · ≈ $0.0010  │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

### Phone (390 and 280)
- Choose with becomes a 2×2 grid (`grid-cols-2`, each `min-h-11`); at 280 every label still fits.
- A model row stacks into three lines:
  1. the radio and the name
  2. the price
  3. the tags, with [Try] at full width under them
- Voice rows: the whole row is the label (`min-h-11`), with ▶ as a 44 px square.
- Try it: the buttons sit at full width. The two compare cards stack.
- The "This month" line moves under the section title. Nothing scrolls sideways.

## Components
- **New**
  - `RoleSection` (`speech.role.tsx`): the Using line, `ProviderPick` and `ModelList`.
  - `VoicePicker` (`speech.voices.tsx`).
  - `TryListen` and `TrySpeak`, with up to 2 result cards (`speech.try.tsx`).
- **Reused**
  - `SettingGroup`, `Fold`, `ToneBadge`, `Button`, `Input`, `KeyField`, `TextRow`.
  - Formatting helpers: `fmtMs`, `fmtUsd`, `agoText`.
  - Speech helpers: `useMic`/`sendAudio` (with a new `url` override), `playClipHere` patterns.

## States and exact copy
**Providers**
- Card hints:
  - OpenRouter: "Many listening and speaking models, paid per use."
  - Groq: "Fast voice to text with a free tier. Its speaking models are English and Arabic only."
  - Custom: "Any OpenAI-compatible server: your own, or a service you pay for."
- Custom fields: label "Address" (placeholder "https://your-server/v1"), key field "Paste the key (optional)", switch "No key needed".

**Role section**
- Using line:
  - "Using {Provider} · {Model}[ · {Voice}] · {price}". When no provider has a key: "Nothing can listen yet. Add a key in Providers." (for speaking, "Nothing can speak yet. Add a key in Providers.").
  - Fallback line: "If it fails: {A} → {B}." When there is none: "Nothing takes over if it fails. Add another provider's key."
- Automatic help: "Automatic picks the cheapest model that {understands|speaks} {Language} from the providers you connected, and switches when one fails."
- No key: "Add a {Name} key in Providers to use these models." with [Add key], which runs `focusSpot("speech-{id}")`. OpenRouter's list still shows without a key, but Use stays off.
- List states:
  - Loading: "Getting {Name}'s models…"
  - Failed: "Couldn't get {Name}'s models: {why}." with [Try again]
  - Stale: "Showing the list from {ago}; {Name} isn't answering."
  - Empty: "{Name} offers no {listening|speaking} models right now."
  - Custom with nothing listed: "This server lists no {listening|speaking} models. Type the model name:" with an input and [Use]
- Price source line: "Prices from {Name}, updated {ago}." Groq: "Prices from Groq's price list (Dec 2026)." Custom: "Your own server: no price."
- Price words:
  - "$0.04 per hour of audio" (with " · min 10 s" when billed at least that long)
  - "$15 per 1M characters"
  - "$10 per 1M audio tokens"
  - "Free"
  - "Price not listed"
- Language words:
  - "Many languages"
  - "English only"
  - "Speaks Indonesian" or "Understands Indonesian"
  - "{n} languages, not Indonesian"
- Tags: "Recommended", "In use", "Free variant, limited". Ids ending `:free` are listed but never recommended.
- Filter: "Only {Language}" is on by default; the other choice is "Show models for all languages ({n})".

**Voice**
- Header: "{n} voices in {Language}" with "Show all {m} voices". "Find a voice" appears when there are more than 12 voices.
- Row: "{Label}" with "Female · English (US)". The ▶ button's aria-label is "Play a sample of {Label}".
- No voice in the language: "This model has no {Language} voice. Pick another model, or show all voices."
- Not listed: "This server doesn't list its voices. Type one:"

**Try listening**
- Buttons: "Record 5 seconds" → "Listening… 3" → "Writing it down…"; and "Upload a clip" (audio/*).
- Result: "“{text}”", then "{Name} · {Model} · {1.2 s} · {$0.0001|free tier|cost not reported}".
- Errors:
  - "That clip is over 2 MB; try a shorter one."
  - "Didn't catch any words. Try again a bit closer."
  - "{Name} refused the key. Replace it in Providers."
  - "One try at a time."
- Compare: "Same clip with [model ▾] [Run]". The last recording is kept in memory only.

**Try speaking**
- The sentence field defaults to:
  - id: "Halo, ini suara manajermu. Tugasmu sudah selesai dan siap dicek."
  - en: "Hi, this is your manager. Your task is done and ready to check."
- Buttons: "Speak it" → "Speaking…".
- Result: "{Name} · {Model} · {Voice} · 1.2 s · ≈ $0.0010". [Play again] does not call the provider again.
- Too long: "{Model} speaks at most {n} characters at a time."

**Read-only:** the existing `READ_ONLY_NOTE`. Use and the radios are disabled; Try stays allowed only when `write` is true.

## Data shapes (`src/speech/speech.types.ts`, step A1)
```ts
export type PriceUnit = "audio-hour" | "mchar" | "mtoken-audio";
export interface ModelPrice { usd: number; unit: PriceUnit; minSeconds?: number; freeTier?: true }
export interface SpeechVoice { id: string; label: string; gender: "female" | "male" | null; lang: string | null }
export interface SpeechModel { id: string; provider: SpeechProviderId; role: SpeechRole; name: string;
  languages: string[] | null /* lower-case primary tags; null = many/unknown */; voices: SpeechVoice[];
  price: ModelPrice | null; source: "live" | "builtin"; format?: "mp3" | "wav"; maxChars?: number }
export interface ProviderList { id: SpeechProviderId; state: "ok" | "stale" | "needs-key" | "failed" | "no-address"; fetchedAt: string | null; why?: string }
export interface ModelsAnswer { role: SpeechRole; lang: string; models: SpeechModel[]; providers: ProviderList[];
  recommended: { id: SpeechProviderId; model: string; voice?: string } | null;
  using: { id: SpeechProviderId; model: string; voice?: string } | null; then: SpeechProviderId[] }
export interface SpeechChoice { primary: SpeechProviderId | null; models: Partial<Record<SpeechProviderId, string>>; voices: Partial<Record<SpeechProviderId, string>> }
export interface TryHeard { text: string; id: SpeechProviderId; model: string; ms: number; seconds: number | null; usd: number | null }
// UsageRow += { model?: string; try?: true }   LastUse += { model: string | null }
// SpeechView += { choice: Record<SpeechRole, SpeechChoice>; custom: { baseUrl: string; addressProblem: string | null; open: boolean };
//                 monthByRole: { listen: { usd: number; seconds: number }; speak: { usd: number; chars: number } } }
```

## Config (all optional; absent = today)
- **New keys** in `speech.config.ts` `SPEECH_SETTINGS`. Each is owner-only and applies now. A dotted path writes nested values through `config.change.ts:78-83`.
  - `speech.primary.listen` and `speech.primary.speak`: text, values are the provider ids, nullable, default null (Automatic).
  - `speech.models.listen.{groq,openrouter,server}` and `speech.models.speak.{groq,openrouter}`: text, default `"auto"`.
  - `speech.voices.{groq,openrouter}`: text, default `"auto"`.
  - `speech.customOpen`: bool, default false (Custom sends no Authorization header).
- **Custom speaking** keeps `voice.model` and `voice.voice` as its model and voice. That stays a single source with voice replies.
- **Effective list:**
  1. `primary` goes first, then the T-770 list.
  2. `server` is dropped from `listen` unless `speech.models.listen.server` is set and is not "auto".
  3. `groq` is dropped from `speak` unless the speaking language is en or ar (catalog `speakLangs`).
- **Migration:** none written. Reads are idempotent: `voice.baseUrl`, `voice.model`, `voice.voice` and `tts-token` become Custom as they are, and the saved `speech.listen`/`speech.speak`/`speech.auto` keep working. `config.store.ts:92` widens its type with `primary`, `models`, `voices` and `customOpen`.

## Runtime picks (`speech.pick.ts`)
- **`recommend(models, role, lang, ready)`:**
  1. Candidates: ready providers whose model fits `lang`. A listening model fits when `languages` is null or contains `lang`. A speaking model needs `voiceFor(m, lang)`.
  2. Sort ascending by:
     1. Custom first (own server)
     2. normalised price: per hour or per 1M characters (a token price or no price sorts last)
     3. the preferred id (`whisper-large-v3-turbo`, `mai-voice-2.1-flash`)
     4. `SPEECH_DEFAULTS` order
  3. `:free` ids are excluded.
- **`pickFor(c, id, role, lang, list)`:**
  1. An explicit model or voice wins; when the list is down, it is trusted as is.
  2. Otherwise `recommend` within this provider.
  3. When the list fails, the catalog's `listenModel`/`speakModel` are used, as today.
  4. Custom speaking stays on the `voice.host` path, unchanged.
- **`priceUsd(price, {seconds, chars})`:** per hour uses max(seconds, minSeconds); per 1M characters uses chars; a token price gives null.

## Server routes (new `src/server/speech.models.api.ts`, registered in `api.routes.ts:164`)
- `GET /api/speech/models?role=listen|speak[&refresh=1]` → `ModelsAnswer`
- `PUT /api/speech/choice { role, primary: id|null, model?, voice? }` → `SpeechView`
  - The model must be in the list when its state is ok.
  - A Custom model must match `^[\w.:/-]{1,128}$`.
  - A Custom speaking choice writes `voice.model`/`voice.voice`.
- `PUT /api/speech/custom { open }` → `SpeechView`. The address keeps using `PUT /api/voice/settings` with `baseUrl`.
- `POST /api/speech/try/listen?id=&model=`
  - Body: raw `audio/*`, at most 2 MB and 60 s.
  - Answers `TryHeard`, or 422 `{error, code}`; an unreadable type gets 415 before the body is read.
- `POST /api/speech/try/speak { id, model, voice, text }`
  - `text` is at most 300 characters and at most the model's `maxChars`.
  - Answers the audio with `content-type` from `audioType()`, plus `x-speech-ms` and `x-speech-usd` headers.
- **All routes:** an agent gets 409 before the body is read; another machine gets 403. One try runs per role at a time, with at least 1 s between tries; otherwise 429 "One try at a time." Tries write usage rows with `try: true` and `model`, and never touch health.

## Caching and safety (`speech.models.fetch.ts`)
- **Cache:** kept in memory per process for 24 h, keyed by `id|role|base|keyPrint|anon`, at most 12 entries (the oldest is dropped).
- **When a provider fails:** the last good list is served as `stale` for up to 7 days. `refresh=1` refetches at most once a minute per key.
- **Request rules:** `speechCall` with `redirect:"manual"` (a redirect is refused and reads `failed`) and an 8 s timeout. `readJsonCapped(res, 4_000_000)`.
- **Size caps after reading:** 300 models per provider and role, 400 voices per model, strings ≤128, ≤100 languages.
- **OpenRouter:** two lists fetched in parallel (the audio catalog and the priced `/models?output_modalities=`), joined on `id`.
- **Groq:** `/models` is filtered by id (`/whisper/` listens, `/orpheus|tts/` speaks) and joined with `GROQ_KNOWN`.
- **Custom:**
  - Lists: `{base}/models`, then `{base}/audio/speech/models` when it exists, then `listVoiceInfo`.
  - A model id matching `whisper|transcri|stt|asr` listens; one matching `tts|speech|voice|supertonic` speaks.
  - A voice that is only `FALLBACK_VOICES` gets source `builtin`.
- **Keys** are never in a body or a log (`speechCall` scrubs them). An empty key, or `NO_KEY`, means no Authorization header.

## Steps

**Group A: core** (A1 lands first)
1. **A0:** fixtures.
   - Fetch the four OpenRouter lists without a key and Groq `/models` with a test key, all by hand.
   - Trim them to ≤20 models and save as `test/fixtures/speech/{or.speech,or.stt,or.priced.speech,or.priced.stt,groq.models,custom.models}.json` (new).
   - Write down which `pricing` key gives MAI Flash = $15 per 1M characters and Whisper-1 = $0.0001 per second.
2. **A1:** the types above go into `src/speech/speech.types.ts`.
3. **A2:** `src/speech/speech.models.ts` (new, ~230 lines).
   - Parsers: `fromOpenRouter`, `fromGroq`, `fromCustom`.
   - The `GROQ_KNOWN` table, with its source URLs in a comment.
   - `voiceOf(id, lang, gender)`, which makes labels: "en-US-Harper:…" becomes "Harper · English (US)", and "F1" becomes "Female 1" through `genderFromName`.
   - `LIST_CAPS`.
4. **A3:** `src/speech/speech.pick.ts` (new, ~170 lines): `choiceOf`, `recommend`, `voiceFor`, `pickFor`, `priceUsd`.
5. **A4:** `src/speech/speech.models.fetch.ts` (new, ~170 lines): `providerModels(id, role, d, {refresh})` and `resetModelCache`.
6. **A5:** catalog and config.
   - `src/speech/speech.catalog.ts`: `server.name` becomes "Custom" and `can` becomes `["listen","speak"]`. Groq `can` becomes `["listen","speak"]` with `speakLangs: ["en","ar"]`. Add `NO_KEY`.
   - `src/speech/speech.config.ts`: the effective-list rules and the new setting rows.
   - `src/config/config.store.ts:92`: widen the type.
7. **A6:** `src/speech/speech.http.ts:84` and `src/voice/voice.tts.ts`.
   - In both `speechCall` (`speech.http.ts:84`) and `call` (`voice.tts.ts:47`), omit the auth header when the key is `""` or `NO_KEY`.
   - `TtsConfig.format?`, sent as `response_format`.
   - `audioType(bytes)` (RIFF → audio/wav, else audio/mpeg).
8. **A7:** listen and speak.
   - `src/speech/speech.listen.ts`:
     - `ListenDeps.model?: (id, key) => Promise<{model, price} | null>`; null skips that provider.
     - `usd = a.cost ?? priceUsd`.
     - Rows carry `model`.
     - The default keeps `openrouterModel` and `listenModel`.
   - `src/speech/speech.speak.ts`:
     - `SpeakDeps.pick?: (id, lang, key) => Promise<SpeakPick | null>`, defaulting to today's `voiceFor`.
     - `maxChars` skips the provider with a log line.
     - `format` is passed on; `usd = chars × price`; rows carry `model`.
9. **A8:** `src/speech/speech.rank.ts` and `src/speech/speech.view.ts`.
   - Rows with `try` are ignored by `statsOf` and `statusOf`.
   - The view adds `choice`, `custom` and `monthByRole`; `last` gains `model`.
10. **A9:** `docs/configuration.md` §Speech providers: the new keys, Custom, the first choice and Try it.

**Group B: server, wiring, client lib** (after A1; uses the A signatures above)
1. **B1:** `src/server/speech.models.api.ts` (new, ~300 lines) with the routes above, registered in `src/server/api.routes.ts`. It reuses `SpeechVault`, `KEY_CHECK_MS` and the guard pattern from `speech.api.ts`.
2. **B2:** pass the model choice into every listener and speaker.
   - `src/server/speech.api.ts:173` (`heard`) passes `model`. The Custom check honours `customOpen`.
   - `src/telegram/telegram.listen.ts:72` passes `model`.
   - `src/host/host.voice.ts:85` passes `pick` (with `loadConfigSync`, `providerModels` and `pickFor`).
3. **B3:** in-place edits, with no net change in line count.
   - `src/voice/voice.host.ts:177`: the file extension comes from `audioType`.
   - `src/server/voice.api.ts:164`: the clip's content type comes from `audioType`.
4. **B4:** `src/web/lib/speech.models.client.ts` (new, ~200 lines).
   - Calls: `getModels`, `useModels(role, tick)`, `putChoice`, `putCustomOpen`.
   - Tries: `tryListen(blob, mime, id, model)` and `trySpeak(body)`, which returns `{url, ms, usd}`.
   - Words: `priceWords`, `costWords`, `langWords`, and the `SAMPLE_TEXT` sentences.
   - `src/web/lib/mic.record.ts`: `sendAudio`/`useMic` gain an optional `url`.

**Group C: UI** (after A1 and the B4 signatures; stub B4 until it is merged)
1. **C1:** `src/web/components/speech.role.tsx` (new, ~250 lines): `RoleSection`, `ProviderPick` and `ModelList`, with spots `speech-listen`, `speech-speak` and `speech-model-{role}`.
2. **C2:** `src/web/components/speech.voices.tsx` (new, ~150 lines): `VoicePicker` with the language filter, search and ▶ (through `trySpeak` with the sample sentence). Spot `speech-voice`.
3. **C3:** `src/web/components/speech.try.tsx` (new, ~230 lines): `TryListen` (record 5 s with `maxMs`, upload, compare) and `TrySpeak`. Spots `speech-try-listen` and `speech-try-speak`.
4. **C4:** providers and order.
   - `src/web/components/speech.providers.tsx`: the Custom card gets Address and "No key needed". Spot `voice-server` moves here; `voice-key` stays. The new hints go in.
   - `src/web/components/speech.order.tsx`: copy only, under the fold title "Fallback order".
5. **C5:** `src/web/components/voice.settings.tsx`: remove the Voice grid and the "Speech server" fold (Language moves to Speaking). Keep `voice-enabled`, `voice-browser` and `voice-present`.
6. **C6:** `src/web/components/voice.page.tsx`: the section order from the IA, the two `RoleSection`s, and the voice/language writes through `putChoice`/`putVoiceSetting`. `src/web/components/voice.status.tsx`: the model goes into "Speaks with" and "Hears with".
7. **C7:** `src/web/lib/settings.registry.ts`.
   - New entries `speech-listen` and `speech-speak`, covering the new keys plus `voice.model`, `voice.voice` and `voice.lang`.
   - New spots for Try and Voice.
   - Keywords: stt, tts, whisper, model, price, voice, female, male.
   - Old ids are kept. "Speech server key" becomes "Custom server key".

## Parallel split and merge order
- **A:** `src/speech/*`, `src/voice/voice.tts.ts`, `src/config/config.store.ts`, `docs/configuration.md`, `test/fixtures/speech/*`, `test/speech.{models,pick,models.fetch,config,listen,speak,view,rank}.test.ts`, `test/voice.tts.test.ts`
- **B:** `src/server/{speech.models.api,speech.api,voice.api,api.routes}.ts`, `src/host/host.voice.ts`, `src/telegram/telegram.listen.ts`, `src/voice/voice.host.ts`, `src/web/lib/{speech.models.client,mic.record}.ts`, `test/{speech.models.api,speech.api,voice.api,voice.wiring,mic.record,speech.models.client}.test.ts`
- **C:** `src/web/components/{speech.role,speech.voices,speech.try,speech.providers,speech.order,voice.settings,voice.page,voice.status}.tsx`, `src/web/lib/settings.registry.ts`, `test/web.{speech.role,speech.try,voice.page,voice,speech.providers}.test.tsx`, `test/qc23.voice.page.test.tsx`, `test/settings.registry.test.ts`, `test/web.palette.settings.test.ts`
- **Merge order:** A1 → A → B → C.

## Tests (targeted)
- **A:** `bun test test/speech.models.test.ts test/speech.pick.test.ts test/speech.models.fetch.test.ts test/speech.config.test.ts test/speech.listen.test.ts test/speech.speak.test.ts test/speech.view.test.ts test/speech.rank.test.ts test/voice.tts.test.ts && bunx tsc --noEmit`
  - Fixture parse:
    - MAI Flash reads as $15 per 1M characters; Groq turbo as $0.04 per hour, min 10 s; Orpheus as wav with 200 characters.
    - The caps hold.
  - Recommend:
    - With id, Groq Orpheus is never picked; `:free` is never picked; Custom comes first; the cheapest wins.
    - An explicit pick wins.
  - Config: with no new keys, the lists equal T-770's. Primary goes first. Custom listening needs a model. Groq speaking needs en.
  - Listen and speak: `model()` null skips; usd is computed; wav is passed on; the 200-character limit skips; NO_KEY sends no auth header.
  - Try rows are excluded from stats and counted in `monthByRole`.
  - Fetch cache: 24 h; at most 12 entries; stale on failure; a redirect fails; a 4 MB+ list fails.
- **B:** `bun test test/speech.models.api.test.ts test/speech.api.test.ts test/voice.api.test.ts test/voice.wiring.test.ts test/mic.record.test.ts test/speech.models.client.test.ts`
  - Route guards: 409 for an agent, 403 for a remote caller, 415 before the body is read.
  - Bodies: a key is never in a body (assert the key string is absent).
  - Tries:
    - try/speak returns the audio, its content type and the cost headers.
    - try/listen caps at 2 MB; tries write rows with `try: true`.
  - Choice: an unknown model gives 400; a Custom choice writes `voice.model`/`voice.voice`.
  - Wiring: the host passes `pick`.
  - Words: the `priceWords` and `langWords` tables.
- **C:** `bun test test/web.speech.role.test.tsx test/web.speech.try.test.tsx test/web.voice.page.test.tsx test/qc23.voice.page.test.tsx test/web.voice.test.tsx test/web.speech.providers.test.tsx test/settings.registry.test.ts test/web.palette.settings.test.ts`
  - Render:
    - Four provider choices; no "Female 1" unless the Custom list gives it.
    - The price and language words, the Recommended badge, and 44 px classes.
  - Behaviour:
    - The voice filter and Show all.
    - Try: Speaking… then the result line; compare keeps 2 cards.
  - Registry: the new spots are searchable and the old ones resolve.

## Risks and rollback
- **Automatic may now pick a different OpenRouter model than today** (the cheapest one with the language). Mitigation: Custom stays first and Groq turbo stays the listening default; "Using" shows the truth and the cost. Rollback: pick the model by hand.
- **The OpenRouter price key is not verified.** A0 pins it. Anything unknown reads "Price not listed", never a guess.
- **Groq wav and 200 characters** in the host path. The audio type is sniffed, and the provider is skipped when the text is longer than its limit. Groq speaks English only, so it is never automatic for id.
- **Big voice lists** (MAI has 97). Mitigation: the language filter, search, and the caps.
- **Try costs money.** Mitigation: the cost is shown before and after, one try at a time, at most 300 characters.
- **Rollback:**
  - Revert by group (C, then B, then A). The new config keys are then just ignored.
  - Nothing to undo in the data: no rewrite and no vault change.

## QC checklist (1440, 390, 280; light and dark)
1. No sideways scroll. Every radio, segment, Try, ▶, Record and Upload is ≥44 px at 390 and 280. Choose with is 2×2 at 390 and below.
2. **No keys:**
   - Listening says "Nothing can listen yet…".
   - OpenRouter's models and prices still show, with Use disabled and [Add key] landing on the card.
3. **Groq key only:** the Using line shows Groq turbo at $0.04 per hour; Speaking shows Orpheus as "English only" and not recommended.
4. **OpenRouter key:** Speaking recommends a model with Indonesian voices; the Voice list shows 6 Indonesian voices, Show all and Find; ▶ plays.
5. **Custom:**
   - Address plus "No key needed" lists the server's models.
   - nguomong shows its voices (or "Female 1…" marked as not listed).
   - A Custom listening model can be typed in.
6. **Try listening:**
   - Record 5 s gives the transcript, the latency and the cost.
   - Upload a 3 MB file gives the 2 MB message.
   - Compare shows two cards.
7. **Try speaking:** the default sentence is in Indonesian; the result line shows the cost; 201+ characters on Orpheus gives the limit message.
8. Picking a model sets "In use" and the Using line, and survives a reload. Automatic brings back the recommended model.
9. The month's spend per role matches the ledger, tries included.
10. The fallback order fold still works, and the hero says "Speaks with … · {model}".
11. ⌘K finds "whisper", "tts price", "voice female" and "custom server" and lands on the right spot with a flash.
12. A read-only dashboard disables every write and Try. Keyboard order goes top to bottom and the radios work with the arrow keys.

## Questions for the owner
None block the plan. Defaults chosen:
- Custom keeps the nguomong address.
- Try spending counts in the month's spend.
- The fallback editor is folded, not removed.

