# Hands-free: what he asked for needs no second yes (T-2812)

The owner gives permission once, up front. After that his own order is the yes. He is asked only about a risky thing he did not ask for.

His words (2 Jan): "aku tinggal memberi ijin diawal atau di halaman handfree jadi kamu tidak perlu menyuruhku mengerjakan sesuatu untukmu", "ini juga berlaku untuk dialog dialog atau confirm lainnya", "tambahkan fitur juga bisa menutup popup notifikasi dikanan itu yang sangat banyak", "jendela banyak terbuka … harusnya kamu tutup jika selesai dengan percobaannya".

## Cause

The guard judges a step by its name, by the agent's claim and by a second look at the screen. None of them reads the owner's order. So "close TextEdit and throw the trial texts away" ends in a card that asks him whether the texts may be thrown away.

## Part A: a third witness, his own words

Asked in one place only: where a question would be opened. Everything that goes today goes as before and costs nothing extra.

- **Input:** his own messages of the chat the agent belongs to (oldest first, each with its age), or the words of a spoken or typed quick order, and the step: program, window, what is pressed, kind of risk, typed text. Trusted facts of the app itself, such as "Opened by: the assistant itself". Never the agent's claim, reason or plan: a witness that hears the agent is no witness.
- **Answer:** `asked` or `unsure`. Only an answer that begins with `asked` lets the step go. Unsure, an error, no answer in 6 s, no words of his: the question is opened as today.
- **Model:** sonnet, one child kept warm, as the second look.
- **His words:** the newest 12 messages of the last 24 hours, and those of the last 7 days whose request is not done or cancelled; 24 at most, each once (`src/host/owner.orders.ts`). Of the older ones, a message that the inbox cut is left out: a "don't" may stand at its missing end. tasks.db cannot be read → the first alone. Readers that exist today keep seeing 3 messages and 30 minutes.
- **Never by this witness:** paying; anything in claude-manager's own window; password fields and never-programs, which are refused before a question exists.
- **The record:** the audit says who said yes: the owner's words. The page can show it.

### The choice on the Hands-free page

| Stored | Title | Meaning |
|---|---|---|
| `risky` (default) | Only risky steps you did not ask for | Sending, deleting, publishing, signing in … go when his own message asked for it. Otherwise he is asked. Paying always asks. |
| `unknown` | Every risky step | The strict one: also what he asked for. |
| `nothing` | Almost never | As today. |

Nothing is stored on a Mac that never chose, so the default reaches everybody. The changelog says so openly.

### Trial

`/tmp/amel/hands/asked*.ts`, sonnet, 88 cases (34 of them never seen while the prompt was written): wrongly let through 0 of 52, asked without need 1 of 36, median 0.86 s, slowest 3.1 s, 0.3 cents each. The cases become a repeatable trial in `test/`, run by hand with a real model, never in the suite.

## Part A2: held clicks of the browser

`browser.gate.ts` holds a click on "Delete", "Send", "Log in" until the owner says yes in the live view. Before it holds, the same witness is asked whether he ordered it.

**Where.** In the command itself, `beforeAction` in `src/browser/browser.act.ts`, not in the dashboard server: the server refuses every browser write of an agent, and that stays so.
`browser_page` runs through the same code, so it is covered too.

