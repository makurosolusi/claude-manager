# Settings › Voice › Speaking redesign (T-915)

## Goal, constraints, assumptions
- **Goal:** the owner picks a *voice*, not a model.
  - He sees and hears the current voice at the top.
  - He browses every voice by gender, language, price, provider and search, and hears each one in place.
  - One click picks a voice; models become groups.
- **Constraints:**
  - Zero setup: the default stays today's Automatic pick.
  - Plain English, no new dependency, every file under 500 lines (aim for 300).
  - No real paid TTS calls in tests; owner-only guards stay as they are.
- **Assumptions:**
  - The Listening section does not change.
  - The preview sentence is fixed by the server.
  - Picking a voice from a provider that isn't speaking first makes that provider first; the fallback order stays.

## Findings
1. Voices are hidden. `VoicePicker` shows only for the focused model, below the whole model list (`speech.role.tsx:265-268`), and Try sits below that.
2. In Indonesian the picker shows only voices tagged `id`. Gemini (30 voices) and ElevenLabs (21) come untagged, so they show 0; MAI shows only Grant and Harper.
3. OpenRouter publishes voice ids only, with no gender or style. It documents a per-model `languages` list (BCP-47), which we don't parse yet (`speech.models.ts:15`) ([OpenRouter TTS](https://openrouter.ai/docs/guides/overview/multimodal/tts)).
4. The client counts `languages: null` as a language fit; the server's `fits` does not.
5. Every ▶ is a new paid call; nothing is cached.

