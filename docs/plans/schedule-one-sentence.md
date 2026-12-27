# A schedule from one sentence (T-1982)

The owner types "every morning find the 5 newest AI news and send them to my Telegram". The app reads it, shows what it
understood on one card, checks that it can really be done, and runs it. He chooses nothing he did not want to choose.
He approved this shape on 2026-12-27.

## What he sees

One text box, three example chips. After he stops with Enter (or the arrow button) the card appears under it, in 5 to 10 s:

```
[ setiap pagi cari 5 berita terbaru tentang AI lalu kirim ke telegram     ↑ ]

  5 berita AI terbaru                                            (title, tap to rename)
  ◷ Setiap hari 07.00     ⌂ Central     ➤ ke Telegram Anda         (each one a chip; tap to change)
  ✓ Bisa mencari di internet   ✓ Telegram terhubung
  Berjalan sampai Anda menghentikannya.
                                             [Coba sekarang]  [Simpan]
  Atur rinci
```

- **Coba sekarang** runs it once for real, shows "Sedang mencari… 24 dtk", then the text exactly as it was sent. After
  that the card has [Simpan] and [Buang].
- **Something is missing** (Telegram not linked, not signed in to Claude, folder gone): the line turns to
  "Telegram belum terhubung [Hubungkan]", and Simpan still works: it is kept as a draft that turns itself on, and says so, once
  the missing thing is there.
- **It can't be done** (WhatsApp, buying something): one sentence why, and the nearest thing that does work as one tap
  ("Kirim ke Telegram saja"). Nothing is saved.
- **Atur rinci** opens today's form in the same sheet with his sentence as the brief. Nothing of it is removed.
- Reading fails (no connection): his sentence stays, one line says so, [Coba lagi] and Atur rinci.

The same sentence works when he says it to Central or any manager.

## The job

New `JobType` `"ask"`. `brief` holds **his sentence, unchanged**; only these are read from it:

