Root is `/Users/bip/Projects/claude-manager`. Shorthand: `c/` = src/web/components, `l/` = src/web/lib, `p/` = src/web/pages.

# Round 2: daily pages that judge and help (T-1662)

**Recommendation.** Put one rule-based sentence at the top of each daily page, or on each row, with the one button that settles it. The sentences are pure functions over data the dashboard already has. Everything uses existing reads except giving an existing task to a manager. No such call exists today, so one host verb is needed, with no database change.

**Start condition.** Round 1 tasks D and E must be committed first. Round 2 uses `VerdictLine` and `AdviceRow` from docs/plans/ux-shared-parts-t1662.md:73-85. Neither file was in the tree when I checked.

**Assumptions**
- `VerdictLine` takes `{level: good|warn|bad|unknown, title, line, action?}`.
- Costs are estimates. "Over" is said only when a limit is really set (`l/budget.model.ts:39-41`).

**Rules for every page**
- The first matching rule wins.
- Unknown is said as unknown, never as calm.
- Read-only keeps every sentence and drops the write buttons.
- Privacy mode passes all task, prompt and reason text through `taskText(text, hidePaths)` (`l/workspace.team.ts`).
- Buttons are 44 px on phone with visible focus. Any motion respects reduced motion.

---

## 1. Central

**Now.** The left rail lists Needs you, Projects, Handoffs and News even when all are empty (`c/central.side.tsx:37-71`). The dock on the same page has its own verdict (`c/workspace.dock.tsx:164`), so "All clear" appears twice.

**Will say.** One "Today" block on top of the rail, then only the sections that have content. The chat stays in the middle, unchanged.

```
1440                                                   390
+ Today ------------------+  chat          | dock      [3 things wait for you · 2 more  >]
| 3 things wait for you   |                | (no 2nd   chat
|   [Open]                |                |  headline)
| acme-web is stuck       |                |           [message box]
|   [Open its chat]       |                |
| 4 done since you left   |                |           The line opens the rail drawer.
|   [See them]            |                |           Nothing to say = no line.
+ Needs you (rows)        |                |
+ Projects (if any)       | [message box]  |
```

**Rules** (`todayItems`; show at most 3, then "N more", which expands in place)

| # | When | English | Indonesian | Button |
|---|---|---|---|---|
| 1 | `useNeeds().count > 0` | 3 things wait for you | 3 hal menunggu Anda | Open: scrolls to the list |
| 2 | a project's `projectState` is stuck | acme-web is stuck | acme-web macet | Open its chat |
| 3 | limit set and reached, or paused by budget | Today's limit is reached: about $15.20 of $15.00 | Batas hari ini tercapai: sekitar $15.20 dari $15.00 | Open budget |
| 4 | `useDueCount > 0` | 2 reminders are due | 2 pengingat sudah waktunya | Open reminders |
| 5 | `since.finished.count > 0` and not seen | 4 done since you left | 4 selesai sejak Anda pergi | See them |
| 6 | none of the above, needs known, managers at work | Nothing needs you. 3 managers at work. | Tidak ada yang perlu Anda. 3 manager bekerja. | none |
| 7 | none of the above, needs known, no work | Nothing needs you. | Tidak ada yang perlu Anda. | none |

**States**
- **Loading:** "Checking…" / "Memeriksa…".
- **Needs read failed:** "Couldn't check what waits for you" / "Tidak bisa memeriksa apa yang menunggu Anda", with Try again. Rules 2-5 still show.
- **Another read failed:** skip that rule. The calm line then becomes "Nothing waits for you; some checks failed" / "Tidak ada yang menunggu; sebagian pemeriksaan gagal".
- **All sections empty:** one line replaces three: "Ask Central to pass work to a project." / "Minta Central meneruskan pekerjaan ke proyek."
- **Read-only:** `/api/since` is not available, so rule 5 is skipped without counting as a failure.

**Where each fact goes**

