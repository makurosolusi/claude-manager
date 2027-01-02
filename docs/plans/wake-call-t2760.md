# Calling the manager: "hai manager" (T-2760)

Asked for on 2027-01-01, in his words: a button in the row of voice buttons that works like "Hey Google". While it is on, the app listens all the time; when it hears "hai manager", "ok manager" or the like, the sentence after it is the prompt, sent to the manager at once, and the answer is read aloud. Typing and everything else stays as it is. Only the call: it answers "iya, saya mendengarkan" or the like and waits for the sentence.

Trial and research: `docs/research/wake-call-2027-01.md`. Result: the speech detector and the recogniser the app already has are enough; nothing is downloaded.

## What he sees and hears
| He does | The app does |
|---|---|
| Presses the ear button | It lights up and stays on, on every page and after a reload, until he presses it again. The first time the browser asks for the microphone. |
| "Hai manager, cek pekerjaan hari ini." | Soft tone as soon as the call is heard; after his pause the sentence, without the call, is sent; the answer is read aloud. |
| "Hai manager." and nothing more | After about 1.2 s: "Iya, saya mendengarkan." (or a variant); he has 8 s to begin, without calling again. Silence: a soft closing tone, back to waiting. |
| Calls while an answer is being read | The reading stops, and it is his turn. "Hai manager, berhenti" only stops it; nothing is sent. |
| "Hai Amel, …" | The manager with that call name gets it, whatever chat is open. |
| Calls while the dashboard is away | After 10 s the page says so and listens on. His words go out by themselves, once and in their order, as soon as it is back, also after a reload; older than 10 minutes they wait in the message box of that chat. |
| Types a message | As today: read aloud only when the speaker button is on. |
| Presses the mic, records a note or starts Conversation | The listener steps aside and comes back by itself afterwards. |
| Opens a second tab | One tab listens; when it closes, the other takes over. |

Each request starts with a call, so talk in the room is not sent. Talking on without calling is what Conversation is for.

## How it works
Nothing is recorded to a file and no `MediaRecorder` runs. The AudioWorklet framer (`vad.probe.ts`) gives 512-sample frames at 16 kHz. Every frame goes into a ring buffer and, when it is not near silence, to the speech detector. **All times are counted in frames, not with timers**, because a hidden tab's timers are slowed down.

1. **Waiting.** Speech starts (0.5 s before it is kept). A piece of at most 2.4 s is checked: at the first pause, or when 2 s of speech are there; while speech goes on without a pause, another piece every 1.5 s. One check at a time; when one is late the newest piece wins.
2. **Check.** The piece goes to `POST /api/speech/transcribe` with `x-wake: 1`: the recogniser gets the hint "Hai manager. Oke manager.", nothing goes into the usage ledger. The words are matched by `callIn`. No match: the sound is thrown away. The engine is asked to get ready at the first speech after a quiet time, not kept in memory all day.
3. **Called.** The tone; any reading stops; recording goes on from the start of the piece that matched. The sentence ends after a pause of 2 s, 1.5 s when the words sound finished, 3 s when the last word cannot end a sentence (`conversation.endpoint.ts`), at most 60 s.
4. **Writing and sending.** The whole sentence is transcribed (without `x-wake`), the call and what is before it are taken off. Nothing left, or only the call: step "only the call". Only a stop word (berhenti, stop, diam, cukup, batal, tidak jadi, sudah): nothing is sent. Otherwise it is sent as a spoken message with `aloud: true`.
5. **A call in the answer itself.** While this tab plays a clip whose text contains a call, matches do not count.

`callIn(text, names, own?)`: a greeting (hai, hay, hei, hey, hi, halo, hallo, hello, ok, oke, okay, okey …) directly followed by "manager" (and its mis-hearings: manajer, menejer, manejer, menajer, maneger …) or by a manager's call name. Never "manager" alone, never a name alone.

## Whom it talks to
The chat on screen. On another page Central when there is one, else the chat opened last, else the manager he wrote to last. A call name goes to that manager.

## The answer is read aloud
The host keeps, per manager, "his last message was a call". Until he types to that manager (or 30 min pass) its answers and later reports are read as if its speaker button were on; the button itself does not change. His typed message ends it. Quiet hours count as they do with the speaker button.

