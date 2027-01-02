# Build plan: answer at once (T-2801)

The design and its rules are in `answer-at-once-t2801.md`. Where the two differ, "Corrections" below counts first, then the
design, then this plan.

## Corrections of the manager (2 Jan 2027)
1. **The gate is passed.** The shared child (`tiers.work`, Sonnet) with both texts named the part for 23 real messages in 1.05 s
   (median; one took 4.4 s and becomes the neutral line), all fitting. `AT_ONCE_SYSTEM` starts with: "# A message that begins
   with [answer-at-once]" and "It is another job; none of the rules above count for it, only these." What is left to check
   before the merge: the quick trial (`test/quick.trial.ts`) is no worse with the longer text. The manager runs that one.
2. **In a Conversation a running quick turn is waited for, not skipped.** `answered()` is replaced by
   `settled(managerId): Promise<boolean>`: true when the quick path said something or moved the Mac for these words. When it
   only passed them on, the sentence is still due.
3. **Follow-ups stand at the bottom**, where he looks: `after` is the uuid of the last chat row known when the sentence was
   said. For the first sentence that is his own message.
4. **`VOICE_FIRST_LINE` is left out only when a sentence can be said**: the setting is on and the owner's language is Indonesian
   or English. In another language it stays.
5. **The sentences never begin with consent**: no "Baik", "Oke", "Ya", "Sure", "OK". The neutral line: "Sebentar, saya baca dulu
   pesan Anda." / "One moment, I'm reading your message."
6. Child memory: about 180 MB, measured 30 Dec. The floor of 700 MB available stays.

## Split into briefs (this replaces "Step 0", A1 and A3 below where they differ)
| Brief | What | Starts |
|---|---|---|
| W1 | shared types, words, records, store: new files only | at once |
| W2a | the controller | after W1 |
| W2b | routes, voice, hook, wiring | with W2a: the interface below is fixed |
| W3 | page and setting (group B) | after W1 |
| W4 | the waiting child (A2) | after the hands-free change: same files |

### W1 in detail
`src/voice/at.once.types.ts` (page and server; imports nothing from node):
```ts
export type AtOnceKind = "named" | "busy" | "state" | "follow" | "neutral";
/** One sentence the app said for the manager. `after`: uuid of the chat row it stands behind. */
export interface AtOnceItem { id: string; after: string; text: string; at: string; kind: AtOnceKind }
/** What the small model answered. `mark`: W1, T3. */
export type Picked = { do: "look" | "think" | "now"; part: string } | { do: "about"; mark: string } | { do: "open" } | { do: "pass" };
/** A message of his without words of the manager since. `part`: as named for it; null: only his own words are known. */
export interface Waiting { uuid: string; part: string | null; think: boolean; words: string; since: number }
/** `doing`: someone works on it now. `begun`: started, nobody does at the moment. */
export type BoardState = { is: "todo" | "doing" | "begun" | "stuck" | "checked" | "his" } | { is: "later"; until: number } | { is: "done"; at: number };
export interface BoardLine { id: number; label: string; state: BoardState }
/** `lines` are what the model sees; the counts are of the whole board. `own`: at most 3 open ones that wait on nobody else, the most advanced first. */
export interface Board { lines: BoardLine[]; open: number; his: number; own: BoardLine[] }
export interface Records { waiting: Waiting[]; steps: string[]; board: Board | null; helpers: number }
```
`src/voice/at.once.words.ts` (pure; time and language are arguments):
- `AT_ONCE_SYSTEM`: "# A message that begins with [answer-at-once]\nIt is another job; none of the rules above count for it, only these.\n" + the appendix of the design, word for word.
- `namePrompt({lang, records, text, now})`, `followPrompt({lang, text, named, steps})`: exactly the form in "The exact prompts" below.
- `picked(answer, hisText): Picked`: first line only; `LOOK`, `THINK` and `NOW` parts go through the checks; anything else is `pass`.
- `sentence(what, lang, now, last): string`, with `what` = `{say:"look"|"think"|"busy"|"follow", part}`, `{say:"neutral"}`, `{say:"waiting", item}`, `{say:"task", line}`,
  `{say:"now", part, since, helpers}`, `{say:"open", board, working}` (`working`: the named part of the oldest other message still waiting, unless the board has it under the same name). Never returns `last` when the kind has a second way; a kind with one way may repeat.