| Fact | New place |
|---|---|
| Needs rows and their answers | Same list, drawn when count > 0 |
| Closed/later foot of Needs you | Stays whenever it has content, even at count 0 |
| Projects, Handoffs, News | Same place, drawn when non-empty |
| Dock headline | Today says it. The dock headline returns when the rail is hidden or below 1024 px |
| "Since you left" dock card | Unchanged. It alone marks things as seen |

---

## 2. Managers

**Now.** The table has Manager, Division, Status, Helpers, Cost, Last activity and Source (`c/managers.list.tsx:116`). Status holds a label plus a reason that wraps to five lines beside empty cells. What the manager is working on is only in Work overview.

**Will say.** One sentence per manager in the Status cell, at most two lines, with the full text on hover and focus. The data is already on the row as `ManagerRow.board` and its `WorkView` (`src/board/board.types.ts:111-121`, `src/board/work.state.ts:12-21`).

```
1440
Manager         What is happening                                  Helpers  Cost   Last activity
Rafi  acme-web  ● Working on "Fix login", 3 of 7 done, 2 helpers    2       $1.20  1 min
Sari  shop      ● Waits for your answer since 10:42  [Answer]       —       $0.40  18 min

390 (card)
Rafi · acme-web
● Working on "Fix login", 3 of 7 done, 2 helpers
$1.20 · 1 min
```

**Rules** (`managerSentence`)

| # | When | English | Indonesian |
|---|---|---|---|
| 1 | failed, crashed, folder missing | Existing text from `reasonOf` (`l/managers.reason.ts:24`) | same source |
| 2 | waits for approval or an answer | Waits for your answer since 10:42 | Menunggu jawaban Anda sejak 10:42 |
| 3 | board is stuck or stalled | Stuck on "Export CSV", no progress for 23 min | Macet di "Export CSV", tidak ada kemajuan 23 mnt |
| 4 | working | Working on "Fix login", 3 of 7 done, 2 helpers | Mengerjakan "Fix login", 3 dari 7 selesai, 2 helper |
| 5 | paused, resuming, stopped | Existing waiting words (`l/managers.status.ts:84`) | same source |
| 6 | idle with open steps | Idle; next is "Write tests", 3 of 7 done | Menganggur; berikutnya "Tulis tes", 3 dari 7 selesai |
| 7 | finished with debt | Finished; 2 things left to settle | Selesai; 2 hal belum dibereskan |
| 8 | otherwise | Ready since 09:10 | Siap sejak 09:10 |

- Leave out any part that is missing: no step, no count, no helpers. "Since" is not said while working, because the data has none (`work.state.ts:82-84`).
- A health warning stays as a second line with its one button.
- The Answer button appears only for rule 2 and opens that manager's chat.
- Row order does not change (`l/managers.unified.ts:114-122`). Rows must not jump.
- The Division column is drawn only if at least one row has a division.

**States.** Loading, empty and error stay as they are. If a row has no board, use the existing fallback `chatState(factsOfRow(m))` (`work.state.ts:160`).

**Work overview facts**

| Fact | On Managers | Still in Work overview |
|---|---|---|
| Name, project | Manager cell | yes |
| Step, n of m done | sentence | yes |
| Stalled | sentence, rule 3 | yes |
| Debt | sentence, rule 7; otherwise in the hover text | yes, with DebtHelp (`c/work.overview.page.tsx:114`) |
| Board card | hover text | yes |
| Machine, other machines' managers | not shown | yes, only here |

Work overview keeps its tab and address because other machines are shown only there.

---

## 3. Tasks

**Now**
- New task sits only in the toolbar (`c/tasks.toolbar.tsx:95`) and is missing on `#/tasks` in the picture.
- A blocked task's drawer opens with four zero tiles, and its reason is buried in History.
- "Nobody was told" offers only Open (`c/tasks.attention.tsx:86`).
- An empty Backlog takes a full column and pushes Blocked off a 1440 screen.

```
1440 page
Tasks                                                         [+ New task]
Nobody was told   Fix invoice total   acme-web        [Give to Rafi] [Open]
|B| To do     | In progress | Review    | Blocked   | Done      |
|0| ...       | ...         | ...       | ...       | ...       |

Drawer (full width at 390, buttons stacked)
T-2  Send welcome mail
! Blocked since 26 Dec: Waiting for the mail provider…
  [Unblock]
description · subtasks · history
numbers (only if something ran)
```

