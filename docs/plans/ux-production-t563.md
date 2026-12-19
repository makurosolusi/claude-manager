# T-563 UX overhaul plan: production-grade and "smart" dashboard

Goal: make the daily surfaces (Workspace header, Overview dock, the Notes/Reminders/Jobs floats, Tasks, Browser, nav) proactive and informative, at the level of Linear, Vercel or Raycast, using the existing Tailwind v4 tokens.
Constraints: no new dependencies; Jobs history and "Send now" belong to T-562; files stay under 500 lines (src/web/ui.tokens.css:2); things work with zero setup.
Assumptions: Tailwind 4.3 (package.json:33); there is no `--duration-*` theme namespace, so durations are numeric utilities (https://tailwindcss.com/docs/theme).

## Recommendation
Build one "panel family" pattern and apply it to Notes, Reminders and Jobs. Each panel has: a quick-action bar, then "Now" (due or running), then "Upcoming", then "Earlier today", then a teaching empty state with one-click examples. Add a pinned "Next up" card on the Overview, made of pure rules over data the page already fetches. Everything reuses existing helpers; the only server change is one excerpt column for notes.

## 1. Audit: top 15, worst first
1. The panels are dead ends. They show only current items and no history. reminders.float.tsx:38 loads `status:"open"` only; the empty states at reminders.float.list.tsx:82 and jobs.float.list.tsx:41 are plain text. (Empty state, information scent.) Fix: add an "Earlier today" section built from REMINDER_HISTORY_PATH entries of type `due`/`done` since midnight; replace the text with EmptyState plus example chips.
2. The Reminders add form has no quick times, no parse preview and no repeat option (reminders.float.list.tsx:41). (Affordance, feedback.) Fix: a chip row from `snoozePresets`/`DUE_PRESETS` (reminder.form.model.ts:11,20) and a live DueChip preview reusing `splitQuickAdd` the same way reminder.quick.add.tsx:34,77 does.
3. "Send to Telegram" is always on, and only a hint shows when Telegram is not linked (reminders.float.list.tsx:25,49). (Defaults.) Fix: default the checkbox to `linked !== false`; when unlinked, show a "Link Telegram" link instead of the checkbox.
4. Note rows: "Unknown" author for notes older than author tracking (notes.author.tsx:35, notes.author.ts:42); "6 h ago" and "Created Dec 19" both shown (notes.list.tsx:45-47); "Untitled note" (notes.view.ts:61); no body preview (notes.index.ts:122 does not select the body). (Density, scent.) Fix: hide the chip when there is no author, show one relative time with the full timestamps in a tooltip, show a 2-line excerpt, and use the excerpt's first line as a fallback title.
5. A full-width primary "New note" button dominates the Notes panel (notes.float.tsx:109). (Hierarchy.) Fix: a compact outline button with a "+" icon in the search row, plus the N shortcut.
6. The tag chips don't read as filters (notes.list.tsx:70-79). There is no hover quick action and no Today/Earlier grouping. (Affordance.) Fix: a "Filter:" label and a × on the active chip; hover or focus actions Pin, Copy link and Trash; group by Pinned, Today, This week, Earlier.
7. Notes copies the panel shell instead of reusing it (notes.float.tsx:59-118 duplicates workspace.float.shell.tsx:34-66). (Consistency.) Fix: give FloatPanel `back` and `title` props, and make Notes use it.
8. The Overview has no priority: 12 equal widgets (workspace.dock.tsx:73-90). (Hierarchy, next best action.) Fix: a pinned "Next up" card (smart feature 1).
9. The Overview empty states are passive text with no action: workspace.dock.jobs.tsx:54, workspace.dock.reminders.tsx:47, workspace.dock.browser.tsx:190, workspace.dock.work.tsx:87, workspace.dock.cards.tsx:119. Fix: compact EmptyState with one action each (New browser, Add reminder, New job).
10. Loading is shown as text: jobs.float.tsx:45, reminders.float.tsx:63, workspace.dock.jobs.tsx:79, workspace.dock.reminders.tsx:85, workspace.dock.browser.tsx:189. (Feedback.) Fix: `Skeleton rows={3}` (ui/skeleton.tsx:11).
11. Errors have no Retry: jobs.float.tsx:43, reminders.float.tsx:61, workspace.dock.jobs.tsx:78, browser.page.tsx:149,152. Fix: one InlineError with Retry, following the pattern at tasks.view.tsx:100.
12. Live state does not show itself. A running job is a static "Running now" (workspace.dock.jobs.tsx:45), with no elapsed time and no pulse. (Live status.) Fix: a LiveDot plus "Running 2m 14s" from `JobRun.startedAt` (job.types.ts:55), ticking each second only while a job is running.
13. Feedback is inconsistent. There are two toast systems (toaster.tsx 8 s at the top right, workspace.toast.tsx:5 10 s and sticky); undo is shown inline in the Tasks attention strip (tasks.attention.tsx:139); the Browser page uses an inline success NoticeBar that shifts the layout (browser.page.tsx:147). Toasts do not pause on hover (notice.bar.tsx:21). Fix: one Toast for success and undo, paused while hovered or focused.
14. The Tasks page stacks five strips before the list: toolbar, status chips, Needs you, Last activity, Analytics (tasks.view.tsx:82-99). The filtered empty state has no action (tasks.view.tsx:104). (Progressive disclosure.) Fix: put Last activity and Analytics in an "Insights" `<details>` that is closed by default below lg; add "Clear filters" or "New task" to the empty state.
15. Density is uneven and there are no motion or elevation tokens. A detected-browser row is 7 lines with the same sentence repeated on every row (workspace.dock.browser.tsx:125-131). Shadows are picked ad hoc (shadow-2xl at workspace.float.shell.tsx:53, shadow-lg at command.palette.tsx:123). FOCUS strings are copied locally (workspace.dock.jobs.tsx:17, workspace.dock.browser.tsx:21). The 11 px eyebrow headings are typed by hand (reminders.float.list.tsx:85, command.palette.tsx:72, shell.sidebar.tsx:62). Fix: the token delta in section 2; 2-line rows with the explanation in a tooltip.

## 2. Design system delta (src/web/ui.tokens.css)
- **Type:** add `--text-eyebrow: 0.6875rem` (11 px), line height 1rem, used uppercase with tracking-wide. Use at most 3 sizes per panel: ui (13), meta (12), eyebrow (11). Titles use text-sm font-medium.
- **Spacing:** 4 px grid. Panel padding p-3; gap-4 between sections, gap-1 inside a section. List rows are min-h-10 on desktop and `min-h-touch` on phones; keep the existing hit/touch tokens.
- **Color roles:** only the existing tone-* colors. Live = info, due or needs you = warning, failed = danger, done = success, idle = muted-foreground. Each view has exactly one filled primary button; everything else is outline or ghost.
- **Elevation:** `--shadow-raised` (cards on hover), `--shadow-overlay` (menus, popovers), `--shadow-floating` (floats, palette, toasts). In dark mode, add `ring-1 ring-border` instead of a heavier shadow.
- **Motion:** `--ease-out-quick: cubic-bezier(.2,0,0,1)`, `--ease-in-quick: cubic-bezier(.4,0,1,1)`. Durations: 120 ms for hover and press, 200 ms to enter (opacity plus translate-y-1 via `starting:`, as toaster.tsx:72 already does), 150 ms to exit, 250 ms for layout and expand. Always wrap in `motion-safe:`. Under reduced motion there is no pulse or slide, but countdowns still update.
- **New components:**
  - `PanelSection` (new src/web/components/panel.section.tsx): eyebrow title, count, optional action, children.
  - `LiveDot` (new src/web/components/live.dot.tsx): tone, a motion-safe ping, sr-only text.
  - `EmptyState` gains `examples?: {label; onClick}[]` and `secondary?: EmptyAction`. Rule: say what the place is for, what fills it, and offer one click.
  - Next best action: a `Suggestion` shape like workspace.suggest.ts:13, with at most 2 actions and a Dismiss that is remembered per session.
  - Skeletons: three `h-10` rows inside lists; never the text "Loading…".
  - Toasts: undoable actions always use Toast with `action: Undo`, stay 8 s (ACTION_TOAST_MS), and pause on hover or focus.
  - Hover quick actions: shown on hover or focus-within at sm and up; always visible on `(hover:none)` devices; each target is 44 px or more on phones.

## 3. Smart features (data sources)
1. **Overview "Next up":** a due reminder offers "Done / Snooze 1h" (`isDueNow`, reminders.client.ts:25); a failed job offers "Retry / Open" (`useJobsWithRuns` lastRun, workspace.floats.use.ts:74; `jobAction("run")`, jobs.client.ts:54); pending approvals offer "Review" (the NeedsBadge source); memory under 20% offers "New chat" (`contextLeft`, SessionData); a browser idle for 30 min or more offers "Stop" (`BrowserSession.lastAction`, `requestStop`).
2. **"Earlier today" in each panel:** reminders from REMINDER_HISTORY_PATH entries `due`/`done` (reminder.types.ts:31); notes grouped by `updated`; Jobs runs come from T-562.
3. **Quick-time chips, live parse preview and Repeat:** `snoozePresets` and `splitQuickAdd` (reminder.time.ts); Repeat creates a Telegram job via `jobBody` (job.form.model.ts:77) with `type:"telegram"`.
4. **Smart defaults:** Telegram on only when linked (`useTelegram`); "When" left empty shows "next session" in the preview, as QuickAdd:82 does.
5. **Note excerpts and first-line titles:** `substr(n.body,1,200) AS excerpt` in COLS (notes.index.ts:122) and `excerpt?` on NoteMeta (notes.types.ts:25). No schema change, because the body is already indexed (notes.index.ts:21).
6. **Palette actions and recents:** "remind me … in 1h" parsed with `splitQuickAdd` and posted with `writeReminder`; "note: …" via `createNote`; New job, New browser, Open Jobs; when the query is empty, show the last 5 opened items from localStorage (palette.sources.ts:93).
7. **Live running jobs:** LiveDot plus elapsed time from `JobRun.startedAt`; the header button pulses while `badges.jobs.running > 0` (workspace.floats.use.ts:123).
8. **Keyboard in panel lists:** J/K to move, Enter to open, D for done, S for snooze, P for pin; a footer hint line shows the panel shortcut (REMINDERS_SHORTCUT, etc.).
9. **Actionable Tasks empty state:** "Clear filters" calls `go({...f, q:"", statuses:[], manager:"", agent:""})`; "New task (N)" calls `setCreating(true)` (tasks.view.tsx:62).

## 4. Waves (at most 4 parallel; files are not shared within a wave)
**Wave 0: T1 Primitives.** Files: src/web/ui.tokens.css, src/web/components/empty.state.tsx, panel.section.tsx (new), live.dot.tsx (new), src/web/components/notice.bar.tsx (pause on hover). Tests: test/web.ui.primitives.test.tsx and test/web.ui.toast.test.tsx.

**Wave 1**
- **T2 Reminders panel and widget.** Files: reminders.float.tsx, reminders.float.list.tsx, workspace.dock.reminders.tsx, src/web/lib/reminders.recent.ts (new, pure `todayLines(history, now)`), reminders.recent.tsx (new). Covers audit 1, 2, 3 and features 2 and 4. Tests: test/web.workspace.reminders.test.tsx, test/web.dock.reminders.test.tsx, test/reminders.recent.test.ts (new).
- **T3 Notes panel and API excerpt.** Files: src/notes/notes.index.ts, src/notes/notes.types.ts, src/web/lib/notes.view.ts, notes.list.tsx, notes.author.tsx, notes.float.tsx, workspace.float.shell.tsx, workspace.dock.notes.tsx. Covers audit 4–7 and feature 5. Tests: test/notes.index.test.ts, test/notes.api.test.ts, test/web.notes.float.test.ts, test/web.notes.author.test.tsx, test/web.dock.notes.test.tsx.
- **T4 Overview "Next up".** Files: src/web/lib/overview.suggest.ts (new, pure), workspace.dock.next.tsx (new), workspace.dock.tsx. The card is pinned outside Customize, so DockCardId does not change and there is no migration. Covers audit 8 and feature 1. Tests: test/web.overview.suggest.test.ts (new), test/web.workspace.dock.test.tsx.
- **T5 Palette.** Files: src/web/lib/palette.sources.ts, src/web/lib/palette.verbs.ts (new), command.palette.tsx. Covers feature 6. Tests: test/palette.match.test.ts and test/palette.verbs.test.ts (new).

**Wave 2** (T6 starts only after T-562 is merged)
- **T6 Jobs panel.** Files: jobs.float.tsx, jobs.float.list.tsx, workspace.dock.jobs.tsx. EmptyState with the EXAMPLE_JOBS chips (job.form.model.ts:179), skeleton, Retry, LiveDot and elapsed time. Covers audit 10–12 for Jobs and feature 7. Tests: test/web.workspace.jobs.test.tsx and test/web.dock.jobs.test.tsx.
- **T7 Overview density.** Files: workspace.dock.browser.tsx, workspace.dock.work.tsx, workspace.dock.cards.tsx, workspace.dock.threads.tsx. Covers audit 9 and 15. Tests: test/web.dock.browser.test.tsx, test/web.dock.work.test.tsx, test/web.dock.running.test.tsx.
- **T8 Tasks.** Files: tasks.view.tsx, tasks.attention.tsx (undo moves to Toast). Covers audit 14 and feature 9. Test: test/web.tasks.view.test.ts.
- **T9 Feedback.** Files: src/web/pages/browser.page.tsx, workspace.toast.tsx (TOAST_MS becomes ACTION_TOAST_MS, same look). Covers audit 11 and 13. Tests: test/web.browser.page.test.tsx, test/browser.page.t4.web.test.tsx.

**Wave 3**
- **T10 Keyboard.** Files: src/web/lib/list.keys.ts (new); adopt it in reminders.float.list.tsx, jobs.float.list.tsx, notes.list.tsx.
- **T11 Header live state.** Files: workspace.floats.tsx (pulse on running jobs).
- **T12 Repeat chip.** Files: reminders.recent.tsx plus a repeat.chip.tsx (new).

Visual QC for every task: widths 280, 390 and 1440 px; no horizontal overflow; targets 44 px or more below sm; light and dark themes; `prefers-reduced-motion` (no pulse or slide); keyboard focus visible.
Run: `bun test <the task's tests>` and `bunx tsc --noEmit`.

## Risks and rollback
- Polling: "Earlier today" adds one history fetch per panel open. Fetch it only while the panel is open, with limit 20.
- Next up noise: allow at most 3 suggestions, each dismissible. Roll back by removing one line in workspace.dock.tsx.
- Excerpt: the field is optional, so older clients ignore it. Roll back by reverting COLS.
- T-562 conflicts: T6 waits for its merge.
- Each task is its own branch; revert per task.


## Owner questions: manager decisions (2026-12-19)
1. Reminder Repeat: yes. It creates a telegram job, the only repeat mechanism today, labelled as a repeating reminder.
2. Next up: pinned above the widgets, with a collapse toggle; hidden when there is nothing to do.

## Owner addition (2026-12-19): long lists are capped
Every widget and panel list that can grow (Work, Reminders, Jobs, Notes, Manager chats, Contacts, Threads, Files/Images, Running, Team, Browser, run history, Telegram) shows at most N items (widgets 5, panels 20). Below them is a "Show more (N left)" button that loads the next page in place; in a widget, a "See all" link opens the full page. The cap is shared in Wave 0 as `useShowMore`/`<ShowMore>`; each Wave 1-2 task applies it to its own lists, with a test of the cap and the button.
