# Round 3: Insight pages that answer (T-1662)

Follows `ux-whole-app-t1662.md` (the page pattern and its limits). Looked at on a screen on 2026-12-26, 1440 and 390.

User's part: nothing. No new setting, no new widget, no new page.

## Shared rules

- Verdict through `VerdictLine` in the page header's description place, advice through `AdviceRow`, tiles through `StatStrip`, notices through `NoticeBar`. No new look-alikes.
- Say only what the data says. An unknown is said as unknown. No saving is promised in dollars, because rates are not served to the web.
- Every fact visible today stays reachable. What folds has a button that says how much is inside.
- 390 px: nothing scrolls sideways, targets are 44 px, no cut words in controls.
- Loading, empty, error and read-only are designed states.
- Motion only where a row opens or a value changes, off with `prefers-reduced-motion`.

## A. Usage and Budget

Seen: `$4,768.44` with no judgement; the leftover-process bar (a Machine matter) between the totals and the chart; on a phone the period picker shows "3(" cut in half. Budget opens with a bare "Today $0.64 of $15.00" and a paragraph that says "Off by default" while the switch is on.

1. Usage verdict, first match wins:
   - limit on and reached: bad, "Today's limit is used up", "$16.20 of $15.00 · managers are paused until midnight", button "+$5 today" (the existing override);
   - limit on, 80% or more: warn, "Close to today's limit";
   - limit on: good, "Within today's limit", "$0.64 of $15.00";
   - limit off: unknown, "Today $0.64", "nothing is paused at a limit".
   Then, in every case, the cause for the chosen period: "Max used the most in 30 days: $1,235.71, 26%". Only when a total exists.
2. "Worth doing", at most three `AdviceRow`s, hidden when there is none:
   - days over the daily amount: "18 of 30 days went over $15" with "Change the limit" (Budget). Only when at least 3 days did;
   - the costliest helper (not a manager) when it takes 15% or more: "Archie costs the most of your helpers: $1,029.84, 22%" with "Choose its model" (its agent page);
   - leftover processes, in place of today's bar, with the same words and link.
3. Chart: a thin dashed line at the daily limit when it is on and fits the scale, labelled; today's column is marked. A bar's hover or focus gives day, total and models (check what exists first).
4. Order: verdict, tiles, worth doing, chart, team, top projects and sessions, tiers, speech.
5. Budget: the same verdict with a bar (spent of limit; weekly bar only when a weekly limit is set). The limits' help is one sentence that fits the switch: on "At the limit a manager stops after its turn; at 150% it is interrupted.", off "Nothing is paused. You get one notice a day past the daily amount." The rest goes behind "How it counts".

## B. Activity as a digest

Seen: the same chat three times in ten minutes; "Small problem" twice with an empty-saying body and its own fold; "Manager / Ask you a question / Denied / This chat" reads as a riddle; each row takes 60 to 95 px.

1. Verdict on All: "Since you last looked, 2 hours ago: 3 chats worked, 1 problem, 2 decisions". Nothing new: "Nothing new since you last looked". First visit: "Today: …". The moment is kept per browser like the app's other "seen" marks and moves when he leaves the page or after it was visible for a while, never while he reads. A thin "Earlier" line divides new from seen.
2. One line per event: icon or face, name, what happened in words, quiet meta (project, cost), time at the right. Two lines on a phone. The rest opens in place under the row, the whole row being the button.
3. Folding inside a day: the same chat, the same problem and the same reminder become one row with "3 times", total cost and the newest time; opened, it lists each with its time. Not only neighbours.
4. Sentences instead of labels: "Max wanted to ask you a question; it was refused". Problems say what did not work when the record knows it; otherwise "A background step failed" and the note inside.
5. A plain session is "Session in api", not "main".
6. The other sources (Work, What happened, Decisions, Answers, Reminders) use the same row.

## C. What's new

Seen: "379 unread"; a badge "Improved" on each line under a heading "Improved"; links on a line of their own; titles cut with "…" and repeated in full below.

1. Header verdict: "You have 3.32.0, the newest" when that is known, or the version alone; then "23 changes since your last visit".
2. Opening the page counts as having seen it: the count and the dot go, while a "New" mark stays on the rows for this visit. "Mark all as seen" shows only if something is still unread.
3. The newest release is open: up to three highlights side by side (one fills the row), then each group with its first five lines and "Show all 18". Older releases are folded to one line: version, date, count, first highlight.
4. No badge under a heading of the same name. A badge only in search results.
5. Links sit in the sentence. A cut title is never repeated: the first sentence is the title, the rest its line.
6. Search and category filters stay, and still search everything.

## D. Scheduled jobs

Seen: the title three times; "—" and "—"; a paused job with Resume hidden in a menu; "No runs yet" beside "History"; "Job j1" and a raw "Added by" on the detail page.

1. Verdict in the header: "2 jobs, both paused", "Next: Stand-up time at 09:30", "1 job failed last time".
2. One row per job: face, name, one sentence of state ("Paused. Resumes daily at 08:00." / "Runs in 3 h. Last run worked, 2 h ago." / "Last run failed: <reason>"), project and spend as quiet meta, one labelled button (Resume when paused, Run now when active, Open on a failure), "⋯" for the rest. History only when there are runs.
3. Order: failed, waiting for your OK, running, next due, paused, done.
4. No inner title and count; no column of dashes.
5. Pause and Resume answer in a toast with Undo.
6. Detail page: the job's own name as title, the same sentence and button; "Added by" gives a name ("You", a manager's name), the raw id in its hint.

## Tests and proof

Each part: unit tests for the sentences (every branch, both languages), one render test per state, `web.lang`, `tsc`. The manager looks at every page at 1440 and 390, light and dark, with normal, empty and read-only data before it counts as done.