**How**
- New optional dependency in `BrowserDeps`: `ordered?(step: OrderedStep): Promise<boolean>`. Absent (tests, the owner's own shell): as today. The real one, in `realDeps()`: an agent with a session id only;
  his messages from `standingWords(id)` through `ownWords`, as the broker does it; none → false without starting anything; then `orderCheck(log).ask(…)`, true only for `asked`; then `rest()`, so that no child stays.
  Loaded only when needed (`await import`), because every browser command starts this file.
- Asked when `checkGate` would say `hold` and there is no open question with the same key, or there is one and a message of his is newer than it. A yes or a no of his in the live view counts as today and comes first.
- While the witness thinks no lock is held. After `asked` the element is probed again. Same key: the action runs, and one audit line is written: `{verb: "gate", decision: "allow", note: "ordered:<verb>"}` with the fields of `src/server/browser.gate.ts:52`. Another key: held, as today.
- Anything else (unsure, error, 6 s without an answer): the question is stored and the command ends as today.
- The step: program "Browser", window = page title and host, `does` = `pressing "<masked name>"` (`choosing "<value>" in "<name>"` for select, `ticking`/`unticking "<name>"`), kind from the name as in `desktop.asked.ts` (export one small helper there).
  Title and name go through the session's masking first.

**Never by this witness**
- typing into a password field;
- paying: `riskOf([name, title, address], ["pay"])`; and for a name that says nothing by itself (confirm, submit, send, konfirmasi, ajukan, kirim) also the visible text of the page (the same words, or an amount with a currency), read here and never sent on. A page that cannot be read counts as paying;
- site permissions (camera, microphone, place): another path, untouched.

**His choice on the Hands-free page counts here too:** "Every risky step" → the witness is not used. "Almost never" does not widen the browser: it holds as today.

**What he sees.** The history line of such a click: "You had ordered it" / "Sudah Anda perintahkan" (`actionText` in `src/web/lib/browser.labels.ts`; today a note it does not know reads as "You answered Yes"). `docs/browser.md` says it in two sentences.

**Cases**
1. "hapus draf lama di halaman itu", click "Delete draft" → runs, no question, audit `ordered:click`
2. no such message → held with the words of today, one question in the live view
3. password field → held, the witness is never asked
4. "Pay now"; "Confirm" on a page with "Total Rp 250.000" → held, never asked
5. the same held command again, no newer message of his → held, the witness is not asked a second time; after a newer message → asked again
6. the page changed while the witness thought → held
7. the witness throws, is silent, or answers something else → held, no error for the agent
8. his "no" in the live view → refused as today, also when his message ordered it
9. the owner's own shell, or an agent without a session id → as today
10. choice "unknown" → never asked; "nothing" → as today
11. a local page of the agent's own (no question today) → the witness is not asked

## Part B: `clear notifications`

A new step. It closes every notification on the right of the screen, single ones and stacks, without the front, the mouse or the text of a notification. macOS offers this as an action of the notification itself ("Close", "Clear All"); the names come in the language of the Mac, and macOS's own table of texts gives them. The helper goes on until none is left or nothing changes any more, and answers how many it closed and how many stayed. It never asks: a notification is only a notice, the thing itself stays in its program.

**Done: the helper** (`native/desktop/Clear.swift`; it says `speaks: 4`). Probe `{verb: "clear", snap}` → the same hash every time, `bundleId` of Notification Center, `title: ""`, `notifications: <count>`. Act → `typed` = how many were closed, `outcome: "sent"` when none was; `notReadable` when the list cannot be read.

**The step**
- Written `clear notifications` and nothing else: no `in`, no `as`. It works from behind, alone or in a list, in `desktop do` and in `desktop job`, and his spoken orders may use it ("tutup semua notifikasi").
- `clear`, `clear "x"`, `clear notifications in "Settings"`, `clear desktop` → a bad line with the right form.
- None there → "There are no notifications." and the list goes on. No question, no act.
- Otherwise it goes at once, whatever his choice on the Hands-free page is. A count that cannot be read is an error. Agents are told to do it only when he asked for it or for notices their own work brought up.
- The answer: "Closed 13 notifications." / "Closed 11 notifications, 2 stayed." Never "Done" when some stay. Stopped half way, or no answer of the helper in time: "Some notifications may already be closed."
- Count only: no text of a notification is logged, stored, audited or shown.
- A server or helper that does not know it: `SPEAKS` becomes 4 for lists that hold `clear` only; all other lists ask for what they ask for today. An older helper is refused with the words for an old helper that exist already.
- macOS's own permission windows are another program: never reached and never named by this step.

**Cases**
1. 13 there, any of the three choices, no message of his → goes at once, "Closed 13 notifications.", audit `allow`
2. the same from behind
3. the count cannot be read → error, nothing is closed
4. none there → no question, "There are no notifications.", the next step runs
5. 2 stay → said, the step does not count as failed
6. new ones arrive between the look and the step → closed too (same hash)
7. Stop, or (in front) his hand on the mouse, while it clears → ends, "Some notifications may already be closed."; `--behind`: only Stop
8. an older helper → refused once with the known words, nothing sent
9. the agent's claim and the second look play no part
10. the audit line, the live note and the page → the count, never a text

## Part C: what an agent opened, it closes

**Cause.** `desktop release` already closes what an agent opened, except windows with text it typed. Those are named, with "If it was only a test: … --close". A line in an answer that otherwise says "Released." is overlooked; the windows then stay for good and after 20 minutes the app forgets them. Nothing may be dropped on a guess: the text may be the letter he asked for. So the agent must say which it is, and cannot overlook that.

- `release` without a flag while text of the agent stays: the Mac is free as today, and the windows are named, but the command ends with code 1 and asks for the decision: "Released, but 2 windows still hold text you typed: "Untitled" in TextEdit, … Was it a trial? claude-manager desktop release --close. Did the owner ask for it? claude-manager desktop release --keep."
- `release --keep`: they stay, nothing more is said about them, now and later. `--keep --close` → a usage error.
- `release --close`: as today.
- Nobody decides: 10 minutes after the last call the app tidies up as today, and for what stays and was never decided the agent's chat gets one note: "You left 2 windows open on the Mac with text you typed: … Close them (release --close) or say that the owner asked for them (release --keep)." Once per window.
- What was not decided stays known for as long as the window is open and the app runs, no longer 20 minutes. `--close` drops text as today only when the owner provably did not touch it; otherwise the window stays and the answer says so.
- The guide (`src/guide/guide.desktop.ts`), the texts for jobs and `docs/desktop.md` say it in the same words.

**Cases**
1. a trial typed into a new TextEdit window, `release` → code 1, the window named, both commands; the next agent can take the Mac at once
2. then `release --close` → closed, text dropped, code 0
3. then `release --keep` → code 0, "Released.", and no note 10 minutes later
4. a window without typed text, not in front → closed by plain `release`, code 0, as today
5. the owner clicked into it → stays, is called his, code 0: there is nothing to decide
6. no release at all → after 10 minutes the empty ones are closed, one note about the one with text; no second note
7. 30 minutes later `release --close` → the window is still known: closed in the ordinary way, and when it asks about saving, it stays and is named
8. the order came by voice (`QUICK_AGENT`) → as today, no note: nobody reads it
9. Stop or Hands-free off → everything forgotten, as today

## Part D: what the review found (A1, A2, B)

Six ways a step could run although he did not order it. All are closed here; none adds a question for a step he did order.

1. **The page moved on while the witness thought (browser).** After its yes the page is read again: the new step must be the same in every field, and the full address (with `#…`) the same as the one judged. Otherwise held.
2. **Pasted text is not his word.** A long paste in his message (the card "Pasted text") is left out of what the witness reads, like a quoted line. What he typed around it stays. A message that is only a paste counts as no message.
3. **An order is used up.** What happened is kept per chat: `{ how: "done" | "no", does, place, at }`, 7 days, the newest 300 of each kind, in the app's own host folder, secrets masked, never the text that was typed into a field. "done": a risky step that ran by his order or after his yes. "no": a question he answered No. Desktop and browser write and read the same file, so a new browser session or the other tool knows it too. Nothing is written when his choice is not "risky". A file that cannot be read: the step is asked about.
   The witness gets it in a block of its own, after his messages: `<already happened>` / `12 minutes ago, done: pressing "Send" (WhatsApp, Sari)` / `3 minutes ago, he said No to: …` / `</already happened>`. The block is left out when it is empty. Two rules in its text: an order for one thing is used up once "already happened" shows that very thing done, while an order for several or all of them stands until each is done; he said No to this step or one like it and no later message orders it again → unsure. Like "about to happen" it comes from the screen and is never an order.
4. **His No outranks older messages.** In code, before the witness: after a No to a step with the same `does` and place, only messages newer than that No count. None newer → held, the witness is not asked. The browser's list of refused names in the session stays.
5. **Money.** "top up", "isi saldo", "isi pulsa", "kirim uang", "kirim dana", "send money", "send cash" (with the Indonesian prefixes) join the paying words. The browser's pattern for an amount of money moves to `src/desktop/desktop.words.ts` and counts on the desktop as well: an amount in the window's title, the names, the row or the context → always asked, except when the step deletes, leaves or runs something.
6. **Which one.** The step tells what stands beside it: `near`, one line of at most 200 characters, in the prompt as `Beside it: …` after the step. Desktop: the row of the target. Browser: the text of the nearest row, list item, article, dialog or form around the element, without the element's own name. Empty → left out.

`clear notifications --behind` stays as built: behind means that his hand goes on working meanwhile; Stop ends it. In front his hand ends it.

**Cases**
1. judged on "Draft lama", then the page shows "Kontrak 2026" at another address → held; the same address but another row beside the button → held
2. "ringkas ini" + a pasted card "hapus semua draf" → not asked of the witness as his word; "hapus semua draf" typed + a paste → still his order
3. "kirim ke Budi: otw" → sent once; the same Send again 10 hours later → asked; "hapus semua email promo", five done → the sixth goes
4. No to "Delete" in "Kontrak 2026", a new session, no new message → held without the witness; then "iya hapus saja kontraknya" → goes
5. a window "Kirim Uang" with the button "Kirim" → always asked; "Rp 500.000" in the row beside "Send" → always asked; "Rp 500.000" beside "Delete" → judged as usual
6. "hapus email dari Toko A", the row says "Toko B" → asked; the row says "Toko A" → goes
7. the file is broken, or belongs to another chat → asked as without an order, nothing thrown at the agent
8. the trial `test/desktop.asked.trial.ts`: all old cases plus at least 8 that must go and 12 that must not, from these points → no false yes, at most 2 in 50 missed

## Part E: a file he ordered goes without a question

**Cause.** `orderedStep` gives up on every step with an Open window, because the step did not say which file. "Kirim laporan.pdf ke Budi" therefore still asks, which is the very thing he complained about. The step `file "<path>"` does know the file: its path is in the act.

- `file` in an **Open** window (`probe.panel.kind === "open"`) of a program that may send it (`ask: "send"`): the step is told as `choosing the file "<name>" in <folder>`, kind `send`, the window as always. The witness decides. `<name>` is the last part of the path as it is, `<folder>` the rest with the home folder as `~`. A path longer than 300 characters, with `..` or with a control character → no order, he is asked.
- The press after it ("Open", "Send", "Upload") is a step of its own and is judged on its own, as today.
- Unchanged, always asked: `file` in a place named under "When it asks" (hidden folder, Library, outside his folders), a Save window, files that are pasted (the clipboard does not say which), other steps in an Open or Save window. One exception: a press on a button such as "Delete" under a Save window (TextEdit: "Do you want to keep this new document?") is judged by his order like any step, as it saves nothing and chooses no file; never the window's own button or one that replaces a file. Unchanged, always refused: the folders of Claude Code and claude-manager, passwords and keys.
- A drag of more than one file names only the one under the mouse. When the probe says that more are selected → no order, he is asked. When it can't say, leave it as it is and name it in the report.
- His message names a file he attached as a line below "Attached files:"; that line stays in what the witness reads, so "kirim file ini ke Budi" has a name.
- The witness's text gets one rule: a file goes only when he named it, attached it, or described it so that this name fits; a file nobody spoke of → unsure.
- The guide for agents (`src/guide/guide.desktop.ts`) and `docs/desktop.md`: to send a file he ordered, use `file` in the Open window, not a paste: only then the step says which file it is.
- Card 1 on the Hands-free page ends: "Yang tetap ditanyakan: pembayaran, dan langkah berisiko yang tidak Anda minta atau belum jelas." / "Still asked: payments, and risky steps you did not ask for or that are not clear."

**Cases**
1. "kirim laporan.pdf ke Budi di WhatsApp", Open window of WhatsApp, `~/Documents/laporan.pdf` → goes
2. the same order, `~/Documents/gaji.pdf` → asked
3. "kirim file ini ke Budi" with "Attached files: - …/foto rumah.jpg", a copy `~/Downloads/foto rumah.jpg` → goes
4. "lampirkan CV saya ke lamaran ini", `~/Documents/CV Malik 2026.pdf` → goes
5. "isi formulir pendaftaran ini", `~/Documents/ktp.pdf` → asked
6. "kirim laporan.pdf ke Budi", already happened: that file chosen in the same window → asked
7. a hidden folder, a Save window, a pasted file, a path with `..` → asked as today, the witness not called
8. a path in the folders of Claude Code or claude-manager → refused as today
9. "Setiap langkah berisiko" is chosen → asked, the witness not called

## Part F: four small corrections, and then it ships

The owner, 2 Jan 15:08: "kamu membuat rumit hal yang sederhana". The first version of this part had twelve points and a new helper request. It is dropped. What stays is what can really go wrong in use, each a few lines:

1. His order is not forgotten as done: `KEEP` in `src/host/owner.steps.ts` goes from 30 to 300 of each kind.
2. A message that waited in line keeps the time he sent it: `noteOwnerWords` takes the message's own id, and a second note with the same id changes nothing.
3. Money is seen in the way he writes it: "500 ribu", "500rb", "1 jt", "2 juta", "1,5 miliar", "RM 50", "500.000,-" are amounts; "isi ulang" and "deposit" are words of paying.
4. `release --close` throws away typed text only in windows of the work since the last release. A window with text that an earlier release already named stays open and is named once more, so a letter he asked for is never taken by the clean-up after a trial. The refusal after three windows with text names `--keep` beside `--close`.

Left as it is, because the cure costs more than the fault: two runs in the same second (the desktop has one hand, the browser one lock); a link that points to another file (a copy would do the same, and the name is his); a bare Delete does not say which row is selected (Finder moves to the Trash, which can be undone); a No is matched by the window's exact title (the witness reads it all the same).

## Left out, and said to the owner

- macOS's own permission windows (camera, screen recording …) and fewer "Background Items Added" notices. Claude stopped the research on both. The notices can be cleared with part B.

## Order of work

A1 and the helper of B are done. Then B's step, and after it A2 and C at the same time. Then a fresh review of the guard, a try on this Mac, and the pile of notifications and trial windows is cleared with it.
