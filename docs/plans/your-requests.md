# "Your requests": the journey of everything the owner asked for (T-1275)

The owner's words (2026-12-24): "tambahkan kartu widget yang isinya seperti panel task itu namun ini dengan data lebih lengkap, ada progres ada keputusan seperti ditunda atau lainnya statusnya, lalu bisa ditanyakan, dilanjutkan atau di keep … defaultnya grouping pertanggal jadi aku tahu perjalanan perintah atau task yang aku berikan … saat ini task yang aku berikan hampir tidak bermakna, tidak ada task dan judul yang otomatis terbentuk … kebanyakan semuanya menguap begitu saja, hanya agent yang tahu ketika aku tanyakan namun ini bisa menyalahi prinsip keterbukaan".

## What is wrong today

Nothing is lost, but he cannot see it. On 2026-12-24 `tasks.db` held 176 requests of his (167 done) and 418 of his messages, each request with an append-only history. What he sees:

- The panel above the chat lists live requests only (6 at most). A finished one disappears.
- The "Tasks" widget mixes his requests with the team's technical steps, has no dates and does not show his words.
- 141 messages were filed as "question". They show nowhere, although some led to a decision.
- A closing reason is written for the team ("tsc clean, installed build …"), not for him.
- A decision (put off, dropped, kept for later) is a bare status without who, why and until when.
- Many titles are in English, his language is Indonesian.

## What he gets

One widget in the Overview column, **"Your requests" / "Permintaan Anda"**, with the usual Expand button for the full view. It exists beside the "Tasks" widget; whether that one may go is his choice later.

**Grouped by date** (the day he asked, his time zone), newest first. A day header says how the day went: "Today · 9 requests · 6 done · 2 running · 1 put off". Older days load as he scrolls. Requests of earlier days that are still open are never buried: one line on top, "4 still open from earlier days", opens them. Other groupings: by state, by topic. A search field in the expanded view.

**A row**: short name, state (word and colour), progress ("4 of 7"), and one plain line on the last thing that happened and when.

**Details, directly under the row**, in this order:
1. *You asked*: his own words, all messages that were added to it, with their pictures and time. A link goes to that place in the chat.
2. *Decision*: what was decided, by whom, why, until when. "Put off by you until Monday". "parrot chose …".
3. *Progress*: the steps with their state and who does them.
4. *Result*: one plain sentence in his language on what he can now do, and how sure it is (checked by the manager, or not double-checked).
5. *Journey*: the dated story from asked to finished, in plain words, without branch names, hashes or tool ids.
6. Cost, when known.

**Actions**, each one click with Undo, each kept as a decision in the journey:

| Button | Shown when | Effect |
|---|---|---|
| Ask / Tanya | always | the pointing from T-1271 in the message box |
| Continue / Lanjutkan | put off, kept, stopped, waiting its turn | the manager is woken and goes on with it |
| Put off / Tunda | open | tomorrow, next week, a date; it comes back by itself that day |
| Keep / Simpan dulu | open | no date; nobody works on it, it is not forgotten and never closed by a sweep |
| Do first / Dahulukan | waiting its turn, running | priority; it goes on top |
| Drop / Batalkan | open | cancelled |
| Not right yet / Belum beres | done, to check | open again; the message box opens for what is missing |

A row shows the two that fit its state best and a menu for the rest.

**Questions and talks** are not requests, but they do not vanish either: each day has one closed line, "5 questions and talks", that lists them with a link to the answer.

## Behind it: a request can't evaporate any more

- Every message of his is on the list at once, before any agent has filed it: his first words as the name, state "just received". Filing gives it the real name.
- A message that nobody filed when the turn ends is filed by the app itself, not left out.
- Titles, short names and results are written in his language. The filing and closing tools say so and refuse a title that is only his cut-off sentence.
- Closing needs a result sentence for him, apart from the evidence for the team.
- A manager's own decision about a request (chosen way, put off, split, merged) is written to its journey.
- Old requests keep their data. Their English titles get an Indonesian name once, with the cheapest model; the original stays visible in the details.

## Rules

- Never an order: a click changes the state of the request. It never allows push, deploy or release.
- No model tokens for showing the list. Privacy mode masks paths and names as elsewhere.
- Works on the phone (rows, details and actions at 360 px, touch 44 px), read-only devices see all and change nothing.
- An older host or dashboard keeps working (absent fields are left out).

## Stages

1. The widget, reading only: days, states, details, journey, questions line.
2. The actions with Undo, and decisions as part of the journey; "put off" comes back by itself.
3. Nothing evaporates: list at once, app files what nobody filed, result sentence, names in his language, old names.

Each stage is installed by itself, so he can use it and correct the course.
