# "My requests" and "Tasks" as smart cards (T-1510)

The owner's words (2026-12-25): "dari ui, ux, detailing, penempatan, flow, tata letak, urutan, component belum sesuai standar industri dan belum sesuai standar produksi, kurang atraktif, interaktif, intuitif, imajinatif dan informatif, malah cenderung pasif … harus sesuai prinsip app cerdas dengan fitur yang cerdas, contoh tidak adanya tanggal, lalu sudah berapa lama, agar aku bisa mengukur sudah berapa lama permintaan ini didiamkan, dan kebutuhan mendetail lainnya, juga pada widget tugas".

It builds on `your-requests.md` (what the list is for) and replaces its row, order and filters. Data, days, details, decisions and Undo stay.

## What is wrong today

- `askedAt` and the last event's time are sent, but no row says when he asked or how long nothing happened.
- One row can contradict itself: the chip "Needs checking" above "The manager's turn"; "Working" above "Done, being checked" (a step's event read as the request's).
- The order is by date only, so what needs him or lies still is found by reading everything.
- Up to nine chips on two lines, and two or three bordered buttons on every row, none of them the obvious one.
- Work that is finished can be sent back ("Not right yet") but not accepted, so the pile "needs checking" only grows.
- The Tasks card has no times at all and looks and works differently.

## The one question per row

Each row answers, in this order: **what**, **what is happening or whose move it is**, **how long it has been so**, **what I can do about it**. Every fact stands once and always in the same place.

```
┌──────────────────────────────────────┐
│ ▍Name of the request, two lines at   4 days │  name · still-time (fixed slot, right)
│  most                                        │
│  Waiting for you: choose the colour          │  one status sentence, in its tone
│  ▬▬▬▬▬▬▬───── 4 of 7 · about 20 min left     │  only with more than one step
│  Asked 21 Dec · 4 days ago                   │  muted
│  [ Continue ]                      💬   ⋯    │  one main action, Ask, the rest
└──────────────────────────────────────┘
```

### Still-time (the fixed slot)

Always the same meaning: time since the request last **moved**. Moved = a helper started or ended, a step or the request changed status, he wrote about it, or a decision was made. A rename, a priority or the app's own upkeep is not movement. On a closed row the slot shows how long it took from asking to finish ("in 5 h").

Tone: neutral under 1 day; warning with a clock icon from 1 day; danger from 3 days. Only for open rows that nobody works on; held rows and work under way stay neutral. The accessible name says it in words ("No movement for 4 days").

### Asked

Under a day "Asked 3 h ago"; yesterday "Asked yesterday 14:03"; older "Asked 21 Dec · 4 days ago". Every time is a `<time>` whose title is the full date and time. The details start with the full date.

### The status sentence (replaces chip, turn line and last-event line)

| State | Sentence |
|---|---|
| waiting | Waiting for you: *what* |
| stuck | Stuck: *step* |
| working | *Who* is on: *step* (else "Being worked on") |
| open, still for a day or more | Nobody is on it. Last: *event* |
| checking | Finished, for you to check (`unverified`: "… not double-checked") |
| next, received | Waiting its turn |
| paused | Paused |
| later / kept | Put off until 2 Jan / Kept for later, plus by whom |
| done | *Result sentence* |
| cancelled | Dropped, plus by whom |

Tone and an icon go with it, never colour alone. Two lines at most; the whole text is in the title and the details.

### Actions

One main button, only where there is an obvious move: waiting → **Answer** (points the message box at it); stuck, still or paused → **Continue**; checking → **Done** (new, accepts the result) with "Not right yet" beside it when the row is wide enough; held → **Continue**. Work under way, next and closed rows have none. Ask is an icon button with a name; everything else is in "⋯", as today. All keep their Undo. Touch targets 44 px on the phone.

**Accept (new decision `accept`)**: from `review` only, by the owner only; the request becomes done with result `closed_by_you`; Undo puts it back. The manager's tools do not get it. It never merges, pushes or installs anything.

## The order (smart by default)

Sections, each only when it has rows, in this order:

1. **Needs you**: waiting on him; longest still first.
2. **Left lying**: stuck first, then open rows nobody works on and still for a day or more; longest still first.
3. **Running now**: last moved first.
4. **Ready to check**: finished, newest first. Section action "All done" accepts them all, with one Undo for all.
5. **Up next**: open, still for less than a day; by priority as sent, then oldest asked first.
6. **Put off**: soonest date first, kept ones last. Folded.
7. **Finished**: newest closed first, under their day. In the card the first page only shows it when nothing above fills the page.

**Newest first (T-1766, 2026-12-26).** The owner: "di widgetcard permintaan terbaruku tidak pernah tampil padahal aku banyak meminta (ini bug serius) harusnya ada system yang mengupdatenya". The order above filled the card's five rows with old "Needs you" and "Left lying" rows, so what he had just asked stood on page two or later. Section 0, **Newest**, now stands above the others: the three requests he wrote about last (asked, or added to by a later message), whatever their state, newest first, each saying its state as always. A row stands once: in Newest or in its own section. A pressed filter shows only that state, without Newest. A message shows as soon as it is sent, not at the next poll; while he points at the list, a button "1 new request" brings it in instead of holding it back silently.

**The same window for tasks (T-1772, 2026-12-26).** The owner, on the Tasks tab of the card: he only wanted to see one task, but the click took him to the Tasks page; Back loaded the chat again and he had to find the card and the task again. "Jika aku mau melihat detail keseluruhan aku bisa klik tombol task, bukannya dipaksa diarahkan kesana."

