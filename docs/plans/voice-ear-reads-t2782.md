# The ear also reads the answers aloud (T-2782)

His words: with the ear on, answers are not read right away although they should be; and which of the four voice buttons may be on
together without reading twice or misleading him.

## Why it fails today

- The ear (T-2760) has the answer read only to a message that began with "hai manager". A typed or dictated message, and a report the
  manager sends by itself, stay silent while the ear is lit.
- While a called answer is read, the speaker button shows "muted". Two controls tell two stories.
- A message that began before reading was switched on is never read, however long it still runs.

## The rule

**The speaker button is the one truth: lit means the answers of this chat are read aloud. The ear presses it for him.**

No second mode, no new route: the ear uses `PUT /api/voice/replies`, as a Conversation does.

| He does | What happens |
|---|---|
| Ear on | The speaker of the chat he looks at goes on. A message being written is read from its beginning. |
| Opens another chat, ear on | The speaker moves along. The old chat's answer that is running is read to its end, then that chat is silent. A speaker he had switched on himself stays on. |
| Page without a chat, ear on | Nothing changes: the last chat keeps being read. |
| Speaker off, ear on | Silent at once. The ear still listens and sends, also after a call nothing is read, and its tooltip says why. Opening another chat does not switch reading on again. |
| Speaker on again | Read again, and the ear moves it along again. |
| Ear off | Silent at once, if the ear had switched the speaker on. A speaker he had switched on himself stays on. |
| Ear on after it was off | Reading is on again, also when he had muted it the last time. |
| "Hai Sari" (another manager) | Her answer is read, as today (30 min or until he writes), and her speaker button stays as it is. |
| 6 h without a message | The speaker goes off by itself as today; his next message with the ear on puts it on again. |

## The four buttons together

| On together | Result |
|---|---|
| Mic + any | Dictation never reads. An answer that comes while he talks waits until he is done. The ear steps aside. |
| Conversation + ear | A Conversation takes the microphone; the ear waits and does not move the speaker. Afterwards everything is as before. |
| Conversation + speaker | One reading: the Conversation plays it. |
| Ear + speaker | One reading: there is one switch and one reader per manager, which reads each message once. |
| Two tabs or devices | One page reads (the lease in `voice.relay.ts`), one tab listens (`cm-wake`). |
| Read aloud on a message | It stops every other reading first. |

## Host (`src/voice`)

- `voice.replies` gets `soft?: boolean`, used only with `on: false`: the mode goes off and the button with it, but the turn that runs now is
  read to its end. Nothing is hushed. `lasting: Set<managerId>`, part of `heard()`; removed at the end of the turn, by a hard off, by a
  new "on" and by his next message. No turn runs: nothing lasts.
- `PUT /api/voice/replies` passes `soft` on (boolean or absent, else 400).
- Switched on while a message is being written: it is read from its beginning. `TurnReader.take()`: the live message that was not read and
  not muted is asked for again (`begin()`); yes: what came so far goes to the chunker, the rest as it comes. Not for a message he muted.
  `Live` keeps its raw text only while it is not read.
- `ownerText(..., aloud)`: `called` is set for every web message with `aloud`, also while the speaker is on. A soft switch-off keeps it, a hard
  one deletes it (also when only the call was left), so a busy manager he called is still heard after he opened another chat (T-2789).
  Nothing is read twice: speaker, call and `lasting` are only reasons for the one reader of that manager.

## Page

- `voice.replies.ts`: `putReplies(managerId, on, soft?)` runs one after the other for the whole page (the next one starts when the one
  before is answered or failed, at the latest after 3 s), and so does the ear's read of the state. So a Conversation that ends and switches
  its speaker off is settled before the ear looks. **His own press** goes through a new `switchReplies(managerId, on)`, which first tells
  the one listener set with `onSwitched(fn)`, then puts. Used by `useVoiceReplies` (button and key), by Turn voice off in
  `speech.buttons.tsx` and by its Undo in `speech.controls.tsx`. A Conversation and the ear itself use `putReplies`.