**Drawer rules** (`taskVerdict`)

| # | When | English | Indonesian | Buttons |
|---|---|---|---|---|
| 1 | done or cancelled | Done on 24 Dec | Selesai 24 Des | none |
| 2 | blocked | Blocked since 26 Dec: \<reason> | Terhambat sejak 26 Des: \<alasan> | Unblock / Buka hambatan |
| 3 | in review | Ready for your check | Siap Anda periksa | Accept, Send back |
| 4 | no manager | Nobody was told about this yet | Belum ada yang diberi tahu | Give to Rafi / Serahkan ke Rafi |
| 5 | its manager is gone | Its manager no longer exists | Manajernya sudah tidak ada | Give to Rafi |
| 6 | in progress and `stuck` | No progress for 2 days | Tidak ada kemajuan 2 hari | Ask Rafi again / Tanya Rafi lagi |
| 7 | running | Rafi is working on it | Rafi sedang mengerjakannya | Open chat |
| 8 | to do, has a manager | Rafi has it, not started yet | Sudah di Rafi, belum dimulai | Ask Rafi to start / Minta Rafi mulai |
| 9 | backlog | Not planned yet | Belum direncanakan | Move to To do |

- **Order for a backlog task:** test rule 9 before rule 4. A backlog card without a manager is normal, not a warning.
- **Blocked reason:** use `t.why`. If empty, use the newest comment, introduced as "Last note:" / "Catatan terakhir:" because it may not be the reason. If neither exists, say "no reason was written" / "alasannya tidak ditulis".
- **Unblock:** `setStatus(id, "todo", "blocked")` with Undo (`l/tasks.client.ts:38`).
- **Who "Rafi" is:** the newest live manager of the same project. If there is none, the button is "Start a manager" / "Mulai manager" and opens New manager for that project.
- **After Give:** a 10 s toast with Undo, the same pattern as Accept (`c/tasks.attention.tsx:19,125-135`). Undo removes the manager from the task and leaves a note. It cannot un-send the message, so the toast says "Rafi was told" / "Rafi sudah diberi tahu".

**Board**
- An empty Backlog becomes a 2.75rem strip with a vertical label and a 0. The other columns get a minimum of 12.5rem.
- The sum is 44 + 5×200 + 5×12 = 1104 px, inside the 1120 px board.
- The strip stays a list item and a drop target. It widens as soon as it holds a card.

**New task.** The button is a PageHeader action, always visible unless read-only. On the all-projects page the form gets a Project select, because `CreateTask` needs a folder (`c/tasks.create.tsx:42`). The toolbar copy goes away.

**States**
- **Drawer loading:** a skeleton line where the verdict goes.
- **Drawer error:** the existing error text, with no verdict.
- **409 on Give:** "Someone already gave this to Sari" / "Sudah diserahkan ke Sari", then a refresh.
- **Older host without the verb:** show its error; Open still works.
- **Zero tiles:** replaced by "Nothing has run for this task yet." / "Belum ada yang dijalankan untuk tugas ini."

---

## 4. Live sessions and session detail

**What already exists for nearly full chats: no new button is needed.**
- The host condenses dashboard chats by itself above 120,000 tokens after a quiet spell. It does not while the budget is paused or if he turned it off (`src/host/host.condense.ts:18-32`, `src/host/host.condenser.ts:20-29,356-380`).
- Going on in a new chat, with Undo, is already in the chat menu (`c/workspace.next.chat.tsx:33,43`).
- A standing decision there says a full chat is never announced (`c/workspace.next.chat.tsx:13`). So Live explains its own red bar on the row and adds no alert elsewhere.

**Now.** Live shows a title, bars and the same outline button on all rows. Session detail shows tiles and a context bar but not what was asked.

```
1440 Live
Fix login    acme-web   [======== 92%]  $1.20   [Continue in dashboard]
  Nearly full. Continue it in the dashboard and the app keeps it tidy.
Shop chat    shop       [====     41%]  $0.40   [Open chat]
  Waits for your answer since 10:42

Session detail (at 390 the button goes under the text)
Fix login · acme-web
Asked: "make the login remember me". Claude finished its answer 3 min ago.   [Open chat]
numbers
```

