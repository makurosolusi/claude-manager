# Overview widgets for people (T-491)

Goal: each Overview widget answers one question the owner has, in plain words, most important first. No ids, no internal words.
Constraints: dock is 280 px (about 34 characters of text-sm per line); follow docs/ux.md §2 (writing), §3 (empty states) and §6 (44 px targets);
no new dependencies; every touched file stays under 300 lines.
Assumptions: Review and Blocked tasks are the owner's to act on, as the Tasks page plan already treats them (docs/plans/tasks-ux-t122.md:35-36).
Cleanup items other than questions are the manager's job; they never reach the owner's chat (src/board/board.types.ts:59-62).

## 1. Widgets

### Work: "What needs me, and what is moving?"
Now (workspace.dock.cards.tsx:175-192, work.board.tsx:72):
- "Doing 0 · Review 5 · Next 1 · Blocked 1": zero counts show, and the words are internal (Doing, Next).
- Every row has a "Review" chip, a title cut to one line, and a bare "coder" underneath.
- Cleanup chips with no explanation: "Not released", "Unverified", "TODO left 2".
- Rows follow board order, not importance (cards.tsx:158).
- The button reads "Open board".
New layout:
  ┌ Work ─────────────── 2 need you ┐   (summary line shown while the widget is closed)
  │ Needs you (2)                    │
  │ Worker governor and time limits  │   title wraps to 2 lines (line-clamp-2)
  │ for long runs                    │
  │ ⚠ Coder finished. Check it.     │   amber text with an icon
  │ Fix login redirect               │
  │ ⛔ Stuck: needs the API key     │   red; no reason given → "Stuck. Open to see why."
  │ In progress                      │
  │ Add dock tests                   │
  │ Coder is working on it           │   muted
  │ Up next: 4 tasks                 │   one muted line, no rows
  │ [ See all work ]                 │
  └──────────────────────────────────┘
- Order: Needs you (review, then blocked, then question items: "Waiting for your answer: <debtLine(text)>"), at most 3 rows;
  In progress (doing), at most 2 rows; Up next as a count only.
  A section with nothing in it is left out. Its count shows only when the section has more rows than it displays ("Needs you (5)").
- Who is doing the task: Step.owner with its first letter capitalised ("coder" becomes "Coder").
  No owner: "Finished. Check it." or "Someone is working on it".
- Summary line while closed: "2 need you · 1 in progress", zero parts left out. Nothing open: "All clear". No board: "".
- Empty states:
  - No board: "No tasks yet. They appear when this manager plans work."
  - Board with nothing open: "Nothing needs you. No work in progress."
- Cleanup items (unreleased, unpushed, skipped, todo, unverified) are not shown in the widget; the full board lists them.
- "Not released" means N commits since the last git tag, or the CHANGELOG Unreleased lines when there is no tag (src/board/board.git.ts:84-89).
  On a project without tags the number only grows, so it is noise for the owner.
  On the board it becomes the sentence "Not in a release yet: 177 unreleased changes" (label plus the existing debt text).
- The button "See all work" opens the same board overlay as before.

### Running: "What is running right now?"
Now: "Idle" (cards.tsx:101); each bot row is a nickname plus its task or step (workspace.activity.tsx:31-33). The same bots show again in Team.
New layout:
  │ (face) Max is planning            │   not live → "Max is not working right now"
  │ (face) Rita (coder) · 4 min       │
  │ Working on Add dock tests         │   task wraps to 2 lines; no task → the step ("Editing files")
  │ Command: bun test · 2 min         │   ShellChip row unchanged