- `bareWord(text): boolean`: true for a bare yes, no, stop, go, continue, close or release word in either language (`isStopWord`, `detectOrder` with at most 3 words, and a list).
- `spanOf(ms, lang)` = `{dur}`; `dayOf(at, now, lang)` = "hari ini pukul 12.38", "kemarin", else "30 Desember" / "today at 12:38", "yesterday", "30 December".

`src/server/at.once.records.ts`:
- `readBoard(managerId, now, path?): Board | null`. Same read-only way as `readOpenWork` in `quick.facts.ts`; open rows and their turn from `hangingOf` (`src/tasks/tasks.hanging.ts`),
  only `kind: "request"`; `label` and the finished ones from `tasks`. Turn to state: working → doing; until → later; owner → his; manager and undecided by status: in_progress → begun,
  review → checked, blocked → stuck, else todo. Labels through `redactSecrets`. No database, a locked or an old one: null, no error; the prompt then says `Board: unknown` and nobody can say "all done".
- `stepsOf(toolUses): string[]`: the last 6 descriptions, newest last, through `speakable` (export it from `quick.facts.ts`), without doubles and without a leading `T-123:`.

`src/server/at.once.store.ts`, after `quick.past.ts`: `createAtOnceStore({file, log})` → `{list(id), add(id, item), drop(id, after), on(cb): () => void}`; file `at-once.json`, 0600, 50 a chat, 50 chats.
`on` hears `(managerId, items)` after every change.

Shared types: `ServerFrame` gets `{ type: "atonce"; managerId: string; items: AtOnceItem[] }`; `QuickCall.do` gets `"ready"`; the args of `voice.quick` get `ifSilent?: true`.

### W1: choices made
- Languages are only `id` and `en` (`Lang`). Sentences live in `words({en},{id})` tables with functions for the parts. The manager says "saya" and "Anda"; helpers are "helper"; a helper count of 0 is left out.
- No sentence begins with Baik, Oke, OK, Ya, Sure, Yes or Okay.
- A part is put in as it is; only where it opens the sentence is its first letter made upper case.
- Checks on a part (fails: `pass`): one line; 1 to 8 words; at most 60 characters; a full stop at the end removed first; no "/" or "\"; no address; no file name with an ending unless his message has the same text; `redactSecrets` leaves it unchanged; none of: selesai, sudah, belum, bisa, beres, siap, akan, done, ready, finished, will, can, fixed; none of: saya, aku, kamu, anda, i, you. Whole words, any case.
- `picked()` reads the first line that is not empty; the verbs count only in upper case at its start. `LOOK` without a part is `pass`.
- Durations: under 20 s "baru saja" / "just now"; under 60 s "40 detik" (down to tens); under 60 min "3 menit"; else "1 jam 10 menit" / "1 h 10 min". Where "Sudah baru saja" would read badly (W and NOW), a separate form without the duration.
- Local time, "12.38" in Indonesian, "12:38" in English.
- `sentence()` takes the way after the one equal to `last`, so the same input gives the same result.
- `readBoard` never throws and takes at most 150 ms.

### W1: cases
1. `picked("LOOK halaman login", "kok lama buka halaman login")` → `{do:"look", part:"halaman login"}`
2. `picked("LOOK ikon yang sudah rusak", …)`, `picked("look x")`, `picked("")` → `pass`; two lines → only the first counts
3. `picked("ABOUT T3")` → `{do:"about", mark:"T3"}`; "ABOUT", "ABOUT tabel" → `pass`; "OPEN" → `{do:"open"}`
4. `picked("LOOK src/auth.ts", "halaman login")` → `pass`; `picked("LOOK README.md", "sudah update README.md?")` → look
5. neutral, `id` → "Sebentar, saya baca dulu pesan Anda."
6. W item, 40 s old, part "jeda sebelum menjawab", think → "Belum selesai, jeda sebelum menjawab masih saya pikirkan. Sudah 40 detik."; with that one as `last` → the other way
7. W item with `part: null` → "your message" / "pesan Anda", never his words: he may have taken that message back
8. T item done today 12:38 → "Kompres gambar sudah selesai hari ini pukul 12.38."; yesterday → "… kemarin."; older → a date
9. 2 open → "Belum semua, masih ada 2: A sudah dimulai, B belum dimulai."; 7 open → "Belum semua, masih ada 7, di antaranya: A sedang saya kerjakan, B dan C belum dimulai."; nothing open → "Yang tercatat sudah selesai semua."
10. `bareWord`: "ya", "ok lanjut", "stop", "ya tutup", "release", "rilis", "" → true; "kenapa berhenti", "release nya kapan" → false
11. Board with 12 open requests → 10 lines, `open` 12; finished 3 days ago, of another manager, or a plain task → not listed; no database → null
12. Store: file mode 0600; the 51st item drops the oldest; `drop(id, after)` removes all items behind that message; `on()` hears add and drop and can be released; a broken file → starts empty and logs the error's code, never the text
13. No way in any table and language begins with a consent word; each kind with "two to five ways" has at least two