**Live row second line** (drawn only when a rule matches)

| # | When | English | Indonesian |
|---|---|---|---|
| 1 | dashboard chat; manager rules 1-3 match | the manager sentence | same |
| 2 | dashboard chat, 90% or more, tidying on | Nearly full. The app tidies it by itself when it is quiet. | Hampir penuh. Aplikasi merapikannya sendiri saat sepi. |
| 3 | terminal session, 90% or more | Nearly full. Continue it in the dashboard and the app keeps it tidy. | Hampir penuh. Lanjutkan di dashboard agar aplikasi merapikannya. |
| 4 | dashboard chat; manager rules 4 or 6 match | the manager sentence | same |

- For rule 3 that row's existing Continue button becomes the primary style. Other rows keep the outline.
- If tidying is off or its setting is not readable by the page, both lines say only "Nearly full." / "Hampir penuh."
- The 90% level comes from `l/context.level.ts:2-4`.

**Session detail** (`sessionSentence`, up to three parts)
1. **Asked:** the last main-agent prompt that he wrote, cut to about 120 characters. "Asked: …" / "Diminta: …". If there is none, leave this part out.
2. **Outcome,** from the last answer's `stop_reason`:
   - `end_turn`: "Claude finished its answer 3 min ago." / "Claude selesai menjawab 3 mnt lalu."
   - `tool_use` on an ended session: "It stopped in the middle of a step." / "Berhenti di tengah langkah."
   - session still live and not finished: "Still working." / "Masih bekerja."
   - anything else: leave this part out.
3. **Left open,** only for a dashboard chat with a board: "4 of 7 done, 1 question open." / "4 dari 7 selesai, 1 pertanyaan terbuka."

Claude's answer text is not stored, so the page never claims what was done beyond these facts.

**Reads.** `/api/sessions/:id/timeline` for the last page of prompts, and `/api/sessions/:id/requests?sort=ts&dir=desc&pageSize=1`. Both are used on the detail page only. Live makes no per-row reads.

**States**
- **Loading:** skeleton line.
- **A read failed:** drop that part. If all parts are missing, draw no line.
- **Privacy mode:** the prompt goes through `taskText`.

**Facts.** All tiles, bars, columns and buttons stay.

---

## 5. Sign-in

**Now.** A dialog opens by itself over the first screen (`l/chat.page.use.ts:27-31`), so that a first message is never lost.

**Will do.** Show the same steps as a card directly above the message box. The draft stays in the box, so the original reason still holds.

```
1440 and 390
chat
+ Sign in to Claude to start ------------------- [Sign in] +
| waiting / code / failed steps appear here, in place      |
+----------------------------------------------------------+
[ my draft text…                                 Send (off) ]
  Sign in first; your text stays here.
```

| State (`l/claude.auth.ts:16`) | What he sees |
|---|---|
| signed in, not known yet, or `connection` (only token connections are listed; chats use them) | no card; nothing is blocked |
| ready | "Sign in to Claude to start" / "Masuk ke Claude untuk mulai", Sign in |
| waiting, failed, timeout, local-only, missing | the existing `SIGN_IN_COPY` text and buttons (`c/workspace.signin.tsx:35`) |
| done | card goes away, focus moves to the message box, nothing is sent |
| read-only | no card |

Send is blocked only where a message cannot be answered, never for a chat that is running and answering, nor when the view says `mayAnswer` (locked ssh keychain, or a token connection listed). Signed out: "Sign in first; your text stays here." / "Masuk dulu; teks Anda tetap di sini." Claude Code missing: "Claude Code was not found; your text stays here." / "Claude Code tidak ditemukan; teks Anda tetap di sini." The dialog remains where he presses for it: the rail status (`c/workspace.rail.auth.tsx:35-51`) and the problem card (`c/workspace.states.tsx:124-127`).

---

# Tasks

