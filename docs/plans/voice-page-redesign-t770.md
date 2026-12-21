# Settings › Voice redesign (T-770)

## Goal and constraints
- **Goal:** Settings › Voice becomes a smart, live page. It shows what voice can do and whether each part works. It tests in place. It picks the provider order by itself. Owner keys are pasted on the page.
- **Constraints:** UI in English, plain words. Zero setup: defaults must work. 44 px taps on phones. Files ≤350 lines. Bun and React only, no new dependency.
- **Assumptions:**
  1. Auto order is on for existing installs too. The owner's saved `speech.speak=["server"]` is kept as "My order" and not used while Automatic is on.
  2. A key check uses `GET /models`, which costs nothing (Groq and OpenRouter already do this, `src/server/speech.api.ts:100-111`).
  3. Whether nguomong `/models` enforces the key is not verified. For the speech server the check proves "reachable"; the key is proven by the spoken test.

## Benchmark (why this shape)
- **OpenRouter:** fallback is on by default, and order can be sorted automatically by price, latency or throughput. Providers with recent outages are pushed back ([provider routing docs](https://openrouter.ai/docs/guides/routing/provider-selection)). We copy that: Automatic by default, manual order as an override.
- **Wispr Flow:** the mic is tested on the settings page itself, with feedback right away ([mic guide](https://docs.wisprflow.ai/articles/8884408990-connect-and-set-up-external-audio-devices)). We copy that with "Try the mic", which shows the transcript and which provider heard it.
- **Vercel and Stripe integrations:** each integration is a card with a status badge, the last event, usage, and an inline fix. One primary action per card (`docs/ux.md` §1.2).

## Today (checked)
- Page composition: `src/web/components/settings.sections.tsx:223` renders `SpeechProviders` and then `VoiceSettings`.
- Provider rows use pill toggles for order (`src/web/components/speech.providers.tsx:58-88`). Each row has its own key field (`:26-56`).
- The Manager voice card is 12 rows long (`src/web/components/voice.settings.tsx:93-157`).
- Speaking order comes from config only (`src/speech/speech.config.ts:14-22`). The host reads it on every speak (`src/host/host.voice.ts:85`).
- Runtime health already skips providers that have no key, are cooling down, or had their key refused (`src/speech/speech.health.ts:86-92`). So putting every provider in the list is safe.
- The usage ledger has provider, role, ok, cls and usd, but no latency (`src/speech/speech.types.ts:23-39`).
- The transcribe answer already returns `via` and `ms` (`src/speech/speech.types.ts:9-15`), but `sendAudio` drops them (`src/web/lib/mic.record.ts:71`).

## Information architecture (top to bottom)
1. **Page header** (existing).
2. **Voice status** (new hero card): one sentence, three live facts, "Test everything" (primary), "Try the mic" (outline), and an inline results checklist.
3. **What voice can do** (new): five capability rows, each with a state badge and an inline fix.
4. **Speech providers** (rebuilt): an Automatic | My order control, the live order line, and one card per provider with health, usage and key.
5. **Spoken updates** (the old Manager voice, shortened): switch, current route, voice picker, Where, Away after. Then a Fold "More options" and a Fold "Speech server".

### Desktop (1440)
```
Voice
Talk to your managers: the mic, conversation mode, spoken replies and the services behind them.

┌─────────────────────────────────────────────────────────────────────────────────────┐
│ ● Voice is ready. You can talk and your managers can talk back.                      │
│                                                   [Test everything] [Try the mic]    │
│ Hears with    Groq · 0.4 s · 2 min ago                                               │
│ Speaks with   Speech server · 1.1 s · 1 h ago                                        │
│ This month    $0.03 · 42 min heard · 3,100 characters spoken                         │
│ ─────────────────────────────────────────────────────────────────────────────────── │
│ ✓ Groq: key works · 0.2 s                                                            │
│ ✗ Speech server: not answering. OpenRouter covers.                                   │
│ ✓ Spoke a test sentence with OpenRouter · 1.3 s                                      │
└─────────────────────────────────────────────────────────────────────────────────────┘
What voice can do
┌─────────────────────────────────────────────────────────────────────────────────────┐
│ [mic]   Mic in chat            Talk instead of typing in any chat.     [✓ Ready]     │
│ [loop]  Conversation mode      Talk back and forth, hands free.        [✓ Ready]     │
│ [spk]   Spoken replies         Managers answer out loud in a chat.     [On in 2 chats]│
│ [bell]  Spoken updates         A short spoken note while you're away.  (●) On        │
│ [send]  Telegram voice notes   Send a voice note; it's read as text.   [Telegram is off] [Set up Telegram] │
└─────────────────────────────────────────────────────────────────────────────────────┘
Speech providers                                              [Automatic | My order]
┌─────────────────────────────────────────────────────────────────────────────────────┐
│ Automatic: the best working one goes first; if it fails, the next one takes over.   │
│ Listening  Groq → OpenRouter        Speaking  Speech server → OpenRouter            │
├─────────────────────────────────────────────────────────────────────────────────────┤
│ Groq   (Listens)                                                      [● Working]    │
│ Free voice to text.                                                                 │
│ Last worked 2 min ago · 0.4 s typical · 98% ok (7 days) · This month 42 min · $0.03 │
│ Key saved                                                      [Replace] [Remove]   │
├─ OpenRouter (Listens)(Speaks) … ─ Speech server (Speaks) … ─────────────────────────┤
└─────────────────────────────────────────────────────────────────────────────────────┘
Spoken updates
┌─────────────────────────────────────────────────────────────────────────────────────┐
│ Speak updates when I'm away                                              (●) On     │
│ Ready. Right now it would speak in this browser.                                    │
│ Voice   (◉ Female 1 ▶) (○ Female 2 ▶) (○ Male 1 ▶) …   (2-col grid, existing)        │
│ Where [Auto ▾]                              Away after [ 5 ] min                    │
│ ▸ More options                                                                      │
│ ▸ Speech server                                                                     │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

### Phone (390, and also 280)
```
● Voice is ready. You can talk and
  your managers can talk back.
Hears with   Groq · 0.4 s · 2 min ago
Speaks with  Speech server · 1.1 s
This month   $0.03
[      Test everything      ]  (full width, min-h-11)
[        Try the mic        ]
--------------------------------
Mic in chat              ✓ Ready
Talk instead of typing in any chat.
--------------------------------
Telegram voice notes  Telegram is off
Send a voice note; it's read as text.
[      Set up Telegram      ]   (fix: full-width row)
--------------------------------
Speech providers
[ Automatic ][ My order ]  (segmented, 2 x 50%, min-h-11)
Groq                    ● Working
Listens · Free voice to text.
2 min ago · 0.4 s · 98% ok
[ Paste the key ……………… ]  (only when no key / refused / Replace)
[ Save ][ Remove ]
```
- At 280 px, facts become label-above-value. Badges wrap under the name. Nothing scrolls sideways.

## Components
- **Reused:**
  - `SettingGroup`, `Fold`, `AdvancedFold` (`settings.generic.tsx:39`, `ui/fold.tsx:7`)
  - `Switch` (`claude.ui.tsx:18`), `ToneBadge` (`tone.badge.tsx:19`), `Button`, `Input`, `SELECT`
  - `KeyField` (moved into a shared export), `saveTokenField`
  - `agoText`, `voiceLabel`, `summaryLine`, `playClipHere`, `testVoice`, `previewVoice`, `useMic`
- **New:**
  - `VoicePage` (owns the data)
  - `VoiceStatus` (the hero card)
  - `CheckList` (test results, inside `voice.status.tsx`)
  - `AbilityRows`
  - `OrderMode` (segmented control and order line)
  - `OrderEditor` (manual lists with ↑ ↓ and a switch for each provider)
  - `ProviderCard`

## States and copy (exact)

**Hero sentence**, chosen by `heroLine()`:
- Listen and speak ready: "Voice is ready. You can talk and your managers can talk back."
- Listen only: "You can talk to your managers. Add a key that speaks so they can talk back."
- Speak only: "Your managers can talk to you. Add a free Groq key so you can talk to them."
- Neither: "Voice needs a key first. A free Groq key takes a minute: paste it below." In this state a Groq `KeyField` is shown inline in the hero.
- A covering provider in use: "Voice works. {First} is {state}; {Other} is covering."
- Loading: "Checking voice…" (skeleton).
- Read-only: the existing `READ_ONLY_NOTE`; buttons disabled.

**Fact labels:**
- "Hears with" and "Speaks with": `{Name} · {fmtMs(p50)} · {ago}`, or "No one yet".
- "This month": `${usd} · {min} min heard · {chars} characters spoken`.

**Buttons:**
- "Test everything", then "Checking…"
- "Try the mic", which goes "Listening… 3" → "2" → "1", then "Writing it down…"

**Check results:**
- "{Name}: key works · 0.2 s"
- "{Name}: key refused. Paste a new one."
- "{Name}: not answering. {Other} covers."
- "{Name}: reachable · 0.3 s" (speech server)
- "Spoke a test sentence with {Name} · 1.3 s"
- "Couldn't speak: {problemWords}"
- "Heard: “{text}” · {Name} · 0.6 s"
- "Didn't catch any words. Try again a bit closer."

**Ability badges and fixes:**

| Ability | Needs | Badge and fix |
|---|---|---|
| Mic in chat | listen | "Ready", or "Needs a voice-to-text key" with [Add a free key] (scrolls to and opens the Groq field) |
| Conversation mode | listen and speak | "Ready" / "Needs a voice-to-text key" / "Needs a key that speaks" with [Add a key] |
| Spoken replies | speak | "On in N chats" / "Off · turn on in any chat" / "Needs a key that speaks" |
| Spoken updates | speak and `voice.enabled` | inline Switch; under it the `summaryLine()` text |
| Telegram voice notes | listen and `telegram.enabled` | "Ready" / "Telegram is off" with [Set up Telegram] (`#/settings/notifications?focus=telegram`) / "Needs a voice-to-text key" |

- Mic in chat also shows "This browser can't record audio here." when `MediaRecorder` is missing.

**Provider badges** (`healthWords(p)` in `speech.client.ts`):

| State | Tone | Badge text | Line under it |
|---|---|---|---|
| no key | neutral | Needs a key | field open, "Get a free key" (Groq) or "Get a key" |
| key saved, never used | neutral | Key saved | "Not used yet. Test everything checks it." |
| checking | info | Checking… | — |
| healthy | success | Working | "Last worked {ago} · {s} typical · {pct}% ok (7 days)" |
| degraded (okRate7d < 0.9 or a failure in the last hour) | warning | Unsteady | "{n} of the last {m} calls failed; the next one takes over." |
| limit | warning | Limit reached until 14:30 | "Others cover until then." |
| down | danger | Not answering | "Tried again after 14:05. Others cover meanwhile." |
| refused | danger | Key refused | field open, "Paste a new key." |

**Order mode copy:**
- Automatic: "Automatic: the best working one goes first; if it fails, the next one takes over."
- My order: "Your order. The next one still takes over when one fails."
- Switching to My order seeds the editor from the saved lists, or from the current auto order when none are saved.
- In auto mode, when `saved` differs from the auto order, a muted line: "Your earlier order is kept; choose My order to use it."

## Smart behaviours and data

**1. Automatic order.** New file `src/speech/speech.rank.ts`.
```ts
export interface RoleStats { calls: number; ok: number; p50Ms: number | null; lastOkAt: string | null; lastFail: { at: string; cls: SpeechFail } | null }
export const STATS_DAYS = 7;
export function statsOf(rows: readonly UsageRow[], id: SpeechProviderId, role: SpeechRole, now: number): RoleStats;
/** Every provider that can do `role`, best first. */
export function rankOrder(role: SpeechRole, stats: (id: SpeechProviderId) => RoleStats | undefined): SpeechProviderId[];
export function noteUsage(row: UsageRow): void;              // per-process cache, fed by appendUsage
export function cachedStats(now?: number): (id: SpeechProviderId, role: SpeechRole) => RoleStats | undefined; // lazy first load via readUsage(now-7d), fire-and-forget
```
- **Ranking**, ascending:
  1. Unreliable: `calls >= 3 && ok/calls < 0.8`.
  2. Price tier: `free` or own server = 0, paid = 1 (from the catalog).
  3. `p50Ms` in 500 ms buckets; null counts as equal.
  4. `SPEECH_DEFAULTS[role]` index.
- No key, cooldown and refused key are still handled at call time by `health.plan`.
- Language: OpenRouter speaking is already skipped at call time when it has no voice for the language (`speech.speak.ts:129-134`). No extra input is needed.

**2. Config.** In `src/speech/speech.config.ts`:
- `SpeechSettings` adds `auto: boolean`.
- `speechSettings(c, stats = cachedStats())` returns the effective lists: `rankOrder` when auto, else the saved lists. Callers do not change (`host.voice.ts:85,117`, `voice.api.ts:64`, `speech.api.ts:136`, `telegram.listen.ts:70`, `speech.view.ts:22`).
- New `savedOrder(c)`.
- New row `speech.auto` (bool, default `true`, applies now, owner-only). The `get` functions of `speech.listen` and `speech.speak` return `savedOrder`.
- `config.store.ts:92` type becomes `{ listen?: unknown; speak?: unknown; auto?: unknown }`.
- **Migration:** none written. A missing `auto` reads as true, so it is idempotent. Saved lists stay as "My order".

**3. Latency in the ledger.** `UsageRow` gets `ms?: number` (optional; old rows are fine).
- Listening: from the timing already in `speech.listen.ts:164`.
- Speaking: time around `synthesize` in `speech.speak.ts:137`.
- `appendUsage` calls `noteUsage(row)`.

**4. View.**
```ts
interface ProviderHealthView { lastOkAt: string | null; lastFail: { at: string; cls: SpeechFail } | null; p50Ms: number | null; calls7d: number; okRate7d: number | null;
  month: { usd: number; listenSec: number; speakChars: number; unpriced: number } }
ProviderView += { health: ProviderHealthView; free: boolean }
SpeechView += { auto: boolean; saved: Record<SpeechRole, SpeechProviderId[]>;
  last: Record<SpeechRole, { id: SpeechProviderId; at: string; fallback: boolean; ms: number | null } | null>; monthUsd: number }
```
- `speechView(c, keyPrint, rows, now)` computes all of this from the rows it already gets. `summariseUsage` is reused for the month figures.

**5. Routes** (`speech.api.ts`, owner-only and local like the existing ones):
- `PUT /api/speech/auto { auto: boolean } -> SpeechView`
- `POST /api/speech/check -> { results: { id, works: boolean | null, ms: number | null, why?: string }[] }`
  - Checks every provider with a key, in parallel, `KEY_CHECK_MS` each. One check runs at a time (in-flight promise reused).
  - No usage rows are written. An auth failure marks health as refused, as `putKey` does.
  - Server: `${voice.baseUrl}/models`.
- `PUT /api/speech/order` now also writes `speech.auto=false`. Ordering by hand means My order.

**6. Client test flow** (`runChecks` in `voice.abilities.ts`):
1. `POST /api/speech/check`.
2. If speaking is ready and the host is running: `testVoice("here")`, then reload `/api/speech`; `last.speak` names the speaker.
3. The results list ends with "Now try the mic" (recording needs the owner's voice, so it is never automatic).
- **Auto-check on open:** at most once every 10 minutes per tab (`sessionStorage cm.voice.checkedAt`), run step 1 silently. Badges then go Checking… → Working with no click.

**7. Try the mic:**
- `useMic({ onText, maxMs?: number, onHeard?: (h: { text: string; via?: SpeechProviderId; ms?: number }) => void })`. The hero uses `maxMs: 3000` and auto-stops.
- `MicResult` text branch: `{ text, notice, via?, ms? }`.

## Steps

**Group A: core and server** (start first; A1 is the shared type contract)
1. **A1** `src/speech/speech.types.ts`: `UsageRow.ms`, `ProviderHealthView`, `ProviderView.health` and `.free`, and the `SpeechView` additions. Commit this first.
2. **A2** `src/speech/speech.rank.ts` (new, ~130 lines): `statsOf`, `rankOrder`, `noteUsage`, `cachedStats`.
3. **A3** `src/speech/speech.config.ts` and `src/config/config.store.ts:92`: `auto`, effective lists, `savedOrder`, the `speech.auto` setting row.
4. **A4** `src/speech/speech.usage.ts`: `appendUsage` calls `noteUsage`. `src/speech/speech.listen.ts` and `src/speech/speech.speak.ts`: write `ms`.
5. **A5** `src/speech/speech.view.ts`: health, month, last, auto, saved.
6. **A6** `src/server/speech.api.ts`: `PUT auto`, `POST check`, order sets auto off. Header comment updated (~240 lines).
7. **A7** `docs/configuration.md` §Speech providers: `speech.auto`, Automatic behaviour.

**Group B: page shell, hero, abilities** (after A1)
1. **B1** `src/web/lib/voice.abilities.ts` (new, ~160 lines): `heroLine`, `factsOf`, `abilitiesOf(speech, voice, { telegramOn, repliesOn, canRecord })`, `checkSpeech()`, `runChecks()`, the auto-check stamp.
2. **B2** `src/web/lib/mic.record.ts`: `maxMs`, `onHeard`, `via` and `ms` in `sendAudio`.
3. **B3** `src/web/components/voice.status.tsx` (new, ~200 lines): `VoiceStatus` and `CheckList`. `data-spot="voice-test"` on Test everything, `voice-try-mic` on Try the mic, `voice-status` on the card.
4. **B4** `src/web/components/voice.abilities.tsx` (new, ~150 lines): `AbilityRows`. The fixes call `focusSpot(id)` (scroll, then open the `KeyField`).
5. **B5** `src/web/components/voice.page.tsx` (new, ~140 lines): `VoicePage({ write, config, Anchor })`. Owns `useSpeech(tick)`, `useVoice(tick)`, a one-shot GET `/api/voice/replies`, and `refresh()`. Renders the four sections, each in `Anchor` with ids `voice-status`, `voice-abilities`, `speech-providers`, `voice`. Reads `telegram.enabled` from `config.view.settings`.
6. **B6** `src/web/components/settings.sections.tsx:223`: `<VoicePage write={p.write} config={p.config} Anchor={Whole} />`. Drop the two old imports.

**Group C: provider cards, spoken updates, registry** (after A1; C1 first)
1. **C1** `src/web/lib/speech.client.ts`:
   - `putSpeechAuto`, `fmtMs`, `healthWords(p, now)` (replaces `statusWords`; keeps `statusWords` as an alias until the tests move).
   - `orderLine(view)`, `moved(ids, id, dir)`.
   - Drop `toggled` and `firstOf` once unused.
2. **C2** `src/web/components/speech.providers.tsx` (rewrite, ~230 lines):
   - `ProviderCard`, and `KeyField` exported. When a key is saved, the field is hidden behind [Replace].
   - `SpeechProviderRows({ view, disabled, onAuto, onOrder, onChanged })`.
   - `summaryOf` removed (`heroLine` replaces it).
3. **C3** `src/web/components/speech.order.tsx` (new, ~130 lines): `OrderMode` (segmented, `role="radiogroup"`, 44 px) and `OrderEditor`. Two lists, ↑ ↓ buttons with aria-labels "Move {Name} up for listening", and a switch for each provider. The last provider in a role can't be switched off; the note "Keep at least one provider that listens" stays visible.
4. **C4** `src/web/components/voice.settings.tsx` (~180 lines):
   - Group title "Spoken updates". Remove `KeyLink` and the standalone Test voice.
   - Order: switch with `summaryLine`, Voice grid, Where and Away on one row (sm+).
   - Fold "More options": Play voice in this browser, Also speak while I'm at the screen.
   - Fold "Speech server": unchanged.
   - Spots `voice-enabled`, `voice-browser`, `voice-present`, `voice-server` are kept.
5. **C5** `src/web/lib/settings.registry.ts:84-95`:
   - Entry `voice` label becomes "Spoken updates"; add keyword "manager voice".
   - Add spots `voice-status` ("Voice status") and `voice-try-mic` ("Try the mic").
   - Add spot `speech-auto` ("Automatic order") to `speech-providers`.
   - The `voice-test` spot is relabelled "Test everything".
   - All old spot ids are kept.

## Parallel split (no file in two groups)
- **A:** `src/speech/speech.{types,rank,config,usage,listen,speak,view}.ts`, `src/config/config.store.ts`, `src/server/speech.api.ts`, `docs/configuration.md`, `test/speech.{rank,config,usage,listen,speak,api,view}.test.ts`
- **B:** `src/web/lib/{voice.abilities,mic.record}.ts`, `src/web/components/{voice.status,voice.abilities,voice.page,settings.sections}.tsx`, `test/{voice.abilities,mic.record}.test.ts`, `test/web.voice.page.test.tsx`, `test/web.settings.test.tsx`
- **C:** `src/web/lib/{speech.client,settings.registry}.ts`, `src/web/components/{speech.providers,speech.order,voice.settings}.tsx`, `test/web.{speech.providers,voice,palette.settings}.test.tsx|ts`, `test/settings.registry.test.ts`
- **Ordering:**
  - A1 lands first.
  - B imports `fmtMs` and `healthWords` from C1, so C1 lands before B3.
  - `voice.page` imports C2 and C4 (`SpeechProviderRows`, `VoiceRows` with their new props as specified here).
  - Merge order: A → C → B.

## Tests (targeted)
- **A:** `bun test test/speech.rank.test.ts test/speech.config.test.ts test/speech.view.test.ts test/speech.api.test.ts test/speech.speak.test.ts test/speech.listen.test.ts test/speech.usage.test.ts && bunx tsc --noEmit`
  - Rank: free before paid; unreliable demoted only at ≥3 calls; latency bucket; default tie-break.
  - Auto missing → true; auto=false uses the saved lists; `speech.speak=["server"]` plus auto still yields `["server","openrouter"]`.
  - View: month totals and `last` carry `ms`.
  - API: `/auto` writes; `/check` never echoes a key, an agent gets 409 before the body, another machine gets 403, refused sets health; order sets auto=false.
  - Speak and listen rows carry `ms`.
- **B:** `bun test test/voice.abilities.test.ts test/mic.record.test.ts test/web.voice.page.test.tsx test/web.settings.test.tsx`
  - Every `heroLine` branch.
  - `abilitiesOf` matrix: listen, speak, telegram, replies, canRecord.
  - `runChecks` order and copy.
  - `sendAudio` returns `via` and `ms`; `maxMs` auto-stops.
  - Static render has the four anchors and 44 px classes on buttons.
- **C:** `bun test test/web.speech.providers.test.tsx test/web.voice.test.tsx test/web.palette.settings.test.ts test/settings.registry.test.ts`
  - Each provider state renders its badge and line from the table.
  - Saved key hides the field until Replace.
  - `OrderEditor` move up and down, and keep-one.
  - Spoken updates renders no KeyLink, and the Folds hold the moved rows.
  - Registry: old spots resolve and the new spots are searchable.

## Risks and rollback
- **Auto may rank paid OpenRouter first** if free providers keep failing. Mitigation: price tier comes before latency, and the month cost shows on the card and in the hero. Rollback: one tap "My order" (`speech.auto=false`) restores the old behaviour exactly. Code: revert by group.
- **Speech server `/models` may not check the key.** The wording says "reachable", and the spoken test proves the key.
- **The stats cache is per process** (host and dashboard each have their own), so the order can differ for a short while. This is harmless because health still skips failing providers.
- **Auto-check on open** costs nothing, but calls the providers. It is capped at once per 10 minutes per tab.
- **Copy change** "Manager voice" → "Spoken updates": old `?focus=voice-*` links still land, because the ids are unchanged.

## QC checklist (tester; 1440, 390, 280; light and dark)
1. No horizontal scroll. Every button, switch, segment and ↑ ↓ is ≥44 px at 390 and 280.
2. The hero sentence matches the key state. Test with: no keys, Groq only, OpenRouter only, all keys.
3. Test everything shows Checking… then one line per key. Removing the server address or key gives "OpenRouter covers" and the sample still plays.
4. Try the mic: the permission prompt, a 3 s countdown, then "Heard: “…” · Groq · x s". With the mic blocked, `MIC_SAY.blocked` is shown.
5. Ability rows: Telegram off shows the fix button, and it lands on Notifications › Telegram. A missing key fix scrolls to and opens the Groq field.
6. Order: Automatic is on by default and the order line shows both roles. My order → move OpenRouter up, reload, and it persists. Automatic → back to the auto order.
7. Provider badges: a refused key (paste garbage) shows "Key refused" with the field open. A limit shows its time.
8. Spoken updates: the switch works, the voice preview plays, and More options and Speech server stay folded on load.
9. ⌘K: "try the mic", "test everything", "automatic order" and "manager voice" each land on the right spot with a flash.
10. A read-only dashboard disables every write control and shows the note.
11. Keyboard only: tab order follows the page top to bottom, focus rings are visible, and the segmented control works with the arrow keys.


## Manager decisions (2026-12-21)
- Automatic order (`speech.auto`) is on by default AND on for the existing office install. The owner asked for a smart app and no chores; today `speech.speak=["server"]` means nothing speaks while the server is down. The saved order stays as "My order", one tap to go back.
- Owner reference style: none given yet; follow the benchmark section.