### W3: the page, choices and cases (this replaces group B where they differ)
**Loading** (`src/web/lib/at.once.ts`)
- `useAtOnce(managerId)`: `GET /api/managers/<id>/at-once` → `{items: AtOnceItem[]}` when a chat opens and again when the connection comes back (`connection` with `up: true`); then the frames `atonce` of that chat, each with the whole list. An answer of the GET that arrives after a newer frame is thrown away. The route does not exist yet: 404 or any error means an empty list and nothing on the screen. Entries without the right fields are left out.
- `warmAtOnce(managerId)`: `postQuick({do: "ready", …})` at most once in 60 s per chat; an error is ignored.

**The row** (`src/web/components/at.once.row.tsx`): the sentence as the manager's own text, same size and width as an answer, in `text-muted-foreground`, no icon, no buttons, no speaker head. Tooltip and accessible description: "Said at once by the app, while {name} was starting on it." / "Dijawab langsung oleh aplikasi selagi {nama} mulai mengerjakannya." No fade or slide with reduced motion; otherwise the same entry as other new rows.

**Where it stands**
- `named`, `busy`, `state`, `neutral`: directly behind his message with the uuid in `after`. While that message is still on its way (`shownPending`) the row stands behind the pending bubbles.
- `follow`: by time, as restart rows do today (`placeRows`).
- `after` names a message the page does not show: no row.
- Two rows behind one message: oldest first.

**Warm-up** (`workspace.composer.tsx`): at the first typed character in an empty box, and when dictation or a voice message starts. Not with a read-only chat.

**Setting** `answerAtOnce`, group General, default on, beside `browserBlockAds`: "Answer at once" / "Jawab seketika"; help: "The app says in a second or so what the manager looks at first, so you never wait in silence. The full answer follows as always." / "Aplikasi langsung mengatakan apa yang dilihat manager lebih dulu, jadi Anda tidak menunggu dalam diam. Jawaban lengkapnya menyusul seperti biasa."

**Cases**
1. His message, then an item `named` after it, then the answer → row between message and answer
2. The same with the message still pending → row behind the pending bubble, and it does not jump when the message lands
3. `named` at 10:00:01 and `follow` at 10:00:16, no answer yet → both below his message, in this order
4. An item for an unknown uuid, an empty list, a 404 → nothing changes on the page
5. The chat is reloaded → the same rows at the same places
6. Another chat is opened → no row of the former one, also when its late answer arrives
7. Typing ten characters → one `ready`; 61 s later one more; a refusal → no message on the screen
8. A frame with a shorter list (message taken back) → the row goes
9. Topic filter on (`only`) → the rows stay with his message: shown only where his message is shown