## Recommendation
- A voice-first section: Current voice → Voice gallery → sticky mini player → folds.
- Curated metadata fills in gender, style and languages on the server, so the server's pick and the screen agree.
- A preview route with a disk cache means each sample is paid for once.
- Patterns:
  - ElevenLabs Voice Library filters: language, gender, age, category ([docs](https://elevenlabs.io/docs/eleven-creative/voices/voice-library)).
  - Google AI Studio's one-word voice styles: Kore "Firm", Zephyr "Bright" ([docs](https://aistudio.google.com/docs/speech-generation)).
  - OpenAI.fm's voice grid with play ([review](https://simonwillison.net/2025/Mar/20/new-openai-audio-models/)).

## Information architecture
1. **Header:** title plus this month's spend (`monthLine`, unchanged).
2. **Current voice hero:**
   - Avatar initial, "Harper", and "Female · Indonesian · Bright".
   - "MAI-Voice-2.1-Flash via OpenRouter · ≈ $0.81 per hour of speech".
   - [▶ Play sample].
   - A why line: "Picked for you: speaks Indonesian · cheapest with your keys · same voice in 22 languages". If the owner chose, it reads "Your choice" with [Let it pick for me].
   - Fallback line: "If it fails: Groq", or "Nothing takes over if it fails" with [Add a Groq key].
3. **Voice gallery:**
   - Toolbar:
     - search;
     - Gender chips: Any, Female, Male;
     - Language: defaults to the spoken language, or "Any language";
     - Provider chips: All, plus one per provider, locked when there is no key;
     - Price: Any, "Up to $1 per hour of speech", "Free tier".
   - A count line: "32 voices in 4 models".
   - Groups by model, best first (`rankModels`):
     - Header: "MAI-Voice-2.1-Flash · OpenRouter · $15 per 1M characters · 2 voices".
     - The in-use and recommended groups start open. The others start closed with "Kore, Puck +28".
     - Show 6 groups, then "Show 41 more models".
     - An active search or gender filter opens every group with a match.
   - Card: name; tags (gender, language or "Many languages", style); In use or Recommended; inline ▶; [Use]; [+ Compare].
   - Locked provider: the card is dimmed with "Add an OpenRouter key to hear it" (`focusSpot`).
4. **Sticky mini player** (appears after the first play):
   - "■ Harper · MAI-Voice-2.1-Flash · replays free" or "≈ $0.001", with [Use this voice] and [Next ▸].
   - A compare tray holds up to 3 voices, with "Play in turn (≈ $0.003)".
   - Nothing ever auto-plays or auto-advances.
5. **Folds:**
   - "Try your own sentence": the existing `TrySpeak`.
   - "Advanced": "Speak first with" (the existing `ProviderPick`) and the Language row.
6. **Phone:** the chips scroll sideways, cards are one column, the player is `sticky bottom-0` with the safe area, and tap targets are 44 px.

## Data
`SpeechVoice` (`src/speech/speech.types.ts:56`) gains optional fields:
```ts
name?: string;                    // "Harper": no language/model parts
style?: string;                   // curated: "Bright", "Warm"
from?: "provider" | "curated";    // source of gender/style; absent = unknown
```
- **Languages of a voice:** `lang ? [lang] : model.languages`. This is computed, not stored.
- **`SpeechModel.languages`:** OpenRouter's `languages`, else the curated family list, else null.
- **`ModelsAnswer.why?: string[]`:** up to 3 plain reasons for the hero pick.
- **New `src/speech/speech.voices.known.ts`** (pure, used by both server and web):
  - per model family (id regex): `{ languages?, voices: Record<name, [gender, style?]> }`;
  - families: Gemini TTS (30 voices, styles from Google), ElevenLabs defaults (21) and MAI names;
  - Kokoro rule: `af_heart` means English, female;
  - `SAMPLE_TEXT` and `sampleText`, moved from `speech.models.client.ts:29-33`;
  - unknown stays null; nothing outside the table is guessed.
- **Preview cache:** `<appDir>/speech/previews/<sha256(id|model|voice|text)>.<mp3|wav>`.
  - Capped at 300 files or 40 MB; the oldest go first.
  - Written to a temp file, then renamed.
  - No keys in file names. No config keys, no migration.

## API
- **New `POST /api/speech/preview { id, model, voice }`** returns audio.
  - Sentence: `sampleText(voice.lang ?? spoken language)`, picked by the server.
  - Headers: `x-speech-cached: 1|0`, `x-speech-ms`, and `x-speech-usd` (0 on a cache hit).
  - Cache hit: no provider call, no usage row, no lock.
  - Cache miss: the same `take("speak")` lock and gap as `try/speak`, a usage row marked `try: true`, then the audio is stored.
  - Errors use the same 422 codes as try.
  - Owner-only guards as for `try/speak`.
- **`GET /api/speech/models?role=speak`** adds `why`.
- **`PUT /api/speech/choice`** is unchanged. Use sends `{role, primary?, id, model, voice}`.

## Steps
**Step 0 (first, on its own, about 10 minutes):**
- Add the type fields above in `src/speech/speech.types.ts`.
- Create `speech.voices.known.ts` with `sampleText` and `SAMPLE_TEXT`, plus empty tables and these signatures:
  - `knownVoice(modelId, voiceId): Partial<SpeechVoice>`
  - `knownLanguages(modelId): string[] | null`
- Make `src/web/lib/speech.models.client.ts` re-export `sampleText`.
- Check that live OpenRouter `/audio/speech/models` responses include `languages`.
- `bunx tsc --noEmit` passes.

**G1 Server metadata:**
- `src/speech/speech.voices.known.ts`: fill the tables. Check Gemini genders against Google's Chirp 3 HD voice list.
- `src/speech/speech.models.ts`:
  - parse model and endpoint `languages`;
  - apply `knownVoice` and `knownLanguages` in `voiceOf` for OpenRouter, Groq and Custom;
  - set `name` (the BCP-47 person, e.g. "Harper").
- Tests:
  - new `test/speech.voices.known.test.ts`: Kore is female and "Firm"; sarah is female; id-ID-Harper is named "Harper"; af_heart is English and female; an unknown voice stays null;
  - `test/speech.models.test.ts`: Gemini has 30 voices that fit Indonesian;
  - `test/speech.pick.test.ts`: lock in today's MAI-2.1-Flash pick for `id`, and record the English pick.

**G2 Preview and why:**
- New `src/speech/speech.preview.ts`: `previewGet(key)` and `previewPut(key, bytes, ext)` with eviction.
- New `src/speech/speech.why.ts`: `pickWhy(models, pick, lang, ready): string[]`.
- `src/server/speech.models.api.ts`: the preview route and `why` in `models()`. A cache hit skips `take`; a miss uses it.
- `src/control/ops.catalog.ts`: add the preview route to the owner-only list.
- Tests:
  - new `test/speech.preview.test.ts`: temp appDir, hit and miss, eviction;
  - new `test/speech.why.test.ts`;
  - `test/speech.models.api.test.ts`: injected `fetch`; a second preview makes 0 provider calls and writes 0 usage rows; agents get 409.

**G3 Client gallery:**
- New `src/web/lib/speech.gallery.ts` (pure):
  - `galleryOf(answer, filters, usable): { groups: VoiceGroup[]; count }`;
  - group by person across languages; filter; rank.
- New `src/web/lib/speech.preview.play.ts`: `usePreview()` returns `{ play(card), stop, playingKey, loadingKey, last, error }`.
  - It uses one Audio element and keeps object URLs per key in memory.
  - It plays only from a click.
- `src/web/lib/speech.models.client.ts`: `previewVoice({id, model, voice})` returns `{url, cached, usd, ms} | {error, code}`.
- New `src/web/components/speech.gallery.tsx`: toolbar and groups.
- New `src/web/components/speech.voice.card.tsx`.
- Tests:
  - new `test/web.speech.gallery.test.ts` (filters, Indonesian count, person grouping);
  - new `test/web.speech.gallery.test.tsx` (static markup, locked cards).

**G4 Section shell:**
- New `src/web/components/speech.speak.tsx`, `SpeakSection`: hero, gallery, player, folds; handles Use and "Let it pick".
- New `src/web/components/speech.voice.hero.tsx`.
- New `src/web/components/speech.player.tsx`: mini player and compare tray.
- `src/web/components/speech.role.tsx`: speak goes to `SpeakSection`; remove the speak branches.
- Delete `src/web/components/speech.voices.tsx`.
- Tests:
  - new `test/web.speech.speak.test.tsx`;
  - update `test/web.speech.role.test.tsx` and `test/qc25.voice.models.test.tsx` (drop the `VoicePicker` cases).
- Merge after G3 using these contracts:
  - `VoiceGallery({ answer, view, write, preview, compare, onUse, onCompare })`
  - `MiniPlayer({ preview, compare, onUse })`

## Parallel split (no file in two groups)
- **G1:** `speech.voices.known.ts`, `speech.models.ts`, and the G1 tests.
- **G2:** `speech.preview.ts`, `speech.why.ts`, `speech.models.api.ts`, `ops.catalog.ts`, and the G2 tests.
- **G3:** `speech.gallery.ts`, `speech.preview.play.ts`, `speech.models.client.ts`, `speech.gallery.tsx`, `speech.voice.card.tsx`, and the G3 tests.
- **G4:** `speech.speak.tsx`, `speech.voice.hero.tsx`, `speech.player.tsx`, `speech.role.tsx`, `speech.voices.tsx` (deleted), and the G4 tests.
- **Order:** Step 0, then G1, G2 and G3 in parallel, then G4 last.
- **Check each group:** `bun test <its files> && bunx tsc --noEmit`.

## Tests and cost
- **Unit tests:** inject `fetch` and `Audio`. No test calls a provider, and nothing auto-plays.
- **Cost:** a first preview is about $0.001 (65 characters × $15 per 1M); a replay is free.

## Risks and rollback
- **Automatic pick could change:**
  - Curated languages make more voices fit.
  - Kokoro ($0.99 per 1M) could become the Automatic pick for English.
  - The G1 pick tests lock the pick in and make any change visible.
- **The curated table can go stale:** voices not in the table show no gender; they are never guessed.
- **Disk:** the cache is capped at 300 files or 40 MB.
- **Rollback:** revert G4 to restore the old picker. G1–G3 add fields and routes only.

## Questions for the owner
1. Picking a voice from another provider moves that provider to first place. The plan assumes yes.
2. If Kokoro wins the English pick, should it be allowed?

Sources:
- [OpenRouter TTS guide](https://openrouter.ai/docs/guides/overview/multimodal/tts)
- [Gemini speech generation](https://aistudio.google.com/docs/speech-generation)
- [ElevenLabs Voice Library](https://elevenlabs.io/docs/eleven-creative/voices/voice-library)
- [ElevenLabs shared voices API](https://elevenlabs.io/docs/api-reference/voices/voice-library/get-shared)
- [OpenAI.fm review](https://simonwillison.net/2025/Mar/20/new-openai-audio-models/)