## The contract between the parts
Page to host:
- `POST /api/managers/:id/messages` gets `aloud?: true` beside `dictated: true`; owner only, like `dictated`.
- `POST /api/speech/transcribe` with header `x-wake: 1`: hint, no usage row, no health record; same answer as today.
- `POST /api/voice/greet` `{}` → `{ ok: true, id, ms, text }` or `{ ok: false, ms, error }`: one of the fixed sentences in the owner's voice and language as a clip id for the asking tab. Owner only.

Page listener to buttons: `src/web/lib/wake.app.ts` (`Wake`, `WakeState`, `useWake`, `toggleWake`, `dismissWakeNote`).

## Who owns what
- **A, page:** `src/web/lib/**` (except the shortcut files), `src/web/app.tsx`, `workspace.composer.tsx`, the send path in the page.
- **B, host:** `src/host`, `src/voice`, `src/server`, `src/commands`, `src/speech`.
- **C, screen:** `voice.button.tsx`, `wake.pill.tsx`, the two headers, the shortcut key, the help and the docs.

## Accepted when
- Recorded calls played into the page's microphone: at least 95 % found in quiet, no message from 10 minutes of other talk.
- Waiting in silence costs at most 3 % of one core; memory does not grow over 30 min.
- From the end of "hai manager" to the tone: at most 1.5 s.
- A call during a reading stops it; typed messages to the same manager stay silent with the speaker off.

## Left out on purpose
- A wake-word engine: none has tested Indonesian numbers, and it can only lose calls the recogniser catches.
- Listening on without a call after the manager asks something back: the room's talk would be sent. Conversation does this.
- Calling with the dashboard closed: a web page cannot.

## Heard by its sound, and "manager" alone (T-2781)

His words: it often does not recognise the call because hai, hay, hei, hey, heei and haei are so alike; would "manager" alone do, with "meneger", "menejer", "maneijer", "manaiger" taken too?

**Root.** The recogniser does hear the call, but it writes down what it hears in any spelling ("Hai Menejah", "Hei maniger", "Kai mana jer"). The page compared that with lists of exact spellings. 180 recordings of the call (three voices, seven greetings, six spellings): the lists knew 39 of 126 calls with a greeting. No other recogniser setting mended the spelling.

**Rule.** The call is known by its sound, in `src/web/lib/wake.sound.ts`:

- *Greeting*: h, vowels (hai, hay, hei, hey, heei, haei, hi), halo and its like. Not "he" or "ha": "he managed it" is a story.
- *Ok, oke and its like* greet only where his speech or a sentence opens, and the name has to stand apart when a pause comes before it: "Oke, manager" calls, "Semua oke, manager approved it" and "Oke, manajer juga setuju" do not. A first piece that had to wait for its rest still counts as the start.
- *Name after a greeting*: m, vowels, n, vowels, j or g (or y, ch, c, d, h before a final r), vowels, and at most one closing sound; also in two words ("mana jer"). Real words that sound like it ("minggir", "mangga", "menjaga") are left out.
- *"Manager" alone* counts when it is the first word after a pause, in a spelling nobody uses for another word, and when nothing, a pause (comma, colon, full stop) or a word that asks (tolong, coba, mohon, bantu, bisakah, please) follows. A bare verb does not count: "Manajer kirim email tadi pagi" is a story about somebody, and what is heard as a call goes to an agent that may act. "Manajer, kirim email" is a call.
- *Call names* (Amel, Sari) still need a greeting, and are compared by sound too; the one written exactly so wins.
- *Resuming a paused conversation* needs the strict spelling, pausing takes any: a wrong resume sends what was meant to stay unheard.

**Measured** on the texts the recogniser wrote for those recordings: 96 of 122 with a greeting (the lists: 39 of 126 recordings), 8 of 23 for "manager" alone (the rest reads as another word, "Menegur.", "Mana ya?", and three ran on without a pause); none of 65 sentences that only sound like a call, and none in 1,437 pieces (36 minutes) of ordinary speech. What stays lost is mostly what the recogniser heard as nothing or as another sentence. Left as it is: "Halo, manajer saya sedang cuti" is a call, because a greeting is enough.