### W2a: the controller (new `src/server/at.once.ts` and `test/at.once.test.ts`, nothing else)
Pure: every effect is injected, no import from the host client, quick path or database.
```ts
export interface SentMessage { managerId: string; uuid: string; text: string; at: number }
export interface AtOnceDeps {
  now(): number;
  after(ms: number, fn: () => void): () => void;
  enabled(): boolean;
  /** Null: his language is neither Indonesian nor English. */
  lang(): Lang | null;
  /** The chat's events: first a replay of the newest ones, then live. `gone`: the connection ended. */
  subscribe(managerId: string, onEvent: (e: UiEvent) => void, gone: () => void): () => void;
  /** From the host's record. `busy`: a turn ran when he sent it. `asks`: an approval or a question of the manager is open. */
  state(managerId: string): Promise<{ busy: boolean; asks: boolean; helpers: number } | null>;
  board(managerId: string, now: number): Board | null;
  /** True: the quick path of a Conversation already answered these words or moved his Mac for them. */
  settled(managerId: string, text: string): Promise<boolean>;
  name(managerId: string, prompt: string, ms: number): Promise<string | null>;
  store: { add(managerId: string, item: AtOnceItem): void; drop(managerId: string, after: string): void };
  say(managerId: string, text: string, ownerAt?: number): Promise<boolean>; // a follow-up gives no time: it is no first answer to his message
  alert(managerId: string, text: string): void;
  log(line: string): void;
}
export function createAtOnce(d: AtOnceDeps): { sent(m: SentMessage): void; takenBack(managerId: string, uuid: string): void; stop(): void }
```
Look at the real event types (`src/host/chat.events.ts`, `chat.ring.ts`) for how the replay comes; if `subscribe` needs another event type than `UiEvent`, use that one.

**Choices**
- One subscription per chat while something waits there; released when nothing waits. Events, replayed or live, are read in order by the same code.
- *Read*: the `user` event with his uuid came (it may already be in the replay). *Words of the manager*: text of the main chat (a delta of text or a message with text), never a helper's, never thinking, after his message was read. They end the wait of every message read before them, and nothing is shown for these any more.
- `turn_end` after his message was read, the end of the chat, `gone`, take-back and `stop()` end the wait as well.
- **The list** (`Records.waiting`): his messages without words of the manager since, without the new one itself, oldest first, at most the 5 newest. `part` and `think` as named for it. A message that got a `state` sentence is not put in the list.
- **Steps** come from the tool calls of the turn that runs, through `stepsOf`; a new turn empties them. `now.since` is the start of that turn; no step: `part: null`.
- Order of one message: setting and language, text that begins with "/" → nothing at all. Else: wait begins, an older message's unfinished naming is dropped, the 4 s timer starts, then `settled` (true → the wait ends, nothing shown), then `state`; `asks` or `bareWord` → only the timer. Else `namePrompt` → `name(…, 2500)` → `picked` → sentence.
- `LOOK` → `busy` when `state.busy`, else `look`. `THINK` → `think`. Both: kind `named` (or `busy`). `ABOUT W<n>` = `waiting[n-1]`, `ABOUT T<n>` = `board.lines[n-1]`, missing → `PASS`. `OPEN` with `board: null` → `PASS`. Those and `NOW`: kind `state`.
- `PASS`, null, an error of any dependency → only the neutral line at 4 s after he sent it. An error is logged by its message, never with his words.
- **Showing**: store, then `say` (not awaited, its failure logged), then `alert`: `App already told the owner for you at 13:05: "<sentence>". Not an answer: go on from there, don't repeat it.` At most 240 characters; the sentence is cut, never the rest. `after` is always the uuid of his message.
- **Follow-ups** count from when his message was read: at 15 s, then 30 s later, then 60 s later, only for the newest message. Steps there: `followPrompt` → `name` → `picked`; only `LOOK`/`NOW` with a part not named before for this message → `follow`. Otherwise, once per message and only when its part is known: the `waiting` sentence. Otherwise nothing.
- The last sentence per chat is remembered and given to `sentence()` as `last`.
- `id` of an item: `crypto.randomUUID()`; `at`: ISO of `now()`.