Each task adds its own `changes/` note following the folder's existing format. Nobody edits `docs/ux.md` during a wave; the manager updates it once at the end. Test command for all: `claude-manager test --changed`.

## Wave 1: A, B and C in parallel

**A. Give a task to a manager (host). Size M. No dependencies.**
- **Own:** `src/tasks/tasks.owner.ts`, `src/tasks/tasks.verbs.types.ts`, `src/tasks/tasks.host.ts`, `src/host/host.types.ts`, `src/server/tasks.api.ts`, `src/control/ops.tasks.ts` (only if its list requires every verb), `l/tasks.client.ts`, `test/tasks.owner.test.ts`, `test/tasks.api.test.ts`.
- **Verb:** `tasks.assign {id, managerId: string|null, from: string|null}` → `{task}`. The actor is set the way the neighbouring verbs do it.
  1. Fail if the manager does not exist or belongs to another project.
  2. Return 409 if the stored `manager_id` is not `from`.
  3. Set `manager_id`, move backlog to todo, and write a history row.
  4. Wake the manager with the same call as create: `deliver(…, true)` (`tasks.owner.ts:75-94`).
- **Special cases:** the same manager as before means tell it again and leave the status alone. `null` means take back: a note without wake.
- **Route:** `POST /api/tasks/:id/assign`, behind the same write guard as the other task writes (`tasks.api.ts:151-176`).
- **Client:** `assignTask(id, managerId, from)`.
- **Tests:** gives and wakes once; 409 on a moved task; unknown manager; other project; same manager tells again; null takes back without wake; refused in read-only.
- **Risk:** double wake on a double press. The button is disabled while the request is pending, and `from` catches a repeated first give.

**B. Sign-in step. Size M. No dependencies.**
- **Own:** `c/workspace.signin.tsx`, `l/chat.page.use.ts`, `c/workspace.new.tsx`, `c/workspace.active.tsx`, `p/workspace.page.tsx`, `p/central.page.tsx`, `test/web.workspace.phase3.test.ts`.
- **Change:** extract the sheet body into `SignInSteps`, shared by `SignInSheet` and the new `SignInStep`. Remove the auto-open effect. Render `SignInStep` above the composer, next to `HostDownBar` (`c/workspace.new.tsx:118`) and in the same slot of ActiveChat. Use the existing `blockedReason` (:134).
- **Tests:** no dialog on load when signed out; the card shows; Send is blocked and the draft kept; done removes the card and sends nothing; unknown state blocks nothing; the rail and problem card still open the sheet.
- **Risk:** two sign-in flows at once. Hide the card's steps while the sheet is open.

**C. Manager sentence. Size M. No dependencies.**
- **Own:** `l/managers.sentence.ts` (new), `c/managers.list.tsx`, `c/managers.page.words.ts`, `test/web.managers.sentence.test.ts` (new), `test/web.wp2.managers.test.tsx`, `test/web.managers.fixes.test.tsx`.
- **Export:** `managerSentence(row, now): {rule, text, level}`. `rule` is a string name that F uses.
- **Tests:** one per rule in both languages; missing parts are left out; priority when two rules match; the health line keeps its button; privacy mode.
- **Risk:** the sentence repeats the status label. Keep the coloured dot and use the label as its accessible name only.

## Wave 2: D, E and F in parallel

**D. Tasks page. Size L. Needs A.**
- **Own:** `l/tasks.verdict.ts` (new), `c/tasks.drawer.tsx`, `c/tasks.attention.tsx`, `c/tasks.board.tsx`, `c/tasks.view.tsx`, `c/tasks.toolbar.tsx`, `c/tasks.create.tsx`, `p/tasks.page.tsx`, `test/web.tasks.verdict.test.ts` (new), and the existing `test/web.tasks.{ui,page,smart,columns}.test.tsx`.
- **Export:** `taskVerdict(detail, managers, now)` and `managerFor(task, managers)`, used by both the row and the drawer.
- **Order of work:** verdict and drawer; row button; New task; board strip.
- **Tests:** every rule; reason fallback wording; Give then Undo; 409 text; strip only when empty and still accepts a drop; New task on the all-projects page; also run `test/qc.t461.tasks.esc.test.tsx`.
- **Risk:** the board width change affects drag and drop. Use inline `gridTemplateColumns` in place of the auto columns (`c/tasks.board.tsx:165-188`).

