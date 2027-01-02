# Answer at once (T-2801): the manager says something the moment he is asked

Owner, 2 Jan 2027 (translated): "When I ask something I have to wait for you to check, and sometimes the checking takes very
long. There is a long gap. It should be more natural: answer right away, like 'one moment, let me check', 'I'm looking at
the … part', and so on. What do you think, what are your ideas and advice?"

Part of 3.40.0: on 2 Jan, 11:03, he put that release off until everything is done.

## Why it is silent today
- The manager is a large model that reads its whole chat before its first word. Measured on his question of 10:07: first
  tool call after 4 s, first words after 17 s. With tools first, it is often much longer.
- The hook that asks for "one short sentence before any tool call" depends on that same model and is often ignored.
- A quick answer exists (`quick-voice-t2358.md`), but only inside a Conversation and only while the manager is busy.

So the first words must not come from the manager's own turn. Asking it more strictly would be another patch.

## The idea
The small model that already waits for spoken commands hears his message too. It **never writes the sentence**. It only
names the part: `LOOK daftar pekerjaannya`, `THINK soal jeda`, or `PASS`. The app puts that into a sentence of its own:
"Sebentar, saya cek dulu daftar pekerjaannya."

### Why not let it write the sentence
Tried first, with 23 of his real messages. It sounded good, but twice it stated something nobody had checked ("nothing has
been patched or postponed yet") and three times it promised a next step ("then I go on to the release"). Better instructions
made it rarer, not impossible. With only a noun phrase from the model there is no place left for a claim, a yes or a promise.

### Trial, 2 Jan 2027 (Haiku, no thinking, this 8 GB Mac with other work running)
| Trial | Messages | Result |
|---|---|---|
| Model writes the sentence | 23 | 1.2 to 1.4 s median; 2 false statements, 3 promises |
| Model names the part | the same 23 | 1.2 s median, slowest 1.8 s; all fit, no false statement |
| Model names the part | 40 older ones it had never seen | 1.26 s median, slowest 2.5 s; 37 read well, 3 clumsy, none false |
| The waiting child as it is (Sonnet, its own text in front) | the same 23 | 1.05 s median, one 4.4 s; all fit, nearer to his words |
| Follow-up from real steps | 11 | 1.2 s median; 9 right, 1 named another part, 1 correct PASS |

Cost: about $0.004 a message with that child (estimate). Memory: about 180 MB while it waits. The prompt of the trial is in the appendix.

## What he gets
1. **A reply within about a second and a half**, typed or spoken, in the chat with the manager he wrote to. It names what the
   manager looks at first.
2. **A sign of life when it takes long.** After 15 s without a word of the manager, one more sentence about what it looks at
   now, taken from its real steps. Then at the earliest after another 30 s, then 60 s; at most 3 for one message, never the
   same part twice.
3. **Heard as well as read.** With voice replies or the ear on, the sentence is spoken, in the manager's voice, once.
4. Nothing to set up. One switch to turn it off: "Answer at once", on by default, beside the other manager settings.

## Rules
| Situation | What happens |
|---|---|
| The manager's own words come first | The sentence is dropped, in the chat and in the voice. |
| The sentence is being spoken when the manager's words come | It is finished (about 2 s), then the answer follows. |
| `PASS`, no answer of the small model within 2.5 s, or too little memory to start it | After 4 s without words of the manager: "Sebentar, saya baca dulu pesan Anda." Before that nothing, so a thank-you gets no silly reply. |
| The manager is busy with something else | "Saya selesaikan dulu langkah ini, lalu saya cek …" |
| An approval or a question of the manager is open; the message is a bare yes, no, stop, go or release word | The small model is not asked. Only the neutral 4 s line can come. Nothing may sound like consent. |
| Slash command, stop button, answer on a question card, words of another device, app events, scheduled jobs | Nothing. |
| Two messages in a row | The newest counts; a sentence still being made for the older one is dropped. |
| A Conversation in which the quick path already spoke | Nothing more: one voice, one reply. |
| A message on Telegram | Not in this version: there the "typing" sign already shows. |
| Owner language other than Indonesian or English | No sentence, as today: the app has no checked sentences in that language. |

- **The sentences** are in `words({en}, {id})`, four or five ways for each kind, never the same twice in a row. No "Baik", "Oke",
  "Ya" or "Sure" at the start: those could be read as consent to an order.
- **Checks on the phrase by code**: one line, at most 8 words and 60 characters, no path, address, file ending other than what he
  wrote himself, no secret (`redactSecrets`), no verb of result (selesai, sudah, belum, bisa, done, ready …). Fails: treat as `PASS`.
- **The manager is told** what was said in its name, so it starts there and doesn't repeat it. With that, the hook line about
  "one short sentence first" is no longer needed when a sentence was said.
- **It doesn't count as an answer.** His message stays "not answered yet" until the manager answers it.
- **It stays after a reload**, at the same place in the chat, and reads as the manager's. It looks a little lighter than an answer;
  its tooltip says plainly that the app said it at once while the manager started.
- **The waiting model starts when he begins to type or speak** and is let go 5 minutes after his last message. With Conversation on it
  is the same one, not a second.
- A chat that no one is looking at and that has no voice on still gets the sentence in the chat, never in the voice.

## What it costs him
Nothing to learn or decide. A little memory on this Mac for five minutes after he writes.

## Second part: an answerer that is always free, and a list of what is being thought about
Owner, 2 Jan 2027, 10:55 (translated): "Your thinking sometimes holds back the answer and I have to wait, sometimes tens of seconds. There
should be two or more of you: one that answers and can say at once 'wait, I'm searching' or 'wait, I'm thinking', and that handles other
answers meanwhile, and a part that is given the thinking. There is a list of what is being thought about; when I ask again, it just
answers 'I haven't finished thinking', 'a moment more', and so on."

- **The answerer** is the small waiting model with the app's sentences. It is never busy with work, so it always answers in 1 to 2 s.
- **The thinker** is the manager. It gets every message as before and gives the full answer.
- **The list between them** is kept by the app: his messages without an answer, what each is about, and since when. Nobody fills it in.

The small model still never writes a sentence. Besides `LOOK` and `THINK` it may now *point at a line of the records*:
| Answer | When | What he hears (built from the records, in his language) |
|---|---|---|
| `ABOUT W<n>` | he asks again, or how far that is | "Belum selesai, jeda sebelum menjawab masih saya pikirkan. Sudah 40 detik." |
| `ABOUT T<n>` | he asks about one thing on the board | "Kompres gambar sudah selesai hari ini pukul 12.38." |
| `NOW <part>` | he asks what happens now, or whether the manager is stuck | "Saya sedang di bagian waktu muat halaman login, sudah 3 menit. 2 helper ikut bekerja." |
| `OPEN` | he asks whether all is done, or what is left | "Tombol masuk masih saya kerjakan. Yang tercatat masih ada 2: Tabel harga sudah dimulai, Ongkir luar kota belum dimulai." |

What is said about a thing is read from the board by code, so a wrong pointer can name the wrong thing but never a false state.

### Trial, 2 Jan 2027 (the shared waiting child, Sonnet, 40 messages, most of them his own words)
38 right, median 1.0 s, 90 % within 1.45 s, slowest 2.3 s, about $0.007 a message (estimate). The two misses are harmless: "bagaimana yang tadi ?" got
`PASS` (the neutral line), and "apa kamu tidur?" in an idle chat got `OPEN`. No order, wish or complaint was taken for a question about progress.

### Not built now: a second thinker
A question that needs thinking still waits for the manager's next step. With the answerer he knows that at once and can go on asking. A second
large model that answers beside the manager reads no files and could contradict it. Measure first: when his messages still wait more than
30 s (median) for the manager's own first words, give questions asked during work to a side run of the manager's own model.

### The records (`src/server/at.once.records.ts`)
- **Being thought about**, at most 5, oldest first: his messages of this chat without words of the manager since; the part named for it, or
  his own words cut to 60 characters; since when.
- **Steps now**, at most 6: descriptions of the last tool calls since his newest message that began the turn, each through `speakable` and `redactSecrets`.
- **Board**: his requests that are open (at most 10, last changed first) and those finished in the last 48 hours (at most 6), by their
  short name (`label`), else the title. States: not started, in progress, stuck, being checked, waits on him, put off until, done at.
- Everything is read only, within 150 ms; what can't be read in time is left out.

### The sentences (`src/voice/at.once.words.ts`), Indonesian / English
Two to five ways each; never the same one twice in a row. `{dur}`: "baru saja" under 20 s, else "40 detik", "3 menit", "1 jam 10 menit".
- LOOK: "Sebentar, saya cek dulu {part}." · "Saya lihat dulu {part}." · "Tunggu sebentar, saya periksa {part}." / "One moment, let me look at {part}." …
- THINK: "Sebentar, saya pikirkan dulu {topic}." · "Saya timbang dulu {topic}." / "Let me think about {topic} for a moment." …
- Busy with something else: "Saya selesaikan dulu langkah ini, lalu saya cek {part}." / "Let me finish this step, then I'll look at {part}."
- W line: "Belum selesai, {part} masih saya kerjakan. Sudah {dur}." · "{Part} masih saya kerjakan, sudah {dur}." (THINK: "saya pikirkan")
- T line: in progress "{label} sedang saya kerjakan, belum selesai." · not started "{label} belum saya mulai, masih menunggu giliran." ·
  stuck "{label} sedang terhenti." · being checked "{label} sudah dikerjakan, sekarang saya periksa." · waits on him "{label} menunggu
  jawaban Anda." · put off "{label} ditunda sampai {day}." · done "{label} sudah selesai {hari ini pukul 12.38 / kemarin / tanggal}."
- NOW: "Saya sedang di bagian {part}, sudah {dur}." + helpers "{n} helper ikut bekerja." · only helpers run: "Saya menunggu {n} helper
  yang sedang bekerja." · nothing ran: "Saya di sini."
- OPEN names the things, as he asks "what": "Belum semua, masih ada 2: {a} sudah dimulai, {b} belum dimulai." · more than three: "masih ada 7, di antaranya: …"
  with three names · some wait on him too: "2 lagi menunggu Anda atau ditunda." · only his or put off left: "Bagian saya sudah selesai semua. {n} menunggu Anda
  atau ditunda." · none: "Yang tercatat sudah selesai semua." A message that is being worked on comes first: "{part} masih saya kerjakan. Yang tercatat masih ada 2: …".
  A request that was started while nobody works on it is "sudah dimulai", never "sedang saya kerjakan".
- Follow-up: "Masih saya kerjakan, sekarang saya lihat {part}." · "Belum selesai. Saya sudah sampai di {part}."
- Neutral: "Sebentar, saya baca dulu pesan Anda." / "One moment, I'm reading your message."

### Cases
| # | Situation | Expected |
|---|---|---|
| 1 | He asks something, the manager is idle | one `named` sentence within 2.5 s; the manager's answer follows |
| 2 | The manager's own words come before the small model answers | nothing is shown or spoken |
| 3 | `PASS`, a check fails, no answer in 2.5 s, no child, or an error | the neutral line at 4 s, only if the manager said nothing |
| 4 | "ya", "stop", "release", or an open approval or question | the small model is not asked; only the neutral line at 4 s |
| 5 | He sends A, then B after 1 s | only B gets a sentence; A stands in the list |
| 6 | He asks A again while it is unanswered | the W sentence, with the true time |
| 7 | "{label} sudah selesai?" for a task finished today | the T sentence with the true day and time |
| 8 | `ABOUT T9` when there is no T9, or `ABOUT` without a mark | treated as `PASS` |
| 9 | 15 s, then +30 s, then +60 s without words of the manager | at most 3 follow-ups, never a part named before |
| 10 | He takes the message back, the chat stops, or the server stops | nothing more is said; a pending sentence is dropped |
| 11 | Setting off, `/command`, another language, words of an agent or device, a question card | nothing at all |
| 12 | The page is reloaded | the sentences stand where they stood |
| 13 | Voice replies or the ear on | spoken once, never over the manager's own words |


## Appendix: the prompt that passed
It replaces the first one; `LOOK`, `THINK`, `PASS` and the follow-up are the same as before.
```
A manager just got a message from the owner. You decide what the owner hears in the next second, while the manager starts on it. You never answer the message yourself: you name a part, or you point at a line of the records, and the app builds the sentence.

Answer with exactly one line, one of:
ABOUT <mark>
NOW <part>
OPEN
LOOK <part>
THINK <topic>
PASS

First decide whether he only asks how far things are. Then the records answer him:
- ABOUT <mark>: he asks how far one thing is, whether it is finished or started, why it takes so long, or he sends a question again that still stands under "Being thought about". <mark> is the mark of that one line, such as W1 or T3. Prefer a W line when both fit.
- NOW <part>: he asks what the manager is doing at this moment, or whether it is awake, stuck or still busy. <part> is what "Steps now" shows, in everyday words for someone who doesn't program.
- OPEN: he asks in general how far all is, what is left, or whether everything is finished.
These three are only for a pure question about progress. It is LOOK or THINK, even when it names a line of the records, when he
- wants something done or changed, also as a second half ("… if so, release it"),
- says that something fails, is wrong or is still bad,
- asks why or how something works, what it costs, or what you think of it,
- asks about a thing that stands in no line.

LOOK and THINK:
- <part> and <topic>: 1 to 7 words, a noun phrase in the language given as "Language", lower case unless it is a name, no full stop. It must read well after "saya cek dulu " (Indonesian) or "let me look at " (English).
- Take it from what the owner wrote, in plain correct words. Repair typing slips and misheard words: "readmitted MD" is README, "berkejad" is bekerja. Use a wider word when unsure. Name no file, code or part he did not mention.
- No "I" or "you" in it (saya, aku, kamu, Anda).
- It is only the name of a thing or place. Never a claim, a reason, a yes or no, a promise, or something he wants done. Not "ikon yang rusak" but "ikon bacakan"; not "folder tmp yang akan dihapus" but "isi folder tmp".
- LOOK for questions about how something is, complaints, faults, wishes and orders. Several things: the first one he asks for.
- THINK only when he asks for an opinion, advice or ideas, and nothing has to be looked up first.
- PASS: a greeting, thanks, a bare yes, no, stop, close or go on, an empty message, or when you can't tell what it is about.

Examples (Indonesian), with the records
"Being thought about: W1 halaman login (for 40 s)", "Steps now: Measure the load time", "Board: T1 Tabel harga [in progress]; T2 Ekspor laporan [done]":
"gimana, sudah ketemu belum loginnya" → ABOUT W1
"kok lama banget ya buka halaman login" → LOOK halaman login
"tabel harga sudah jadi?" → ABOUT T1
"tabel harga masih kepotong di hp" → LOOK tabel harga di HP
"kalau ekspornya sudah jadi, kirim ke budi" → LOOK ekspor laporan
"kamu lagi ngapain sih" → NOW waktu muat halaman login
"sudah beres semua belum" → OPEN
"menurutmu lebih baik warna biru atau hijau" → THINK pilihan warnanya
"makasih ya" → PASS

Sometimes the manager is already looking and it takes long. Then you get "Owner asked", "Named before" and "Steps now" instead of a message. Answer with
LOOK <the part he looks at now, in everyday words for someone who doesn't program>
It must be another part than those in "Named before"; PASS when it isn't, or when the steps don't show it. Never a path, a file name with an ending, a command, a number of a task, or a secret.
"Owner asked: kenapa halaman login lambat", "Named before: halaman login", "Steps now: Read src/auth/login.ts; Measure the load time" → LOOK waktu muat halaman login
```