**Cases** (fake clock, scripted events)
1. Idle, `LOOK halaman login` after 1 s → one item `named`, one `say`, one `alert`, in this order; at 4 s nothing more
2. Words of the manager after 0.8 s, the name after 1.2 s → nothing shown
3. `PASS`, null, rejected `name`, or `name` that never answers → the neutral line at 4 s; with words of the manager at 3 s → nothing
4. "ya", "stop", "release", or `asks: true` → `name` never called; neutral at 4 s
5. A, then B after 1 s → only B is named; B's prompt lists A as W1 with A's own words
6. A named, then asked again → `ABOUT W1` → the W sentence with A's part and the true time; the repeated question is not in the list afterwards
7. `ABOUT T2` → the second line of the board; `ABOUT T9`, `ABOUT W3` with one waiting → neutral at 4 s
8. `OPEN` with a board → the counts; with `board: null` → neutral at 4 s
9. Busy manager, `LOOK x` → `busy`; old text of the replay before his message was read → ignored
10. His `user` event already in the replay, the manager's words behind it → nothing shown
11. Read at 0, steps at 5 s, silence → `follow` at 15, 45 and 105 s, never the same part twice, none at 200 s; words of the manager at 20 s → none after that
12. Silence without steps, part known → one W sentence at 15 s, no second one; part unknown → nothing
13. Taken back → `store.drop`, nothing shown or spoken later; the same for `stop()`, with no timer and no subscription left
14. `settled` true after 3 s → nothing, also no neutral line; `settled` false after 3 s → the neutral line at 4 s still comes
15. Setting off, another language, "/compact" → no subscription, no call at all
16. Two chats at once → neither disturbs the other

### W2b: the wiring
New `src/server/at.once.wire.ts`: one store (`createAtOnceStore({file: atOnceFile(), log})`) and one controller, made at first use, with the real dependencies:
`export const atOnce: { sent(m: SentMessage): void; takenBack(managerId, uuid): void; items(managerId): AtOnceItem[]; on(cb): () => void; stop(): void }`, and `makeAtOnce(deps?)` so that tests can hand in their own.
- `enabled`: `loadConfigSync().answerAtOnce`; `lang`: his language as the page gets it, null when it is neither.
- `name`, `settled` from `quick.api.ts` (made by W4 at the same time): `quickName(managerId, prompt, ms): Promise<string | null>` and `quickSettled(managerId, text): Promise<boolean>`.
- `say` → host verb `voice.quick` with `{managerId, text, ownerAt, ifSilent: true}` (no `ownerAt` for a follow-up), like `quick.api.ts`; `alert` → `appendAlert(managerId, {kind: "voice", text})`; `board` → `readBoard`; `subscribe` → `hostSubscribe`; `state` from the host's record of the manager.

**Where it is called**
- `managers.api.ts` / `managers.id.api.ts`: the owner's `POST …/messages` that was accepted → `sent`, not awaited, never able to fail the request. Not for: an agent, `body.question` (an answer on a question card), a refused or failed send, `feedback.api.run.ts` or any other caller of `routeIdAction` with words of the app.
- An accepted `take-back` → `takenBack`. `GET /api/managers/:id/at-once` → `{items}` in `routeIdRead`, same rights as the chat's other reads.
- `managers.hub.ts` `createFeeds`: `tell(managerId, frame)` to the clients that have this chat open, through the same buffer limit as other frames. `managers.ws.ts`: `atOnce.on((managerId, items) => feeds.tell(managerId, {type: "atonce", managerId, items}))`, released where the hub stops.
- `src/commands/dashboard.command.ts`: `atOnce.stop()` beside `stopQuick()`.

**Voice** (`src/voice/voice.replies.ts`, `"voice.quick"` with `ifSilent: true`; without it nothing changes)
- Accepted when `heard(id)`, so also by the ear or a soft switch-off. Refused when something of this manager is being read, or when the manager's reply to this message has begun. Quiet hours as for an answer to his own message: spoken.
- No `hush` before. Kept as `{…, met: true}`, so his next message silences it. The manager's answer that comes meanwhile is read after it, not over it.

**Hook** (`src/commands/hook.context.ts`): `VOICE_FIRST_LINE` is left out when `answerAtOnce` is on and the owner's language is `id` or `en`. `first` is still computed, because `TALK_LINE` needs it.

**Cases**
1. Owner sends, 202 → `sent` once with his text, the message's uuid and the time; the answer of the request is unchanged and not later
2. Agent, question card, refused send (409), feedback run → not called
3. `sent` throws → the request still answers 202, the error is logged without his words
4. Take-back accepted → `takenBack`; refused → not
5. `GET …/at-once` of an unknown chat → the same answer as its other reads; a known one → `{items}`
6. An item is added → every page that has this chat open gets one `atonce` frame with the whole list, others none
7. `ifSilent`: only the ear on → spoken; an answer being read → refused, that reading goes on; then his next message → silent
8. `voice.quick` without `ifSilent` → exactly as today
9. Hook: setting on + `id` → no `VOICE_FIRST_LINE`, `TALK_LINE` as today; setting off, or language `ja` → the line as today