| Field | Meaning |
|---|---|
| `title` | 3 to 60 characters, his language |
| `schedule` | `at` + `days`, or `every`; new: `more: ["17:00"]` (other times on the same days, max 5), `monthDay: 1..31` (clamped to the month's last day), `on: "YYYY-MM-DD"` (once) |
| `deliver` | `"telegram"` or `"app"` (default: telegram when linked, else app) |
| `needs` | subset of `web`, `project`, `app` |
| `project` | a known project's folder, or `""` = Central |
| `draft` | absent = running for real. `{ missing: ("claude"\|"telegram"\|"project")[], saved: boolean }`; `saved: false` = tried but not saved, `saved: true` = saved and waits for `missing` |

- `status` of a draft is `paused`, `pauseReason: "draft"`.
- Endless: an ask job never expires and has no run limit (`isEndless(job)`). `expiresAt`/`caps.maxRuns` are still stored so old
  readers don't break, but nothing acts on them and no screen shows them. A one-time job is done after its run.
- What protects him instead: `caps.usdPerDay` (1), `caps.failPause` (3), `caps.maxRuntimeMin` (10 light, 30 otherwise).
- Missed while the computer was off: an ask job up to 12 h late runs once at the next start (a one-time job however late).
- A run's full answer (max 4000 characters, masked) is kept in its own file beside the ledger, the last 30 per job; the run
  row gets `answer: true` and, when sent, `sent: "queued" | "off" | "refused"`.

## Two ways to run it

1. **Light run**, when `needs` has only `web` or nothing: one isolated `claude -p` with only WebSearch and WebFetch, no MCP
   server, no settings, no project folder. Answer schema `{ ok, answer, reason }`. Tried: 5 real news with links in 54 s, about
   $0.22 with sonnet; haiku was poor. Text from the web can reach nothing: there is no other tool and no private data in it.
2. **Session run**, when it needs a project or the app's data: today's unattended manager session, in the project (or
   Central's folder), told to do the sentence itself and to return the whole answer with `job_report`.

Both prompts: the owner's sentence, today's date and time zone, his language, "the app does the timing and the sending; do not
mention either", plain text that reads well in Telegram, links when from the web, never invent: `ok: false` with a reason.

## Work

**A. Core** (first; the others build on its types). `src/jobs/*`, `src/server/jobs.types.ts`, `src/commands/job.format.ts`.
**B. Running and sending.** `src/host/job.light.ts` (new), `job.tick.ts`, `job.runner.ts`, `src/mcp/mcp.jobs.ts` (`job_report` takes `answer`).
**C. Reading and checking.** `src/jobs/job.read.ts` (new), `src/server/job.ready.ts` (new), `src/server/jobs.api.ts`.
**D. The card.** `src/web/components/job.ask*.tsx` (new), `job.form.tsx`, the job row, detail and widgets.
**E. Said in a chat or a terminal.** MCP `job_add`, CLI `jobs ask "<sentence>"`, guide, ops catalog. After B and C.

Shared contract (A writes the types, C the routes):

```
POST /api/jobs/read { text }            -> { reading: AskReading, checks: AskCheck[] }
POST /api/jobs { type: "ask", brief, title, schedule, deliver, needs, project, trial?: true } -> { job }
     trial: saved: false, runs once now
POST /api/jobs/:id/save                 -> { job }      a tried draft becomes a real one
GET  /api/jobs/:id/runs                 -> as today, plus `text` on runs with an answer
AskReading = { title, schedule, deliver, needs, project, note? } | { cannot: { what, nearest? } }
AskCheck   = { need: "claude" | "web" | "telegram" | "project", ok: boolean, name?: string }
```

`note`: what had to be adjusted ("the shortest gap is 15 minutes"). `nearest`: a whole new sentence, read again on tap.

## Part D in detail

Two steps, one after the other: **D1** the box, the card and saving (points 1–5, 7, 8, 9); **D2** trying it, changing a saved
one, the empty page and the Overview's suggestion (points 6, 10, 11, 12). The list, history and detail page are a third piece.

1. **One door.** `JobSheet` keeps its name and props, so its callers need no change. Inside it chooses: `editing` of an older
   type, or `initial` with an `agent` or `type` "loop"/"telegram" → today's form; everything else → the ask view
   (`initial.brief` = the sentence in the box). "Set the details" / "Atur rinci" swaps to today's form in the same sheet, with
   the sentence as its brief; for a new job that form has one quiet link back, "Write one sentence instead" / "Tulis satu
   kalimat saja".
2. **The box.** A textarea that grows; Enter reads, Shift+Enter is a new line, an arrow button inside. The sentence is kept for
   the tab like today's draft. Three example chips under an empty box (his news example; a plain reminder; one about his
   projects); a tap fills it and reads it. While reading: the shared working mark and "Membaca kalimat Anda…", the box stays
   editable. A changed sentence makes the old card pale, with "Baca lagi". An answer to an older sentence is dropped.
3. **The card.** Title (tap to rename) and three chips with icons: when (`CalendarClock`, "Setiap hari 07.00"), where it runs
   (`FolderGit2` + project, or Central with its mark), where it goes (`Send` "ke Telegram Anda" / `MonitorSmartphone` "di
   aplikasi ini"). Each opens a small popover. When: every day / working days / chosen days / a date each month / once / every …
   (15 minutes at least), and the time with "+ jam lain" up to 5. Changing a chip never reads the sentence again.
4. **Checks**, one line each with icon and tone. Ok: `CircleCheck`, muted text ("Bisa mencari di internet", "Telegram
   terhubung", "Proyek X ada"); `claude` ok is not shown. Missing: "Telegram belum terhubung [Hubungkan]", "Claude belum masuk
   [Masuk]", "Proyek X tidak ditemukan [Pilih proyek]". The buttons go where the app already sends him for that. Then one muted
   line: "Berjalan sampai Anda menghentikannya." / "Berjalan sekali, lalu selesai." / "Disimpan sebagai draf, lalu menyala
   sendiri begitu semuanya siap." The reading's `note` has its own line.
5. **`POST /api/jobs/check { deliver, needs, project }` → `{ checks }`** with `checksOf`: no model, nothing saved. Asked after a
   chip change, and when the window gets the focus again while something is missing, so linking Telegram is noticed by itself.
6. **Coba sekarang.** `POST /api/jobs` with `trial: true`; again: `POST /:id/run`, after a change `PATCH` first. The card shows
   "Sedang mengerjakan… 24 dtk" (counting), reading `GET /:id/runs?limit=1` every 2 s; then the whole answer in a scrolling box
   with working links, and "Terkirim ke Telegram Anda" or why not. Failed: the reason, and the button again. Closing the sheet
   loses nothing: the tried job waits in the list as "Belum disimpan". Then the buttons are Simpan and Buang (`DELETE`).
7. **Simpan.** Without a trial `POST`; with one `PATCH` what changed, then `POST /:id/save`. The toast: "Tersimpan. Berjalan
   besok 07.00." or, for a draft, what it waits for. Pressed twice: one request.
8. **Can't be done.** `what`, and `nearest` as one button with that sentence; a tap fills the box and reads it. No Simpan.
9. **Reading fails.** The sentence stays, the reason in plain words, "Coba lagi" and "Atur rinci".
10. **Changing a saved one**: the ask view filled from the job, button "Simpan perubahan" (`PATCH`); a changed sentence is read
    again first.
11. **The empty Schedule page** has the box and the examples itself; reading opens the sheet. One line of explanation, no agent
    words, no cron.
12. **The Overview's suggestion** opens the card already filled from his habit (title, days, time, project), without a reading.

A read-only dashboard shows no box. On a phone chips wrap, buttons are 44 px high, nothing scrolls sideways.

## Done when

- The owner's own sentence, typed in the demo and on this machine, gives the card, a real sample in Telegram and a saved job.
- WhatsApp, "every 5 minutes", "tomorrow at 9", "every 1st of the month", "morning and evening", a project's name, Telegram not
  linked, and a sentence that is no schedule each show the right card.
- Old jobs keep running and editing exactly as before.