**E. Central Today. Size M. Needs B (same page file).**
- **Own:** `l/central.today.ts` (new), `c/central.today.tsx` (new), `c/central.side.tsx`, `c/central.projects.tsx`, `c/central.handoffs.tsx`, `c/central.news.tsx`, `c/workspace.dock.tsx`, `c/workspace.dock.since.tsx` (export `readSince` only), `p/central.page.tsx`, `test/web.central.today.test.tsx` (new), `test/web.central.{overview,page,news}.test.tsx`.
- **Export:** `todayItems(input): TodayItem[]`, `<CentralToday/>`, and a small context saying "the rail already shows the verdict", which the dock reads to skip its Headline.
- **Tests:** order; max 3 plus "N more"; no limit line without a set limit; unknown is never calm; empty sections absent; dock headline back when the rail is hidden; phone line hidden when calm.
- **Risk:** the verdict disappears from both places. Test all three layouts: rail shown, rail hidden, phone.

**F. Live and session sentence. Size M. Needs C.**
- **Own:** `l/session.sentence.ts` (new), `p/live.page.tsx`, `c/live.columns.tsx`, `c/live.outside.tsx`, `c/live.page.words.ts`, `p/session-detail.page.tsx`, `c/session.summary.tsx`, `test/web.session.sentence.test.ts` (new), `test/web.live.test.ts`, `test/web.live.page.words.test.tsx`, `test/web.w3.live.test.tsx`, `test/web.session.detail.test.ts`.
- **Export:** `liveLine(session, manager, outside, now)` and `sessionSentence(input)`.
- **Tests:** each rule; no line when nothing matches; host-written prompts are not shown as his; privacy; a failed read drops only its part; Live makes no per-row request.
- **Risk:** a prompt written by the app shown as "Asked". If the source is not clearly his, leave the part out.

**Acceptance after each wave:** pictures at 1440 and 390, in both languages, with normal, empty and read-only data.

# Reused as is

| What | Where |
|---|---|
| Needs you data | `l/needs.store.ts:18-29,115` |
| Project state | `l/central.overview.ts:33,68` |
| Reminders due | `l/reminders.client.ts:21` |
| Since last look | `c/workspace.dock.since.tsx:20,111` |
| Budget | `l/smart.client.ts:43`, `l/budget.model.ts:31-41` |
| Manager status and reasons | `l/managers.status.ts:188`, `l/managers.reason.ts:24` |
| Task signals | `l/tasks.signals.ts:66-91` |
| Terminal session match | `c/live.outside.tsx:30-51` |

# Decided against

- **"Start fresh" button on Live:** the app already tidies, and the chat menu already has it.
- **Removing Work overview now:** other machines are shown only there.
- **Sentences written by a model:** costs tokens; rules are enough.
- **A new API for Live rows:** the manager rows already have the facts.
- **Sending the draft after sign-in:** he should press Send himself.
- **Sorting managers by urgency:** rows would jump under the pointer.
- **Giving a task by chat message or comment:** the task would still have no manager, and comments do not wake one (`tasks.owner.ts:158`).

# Rollback

Revert the task's commit. There is no schema change, so no data needs undoing. Within a dependency, revert the later task first (D before A, E before B, F before C).

# Questions for the owner

None. User's part: nothing.

# Not verified (each coder checks this first)

- **B:** the exact composer slot in `c/workspace.active.tsx`.
- **C:** whether `board.step` is the running step or the next one. Rules 4 and 6 depend on it.
- **D:** why New task is missing on `#/tasks` (likely `c/tasks.view.tsx:121-154`).
- **E:** how the dock is mounted on Central.
- **F:** prompt `source` values for app-written prompts, the smallest allowed `pageSize`, and whether the page can read if tidying is on.
- **C, D and F:** which hook supplies `hidePaths`.
- **Manager:** `docs/ux.md` and the phone pictures of Managers, Tasks and Live were not viewed.