### W4: the waiting child takes the second job
- `src/server/quick.session.ts`: `ask(prompt, onText, picture?, purpose?)`; `purpose` goes to `record(…)`, default as today. New `up(): boolean`: a child is there.
- `AiPurpose` gets `answer_at_once` (`src/claude/claude.oneshot.ts`), with its texts in `src/web/lib/activity.sentence.ts` (the log line says that the app answered at once; same form as its neighbours).
- `src/server/quick.turns.ts`, two more functions in what `createQuickTurns` returns, and `do: "ready"`:
  - `name(managerId, prompt, ms): Promise<string | null>`. Null at once while an order runs or a question of a Conversation is in the session: it never cuts one. A question of a Conversation that comes meanwhile goes first, and `name` gives null. A newer `name` drops the older one. At `ms` without a whole answer: null, and only its own question is interrupted. Answer: the whole text, trimmed, at most 300 characters; empty → null. It calls `touch()`.
  - `settled(managerId, text): Promise<boolean>`. Waits for a quick turn of this manager that was released (`go`) and has no outcome yet. True when a turn of this manager ended in a spoken sentence or moved the Mac, and either its words are in `text` (compared as `wordsOf` does) and that was at most 60 s ago, or it was at most 5 s ago. A turn that only passed: false.
  - `ready`: `touch()` and the child starts, but only when "answer at once" would speak: the setting is on and his language is known (`atOnceSpeaks`). No `ahead.begin`, no turn number kept.
- New dependency `room(): boolean`, asked only when no child is there, by `ready` and `name`: false → `ready` does nothing, `name` gives null. Real one: `availableMemory()` at least 700 MB and the memory pressure not critical (`src/storage/machine.memory.ts`). What cannot be read counts as room. A Conversation (`start`, `hint`, `go`) is not asked.
- `src/server/quick.api.ts`: `"ready"` in `DOES`; the system text becomes `` `${QUICK_SYSTEM}\n\n${AT_ONCE_SYSTEM}` `` (`src/voice/at.once.words.ts`); `QUICK_SYSTEM` itself stays. Exports `quickName(managerId, prompt, ms)` and `quickSettled(managerId, text)` over the module's own turns; `quickSettled` is false when no turns were ever made.
- `test/quick.trial.ts` (real model, run by the manager only) uses the same combined text. Don't run it.

**Cases**
1. `name` with nothing else going on → the text; logged once under `answer_at_once`; a Conversation's question still under its own purpose
2. `name` while a hint is being judged or an order runs → null at once, the session is not touched
3. `name` runs, then a hint comes → `name` null, the hint gets its answer
4. No answer in `ms` → null, the child is told to stop, and the next question works
5. Two `name` at once → the first null, the second its text
6. `ready` twice → one child, and 5 minutes later it is gone; typing again at minute 4 → it stays
7. `room()` false and no child → `ready` starts none, `name` null; with a child → both work; `start` works always
8. `settled`: a turn waiting after `go` → waits for it; said → true; order → true; passed → false; another manager's → false; other words, 30 s ago → false

### The exact prompts
```
[answer-at-once]
Language: id
Being thought about: 
W1 jeda sebelum menjawab (for 40 s)
W2 suara yang tidak keluar (for 3 min)
Steps now: Read how the facts reach the waiting model; Run the tests
Board:
T1 Rilis berikutnya [not started]
T2 Jawab seketika [in progress]
T3 Kompres gambar [done]
Message: gimana, sudah ketemu belum
```
Nothing there: `Being thought about: nothing`, `Steps now: none`, `Board: nothing`. States in English: not started, in progress, stuck, being checked, waits on him,
put off until Monday, done / done yesterday / done on 30 December. Follow-up:
```
[answer-at-once]
Language: id
Owner asked: kenapa halaman login lambat
Named before: halaman login; waktu muat
Steps now: Read the login page; Measure the load time
```

## The 7 choices
1. **Trigger:** the server, after the 202 at `src/server/managers.api.ts:160`.
   - It is not in `routeIdAction`, because `feedback.api.run.ts:74` calls that with app-written text.
   - The child belongs to this process (`quick.api.ts:60`), so closing the page changes nothing.