- Summary line while closed: "Max is planning · 2 running"; with nothing running, only "Max is free". No "0 running".
- Empty state stays "Nothing else is running." (only the manager's line shows).

### Browser: "Is an agent using a browser?"
Now: the summary reads "0 of 5" (browser.tsx:29); a detected browser says "Started by Unknown".
New: summary "2 open" (only "2 open (max 5)" when at or over the limit), and "" when none are open.
"Started by Unknown" becomes "Started outside claude-manager". The "Detected" chip becomes a muted sentence:
"Not started here, so it is never closed automatically." Empty-state copy stays.

### Team: "Who is on this team?"
Now: a "Bots at work" list that repeats Running, and "9 idle" / "+3".
New:
  │ (faces: working ones first, ringed) │
  │ Coder and Reviewer are working.     │   3 or more → "3 are working."
  │ 7 are free.                         │   all free → "All 9 are free."
  │ Rita is paused.                     │   only when some bot is paused
- The working list goes; Running owns it. The row of faces still opens the full team view (the existing details element).
- Summary line while closed: "2 working · 7 free"; all free: "9 bots".

### Session, retitled "This chat": "How much room and money has this chat used?"
Now: "Context 62% left", "Cost (this chat, est.)", "not reported yet".
New rows: "Model: Opus 4.7"; "Memory left: 62%" with the meter;
tooltip: "How much more this chat can hold before older messages are summarised".
"Cost so far (est.): $0.42", or "—" when not reported (docs/ux.md §2).
Summary line while closed: "62% memory left · est. $0.42".
Add a glossary row to docs/ux.md §2: context → Memory left.

### Files, retitled "Images": "What images were shared here?"
Copy stays ("No images in this chat yet."). Only the title changes, because the widget lists images only.

### Manager chats: "Are my managers talking to other managers?"
- "Cross-device" / "Cross-project" become "Another computer" / "Another project".
- "Paused (20 turns)" becomes "Paused after 20 messages".
- The review link becomes "2 messages from friends wait for you. Review them", kept first.

### Contacts: "Who is linked to this computer?"
- "Mine" / "Friend" become "Your device" / "Friend".
- The "Allow" / "Revoke" buttons become "Allow messages" / "Stop messages" (their aria-labels stay).
- A pending request stays first. Empty-state copy stays.

## 2. Default order
work, running, browser, team, session, files, threads, contacts (src/web/lib/workspace.layout.ts:24).
- Work first because only it answers "what needs me".
- Running and Browser next: things happening now.
- Team, This chat and Images are reference information.
- Manager chats and Contacts are rare.
- People who reordered keep their saved order (workspace.dock.order.ts:7-11); "Reset to default" applies the new one.
- Existing order tests still hold: browser right after running (test/web.dock.browser.test.tsx:27), threads after files.

## 3. Shared rules
- Wording: sentence case. Write who or what plus a verb ("Coder finished. Check it."). No T-n ids, no role used alone as a label, no glossary-banned terms.
- Chips: only for a state that differs between rows, never the same chip on every row. Every status pairs an icon or words with colour.
- Counts: never show 0; leave the part out. A heading count shows only when rows are hidden.
- Truncation: titles line-clamp-2 with a title attribute. Secondary lines truncate to 1 line. Time never wraps (shrink-0).
- Targets: rows and buttons min-h-8, and max-sm:min-h-11 (44 px).
- At 280 px nothing overflows: min-w-0 on flex children, break-words on reasons.

## 4. Steps (step 0 runs alone and first; A, B and C then run in parallel)
0. Move only, no behaviour change:
   - Move workSummary, workMeta and WorkBody plus WORK_TOP from src/web/components/workspace.dock.cards.tsx:23-24 and :155-192
     to src/web/components/workspace.dock.work.tsx (new). Update the import in workspace.dock.tsx:4.
   - Split test/web.workspace.dock.test.tsx: the Work tests (:50-56, :91-112, :135-152) go to test/web.dock.work.test.tsx (new);
     Running/Session/Team (:57-88, :114-133) go to test/web.dock.running.test.tsx (new); the shared fixtures are copied into each.
   - Check: `bun test test/web.dock.work.test.tsx test/web.dock.running.test.tsx test/web.workspace.dock.test.tsx && bunx tsc --noEmit` passes unchanged.

A — Work and order. Owns:
  workspace.dock.work.tsx, workspace.dock.tsx, src/web/lib/workspace.layout.ts,
  src/web/components/work.board.tsx (DEBT_LABEL only), test/web.dock.work.test.tsx, test/web.work.board.test.tsx.
  A1. workspace.dock.work.tsx: workSummary returns { needs: NeedRow[], doing: Step[], next: number, total }.
      NeedRow = { step?: Step; reason: string; tone: "warning" | "danger" }. The new WorkRow (a link reusing useTaskHref from work.board.tsx:27);
      the copy in §1; workMeta as in §1.
  A2. workspace.layout.ts:24 gets the new order; :27 titles session "This chat", files "Images".
      workspace.dock.tsx:69-76 uses TITLES[id] instead of string literals.
  A3. work.board.tsx:23 DEBT_LABEL becomes:
      "Not checked yet", "Not pushed", "Not in a release yet", "Tests skipped", "TODO notes added", "Waiting for you".
  Tests:
  - long title (200 characters) renders with line-clamp-2 and a title attribute;
  - zero counts never print ">0" or " 0 ";
  - a board with 5 review tasks shows 3 rows and "Needs you (5)";
  - no "Doing", "Next", "Review" or T-n in the visible text;
  - "Coder finished. Check it."; blocked with and without a why;
  - none of the "Not released"/"Unverified" labels appear in the dock;
  - empty states;
  - workMeta "All clear";
  - the order equals the new list.
  `bun test test/web.dock.work.test.tsx test/web.work.board.test.tsx test/web.sidebar.drag-tags.test.ts test/web.workspace.dock.widgets.test.tsx`

B — Running, Team, This chat. Owns:
  workspace.dock.cards.tsx, workspace.dock.team.tsx, workspace.activity.tsx (BotChip row mode only),
  test/web.dock.running.test.tsx, test/web.workspace.dock.test.tsx, docs/ux.md (glossary row).
  B1. RunningBody/runMeta as in §1; BotChip row mode: name (role) · time on line 1, "Working on <task>" with line-clamp-2 on line 2.
      Chip mode stays unchanged (the strip).
  B2. TeamCard: faces row, sentence lines, teamMeta "2 working · 7 free"; the working list is dropped.
  B3. SessionBody/sessionMeta copy; "—" for unknown cost.
  Tests:
  - 200-character task text;
  - zero working prints no "0 working";
  - the team sentence for 0/1/2/3+ working;
  - the paused line;
  - "Max is not working right now";
  - "—" cost.
  `bun test test/web.dock.running.test.tsx test/web.workspace.dock.test.tsx test/web.dock.overflow.test.tsx`

C — Browser, Manager chats, Contacts. Owns:
  workspace.dock.browser.tsx, workspace.dock.threads.tsx, workspace.dock.contacts.tsx,
  test/web.dock.browser.test.tsx, test/workspace.dock.threads.test.tsx, test/workspace.dock.contacts.test.tsx.
  C1. browserMeta: 0 → "", n → "n open", n ≥ cap → "n open (max cap)"; seenStarterText "Unknown" → "outside claude-manager";
      the "Detected" chip becomes the sentence.
  C2. scopeText, the paused text and the review link copy.
  C3. Mine/Friend and the Allow/Stop messages labels.
  Tests: the new strings, browserMeta(0,8) === "", a 120-character thread title and a contact name keep min-w-0/truncate.
  `bun test test/web.dock.browser.test.tsx test/workspace.dock.threads.test.tsx test/workspace.dock.contacts.test.tsx`

After merge: `bunx tsc --noEmit`, then the tester checks at 280 px and 390 px with worst-case text (the T-488 rule).

## 5. Risks and rollback
- In team chats Running may not list every bot that Team showed as working (not verified that run.bots covers paused or other-manager bots).
  If it doesn't, keep Team's working list and drop Running's instead.
- Hiding cleanup items from the dock may hide an unpushed branch from the owner; the board still lists it.
  If he wants it, add one muted line later.
- A saved custom order keeps the old placement; the owner must press Reset.
- Rollback: each group is one merge commit; revert it. Step 0 is a pure move.

## 6. Questions for the owner
- Decided by the manager (2026-12-19): Review counts as "Needs you", same as the Tasks page.