- A click on a task anywhere in the Workspace (Tasks card, Needs you, Since you left, next step, peek) opens the task's details in the window described below, over the page he is on. The chat, its text box, the card, its tab, filter, page and scroll do not move and nothing loads again. The page address stays.
- The link stays a real link: a middle click, Cmd/Ctrl click or "open in new tab" still goes to the Tasks page. Inside the window one quiet link "Open in Tasks" leads there on purpose.
- Content is what the Tasks page's drawer shows (one shared body, not a copy), with the plain sentence and the result first and the technical parts (branch, commits, tokens, runs) folded under "Details". Subtasks and the parent open in the same window, with a way back.
- The row's own buttons stand at the bottom, Previous/Next walks the list he came from.
- When he does go to the Tasks page and returns, the card opens on the tab, filter, page and scroll he left.

**Details in a window (T-1770, 2026-12-26).** The owner, on the narrow card: "ketika itemnya di klik akan memanjang ini ux yang kurang tepat untuk ruang yang sempit harusnya modal detailnya". A click on a request opens a window (`ReminderModal`'s pattern: centred, a sheet from the bottom on a phone); the list behind it never moves. The same in the card, the expanded card and the full page.

- Top: the title (rename as now), its state sentence, steps done, when he asked and since when it is so; Close.
- Middle, the only part that scrolls: the result first, then what he asked, the decisions, the steps.
- Bottom, always in sight: the row's own buttons (OK / Not right yet / Ask / more). Not right yet asks what is wrong inside the window.
- Previous and Next with "3 of 11" walk the list he came from (its section or filter), also with the arrow keys outside a text box, so eleven finished requests are checked without going back each time. After a decision the window stays, says what was decided with Undo, and Next becomes the main button. It never jumps by itself.
- Esc, Close and a click outside close it and the focus returns to the row; written text is kept, never lost by a stray click. A request that moves to another section meanwhile stays open. The page address does not change.

Five rows a page as now (T-1500); a section heading repeats on the next page. What he reads or types in does not jump (`useStill` stays).

A small switch **Smart | By date** keeps the grouping he asked for in T-1275; the choice is remembered. By date uses the same rows.

## The head of the card

Instead of nine chips, one bar whose parts are as wide as their share, and under it at most four names with counts that wrap on one or two lines: Needs you · Left lying · Running · To check. They are the filters (pressed = only that; again = all). Zero counts are left out. The rest (up next, put off, finished, dropped) is under "More", with its count. The bar is decoration (`aria-hidden`); the names carry the meaning.

## Tasks card

The same row, slot, tones, sections and head, from the same components: Stuck, To check, Running, Up next, Done. The sentence names the helper; Running shows time used against the usual time ("12 of about 20 min") when measured; each row says when the task was made and which request it belongs to (the topic tag stays). A click opens the task as now. "See all work" stays.

## Full page and phone

The same view. From 54rem the row is wide: name · progress · asked · still-time · actions, in fixed columns so the ages line up, with the sentence below spanning the columns; narrower, it is stacked. On the phone as in the card.

## Data

- `RequestRow.movedAt?: number`, `RequestRow.priority?: TaskPriority`, `Step.createdAt?: number`, `Step.movedAt?: number`. An older host leaves them out: then no still-time is shown and the row counts as moved at `updatedAt` for the order.
- `DecisionAct` gains `accept`.
- Time left comes from the board's journeys (`eta`), matched by request number; nothing without measured times.
- No model tokens for any of this.

## Buttons in every dock card (T-1517)

The owner's words: "di widget card aku melihat beberapa menggunakan tombol atau button yang besar, menurutku itu kurang sesuai di ruang sempit". One rule for all cards of the dock, not only these two:

1. **One height**: text buttons in a card are `xs` (24 px), icon buttons `icon-xs`. No `sm`, `default` or `lg`, no fixed `h-7`/`h-8`/`h-9`.
2. **One line of actions per item**: at most one main action with a border or fill (a question's own answers are the exception: they are the content). Ask is an icon with a name; Open is the item's title as a link; the rest sits in "⋯". Nothing wraps to a second line at 255 px.
3. **"See all" is a text link**, not a full-width bordered button. A bulk action (move all, send all) is a small text button in the card's foot.
4. **An empty card** has a sentence and at most one `xs` button; examples are small chips.
5. **On a phone** the button still looks small; the finger gets 44 px through an invisible area around it (one shared class, e.g. `tap-area`), and neighbours keep enough distance that areas do not overlap. No `max-sm:h-11` that makes the button itself tall.
6. The expanded card and full pages may use the normal sizes.

Built once: a shared `CardActions` (main, ask, more) that every card uses. A test reads the card files and fails on a size outside the rule, so a big button cannot come back.

## Parts

- **D. Buttons of all other cards**: the shared `CardActions`, the needs-you card, since you left, notes, browser, people, coming up, reminder line, empty cards, the test. Starts when T-1506 is merged, before B, which uses `CardActions`.
- **A. Host**: `movedAt`, step times, `accept`. `src/board/*`, `src/tasks/*`, `src/server/tasks.api.write.ts`.
- **B. My requests**: rules in `src/web/lib/requests.smart.ts` (section, order, tone, main action; pure), shared row pieces in `src/web/components/smart.row.tsx`, the row, head, sections, switch.
- **C. Tasks card**: on the pieces of B.

A runs beside the English-terms work (T-1506). B starts when that is merged, C when B is.

## Done when

- At 280 px, 400 px, the full page and a 390 px phone, light and dark: no sideways scroll, no cut-off buttons, ages in one column.
- Every row: asked, still-time, one sentence, no two facts that contradict.
- What needs him is on top; a request nobody touched for a day is under "Left lying" with its age.
- Accept, and accept all, with Undo.
- The Tasks card reads the same way.