2. **Reach and keep:** a small store plus a WS frame. The host `Ring` is cleared on `lifecycle started` (`chat.ring.ts:30`). The row sits outside `chat.messages`, so "not answered yet" and topics never see it. It is keyed by his message's uuid, which condensing keeps.
3. **Manager first:** one `hostSubscribe` per wait. Manager text after the `user` event with his uuid cancels the sentence.
4. **Manager told:** `appendAlert(kind:"voice")`, as at `quick.api.ts:78`. Hooks drain it at the prompt or next tool use (`hook.command.ts:93`), with no turn and no visible message.
5. **Follow-ups:** the same subscription and one-shot timers.
6. **Setting:** `answerAtOnce`, group General, default true. Usage purpose: `answer_at_once`.
7. **Memory:** checked only before starting a child (`machine.memory.ts:108,111`). Workers are already gated (`worker.governor.ts:84`).

## Step 0: shared types (Coder A, first, alone)
New `src/voice/at.once.types.ts`:
```ts
export type AtOnceKind = "named" | "busy" | "follow" | "neutral";
export interface AtOnceItem { id: string; after: string; text: string; at: string; kind: AtOnceKind }
```
- `managers.types.ts:202`: add `{type:"atonce"; managerId:string; items:AtOnceItem[]}` to `ServerFrame`.
- `quick.types.ts:15`: add `"ready"` to `do`.
- `voice.verbs.types.ts:34`: add `ifSilent?: true`.
- Config key `answerAtOnce: boolean`, default true: `config.managers.ts:62,105` and `config.managers.check.ts:92`.

## Group A: server, voice, hook
**A1. Words.** New `src/voice/at.once.words.ts`, pure:
- `AT_ONCE_SYSTEM` (design appendix, lines 76–110), `namePrompt(d)`, `followPrompt(d)`. Prompts open with the marker `[answer-at-once]`.
- `partOf(answer, hisText): string | null` does the design's code checks and `redactSecrets`; a failure counts as PASS.
- `bareWord(text): boolean` covers yes/no/stop/go/release, reusing `isStopWord` and `detectOrder`.
- `sentence(kind, part, lang, last): string` has 4–5 variants through `words(en,id)`, never `last`.

**A2. Child.**
- `quick.session.ts:217`: add a 4th argument `purpose?` to `ask`, used at :188.
- `quick.turns.ts`, returned object at :395:
  - `name(managerId, prompt): Promise<string|null>` returns null while a Conversation question or order is running; it never cuts one.
  - `answered(managerId): boolean` is true if it spoke or ordered within 15 s, or is running.
  - `ready()` starts the child without `ahead.begin`.
- `quick.api.ts`: `"ready"` in `DOES` :42; :63 becomes `` `${QUICK_SYSTEM}\n\n${AT_ONCE_SYSTEM}` ``, leaving `QUICK_SYSTEM` unchanged.
- No new child if memory pressure is critical or under 700 MB is available.
- Purpose: `claude.oneshot.ts:42`, `activity.sentence.ts:30,64`.

**A3. Store.** New `src/server/at.once.store.ts`, copying `quick.past.ts` (`at-once.json`, 0600, 50 per chat): `listAtOnce`, `addAtOnce`, `dropAtOnce(managerId, after)`, `onAtOnce(cb): () => void`.
- `managers.id.api.ts:101`: `GET /api/managers/:id/at-once` → `{items}`.
- `managers.hub.ts:220`: `tell(id, frame)` to that chat's clients.
- `managers.ws.ts:70`: connect `onAtOnce` to `feeds.tell`; release it in `stop()`.

**A4. Voice.** `voice.replies.ts:269`, when `ifSilent`:
- Accept `heard(id)` instead of only `web.has(id)`.
- Refuse if a manager reply began after `ownerAt`; add a start time to the reply if none exists.
- Do not `hush`. Store it with `met:true`, so his next message silences it.