- New `src/web/lib/wake.reads.ts`, the ear's hand on the speaker. localStorage `cm.wake.reads`:
  `{ chat: string | null, turned: boolean, muted: boolean, left: string[] }` (`turned`: the ear switched that chat's speaker on; `left`: chats
  switched off softly, whose last answer may still be read; newest 8). Imports nothing of `chat.seen`, `wake.app`, `voice.called`,
  `workspace.client` (import circle); the chat is passed in.
  - `follow(chat)`: nothing when `chat` is null or `muted`. Another chat than the kept one: the old one, if `turned`, goes `off, soft` and into
    `left`. Then the state is read. No voice replies on this host, or not `ready`: nothing is switched. Speaker on already: a new chat gets
    `turned: false`, the kept chat keeps its `turned`. Off: `PUT on`, `turned: true` (written before the `PUT`, taken back if it fails).
    `chat` leaves `left`. A switch-off of `chat` that is on its way or owed is dropped, and the speaker counts as `turned`. The record is
    written before the first request, so that what comes meanwhile sees it.
  - `heed(id)` (T-2789): a message of his has arrived at `id` whose words may switch a speaker (`maySwitch(text)`, a copy of the host's
    phrases; the host decides). The words count for the chat they were sent to, whatever page he is on, also during a Conversation. The state
    is read at once, in the line, so before any later switch-off. Only his own press, `start()` or `end()` since then drops it, not another
    `follow()`. Not muted, `id` was the kept chat, and its speaker is off: like `muteEar()`, also for a chat he opened meanwhile. Muted, and
    the speaker of `id` is on: as a press on it. Anything else: nothing. A speaker the ear itself switched off softly is not his doing.
  - `start(chat)`: the ear was switched on by him: `muted: false`, then `follow(chat)`.
  - `end()`: the record is taken out first (so a second tab finds none), then: `dropHeld` and a hard off for the chat if `turned`, and a hard
    off for each of `left`.
  - Switch-offs that fail, `src/web/lib/wake.owed.ts` (T-2789): localStorage `cm.wake.owed`, a list of `{ id, soft }`, newest 8; hard takes the
    place of soft. Tried again after 2, 4, 8, 16 and 32 s, once at every page start (also with the ear off) and at every `follow`, `start` and
    `end`; not during a Conversation. Read from storage before each try. An entry goes when it succeeded, when the ear wants that chat on, or
    when he presses that speaker.
  - `onSwitched`: off for the kept chat → `muted: true`, `turned: false`, hard off for each of `left`; off for one of `left` → it leaves the
    list; on for the kept chat → `muted: false`, `turned: true`; any other chat → nothing. Nothing at all without a record.
  - `earReads(managerId)`: the kept chat while not muted, or one of `left`. `earMuted()`.
- `wake.app.ts`: when the ear is on, no Conversation runs and this tab has the lock, `follow(chatHeSees())`: on getting the lock, when the
  chat he sees changes (this tab: `onAppConversation`; another: the storage event of `SEEN_KEY`) and when a Conversation ends. After any
  message sent from a tab, that tab does it too (the 6 h). Not while the switch is on but the microphone was refused. The switch goes on by
  his press: `start`; off, in whatever way: `end()`.
- `workspace.client.ts`: while `earMuted()`, a call is sent without `aloud` and not noted as called.
- `voice.called.ts`: `wasCalled(id)` is also true for `earReads(id)`, `anyCalled()` while the ear reads at all, so it sounds also where
  "Voice in this browser" is off. `forgetCalls()` (he turned that switch) mutes the ear like a press on the speaker when he turned it off.
- `readsCall()` in `wake.app.ts` asks both `callIn(text, names, true)` and `callIn(text, names)`: "manager" alone at the start of a clip counts
  only in the second (T-2781).
- Words, English / Indonesian:
  - ear on: "Waiting for “hai manager”. The answers in this chat are read aloud. Click to turn off." / "Menunggu “hai manager”. Jawaban di
    chat ini dibacakan. Klik untuk mematikan."
  - ear on, muted by him (not when the speaker went off by itself: his next message is read): "Waiting for “hai manager”. Answers are not read, because the speaker is off. Click to turn off." / "Menunggu “hai
    manager”. Jawaban tidak dibacakan karena pengeras suaranya mati. Klik untuk mematikan."
  - ear off: "Say “hai manager”, or just “manager” after a pause, then your request. While it is on, the answers in this chat are read
    aloud." / "Ucapkan “hai manager”, atau cukup “manager” setelah jeda, lalu permintaan Anda. Selama menyala, jawaban di chat ini
    dibacakan."
  - speaker, switched on by the ear: "Voice replies: on together with the ear, answers are read aloud" / "Balasan suara: aktif bersama
    telinga, jawaban dibacakan"; off while the ear is on: "Voice replies: off, the ear still listens" / "Balasan suara: mati, telinga tetap
    mendengarkan". The accessible name stays what it is today.

## Done when

Every row of both tables is a test or was seen in a browser without sound.