**A5. Controller.** New `src/server/at.once.ts`: `createAtOnce(d)` → `{sent(m), takenBack(managerId, uuid), stop()}`, `m = {managerId, uuid, text, aloud}`. Inject `after, now, subscribe, name, answered, say, alert, status, store, lang, enabled`.
- **Do nothing if:** setting off, text starts with `/`, language not id/en, or `answered()` is true.
- **Neutral line only, at 4 s:** open approval or question, `bareWord`, PASS, no answer in 2.5 s, low memory, or a start error (no error shown).
- **Newest wins:** a new message cancels the earlier wait.
- **Before his `user` event:** ignore manager text and `turn_end`, including the replayed `snapshot`.
- **Show:** store, then `say({ifSilent:true, ownerAt})`, then the alert.
- **Alert text, within 240 characters** (`verify.types.ts:150`): `App already told the owner for you at <HH:MM>: "<sentence>". Not an answer: go on from there, don't repeat it.`
- **Follow-ups:** 15 s after his `user` event, then +30 s, +60 s; at most 3, never the same part. They name recent tool descriptions or file base names, redacted.
- **Stop on:** manager text, `turn_end`, exit or suspend, newer message, take-back, server stop.

**A6. Wiring.**
- `managers.api.ts:160`: on 202, sub `messages`, caller not an agent and no `body.question`, call `sent` without awaiting. On accepted take-back, call `takenBack`.
- `dashboard.command.ts:175`: stop it beside `stopQuick`.
- `hook.context.ts:151`: leave `VOICE_FIRST_LINE` out when the setting is on (sync read of `configPath()`, `config.store.ts:123`). Still compute `first`; `TALK_LINE` needs it.

## Group B: page, setting, docs (parallel with A after step 0)
**B1.** New `src/web/lib/at.once.ts`:
- `useAtOnce(managerId): AtOnceItem[]` does the GET, then listens for `atonce` through `managers.socket.ts:58`.
- `warmAtOnce(managerId)` posts `do:"ready"` at most once a minute and ignores a refusal.

**B2.** New `src/web/components/at.once.row.tsx`, after `quick.past.row.tsx`: lighter than an answer. Tooltip: the app said this at once while the manager started.

**B3.** Placement:
- `workspace.active.body.tsx:81`: add rows `{key, at, after, node}` to `between`.
- `manager.session.model.tsx:250`: `placeRows` takes `after?: string`. The row goes before the message following that uuid, or under `null` if it is last. Unknown uuid: not shown.
- `workspace.chat.tsx:496`: rows whose `after` is in `shownPending` draw right after `PendingBubbles`.

**B4.** `workspace.composer.tsx`: call `warmAtOnce` on the first typed character or dictation start.

**B5.** Setting "Answer at once": `config.settings.ts:66`, `settings.registry.ts:142`, `settings.registry.id.ts:21`, `docs/configuration.md:48`.

## Tests (`bun test <files>`, then `claude-manager test --changed`)
| File | Pins |
|---|---|
| new `at.once.words.test.ts` | each check → PASS, no repeated variant, bare words, both languages |
| new `at.once.test.ts` (fake clock) | cases 1–6, 9, 10; follow-up times and every stop; old snapshot ignored |
| new `at.once.store.test.ts` | 0600, cap, drop, listener |
| new `at.once.page.test.tsx` | case 7; placement by uuid, pending, unknown uuid |
| `voice.replies.test.ts` | case 8: ear accepted, spoken once, refused once the manager speaks, next message silences |
| `quick.session`, `quick.turns` | purpose logged; `name` never cuts a Conversation |
| `managers.api.test.ts` | owner triggers; agent, feedback and refused send do not |
| `settings.registry.test.ts`, `web.lang.test.ts:307` | new setting, both languages |
| hook context test (name not looked up) | line absent when on, present when off; `TALK_LINE` unchanged |

## Risks
- **Two tasks mix in one child:** marker line and `partOf`; caught by the gate.
- **Model words reach the manager as the owner's:** the only route is the alert; a test asserts `hostSend` is never called.
- **Bubble lands just as manager text arrives:** voice refuses and the bubble stays; harmless.
- **Manager answers without a tool call:** the alert may arrive next turn; it carries the time.
- **Large files:** `quick.turns.ts` is already 408 lines; keep additions small.

**Rollback:** turn the setting off; `at-once.json` can be deleted.

## Not checked
- Exact `Pressure` names and the unit of `availableMemory()`.
- How ear messages and question-card answers post; A6 assumes `body.question`.
- `managers.socket.ts` in full, and whether a voice reply already has a start time.
