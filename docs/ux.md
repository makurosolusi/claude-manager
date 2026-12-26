# UI/UX standard

The dashboard must be usable by someone who has never read the docs. Defaults are safe, common fixes take one tap, and nothing asks the user to understand claude-manager internals. All UI text is written in English and Indonesian through `words(en, id)`; in Indonesian, sentences are Indonesian while menu and tab names and common computer terms stay English.

This standard describes what `src/web` does today and what reviewers enforce. Where code and this page disagree, fix the code or open a change to this page.

## Sources

| Source | URL | Used for | Checked |
|---|---|---|---|
| Nielsen, 10 usability heuristics | https://www.nngroup.com/articles/ten-usability-heuristics/ | principles, feedback, error handling | 2026-11-29 |
| WCAG 2.2 (Level AA) | https://www.w3.org/TR/WCAG22/ | accessibility | 2026-11-29 |
| GOV.UK Design System, styles and components | https://design-system.service.gov.uk/ | writing, error messages, patterns | 2026-11-29 |
| GOV.UK, writing for GOV.UK | https://guidance.publishing.service.gov.uk/writing-to-gov-uk-standards/tone-of-voice/ | plain language | 2026-11-29 |
| Material Design 3 | https://m3.material.io/ | touch targets, snackbar and undo, states | 2026-11-29 |
| Apple Human Interface Guidelines | https://developer.apple.com/design/human-interface-guidelines/ | destructive actions, hit targets | 2026-11-29 |


## 1. Principles

1. **Plain language.** Use the words the user already knows. Internal terms stay in code (see the glossary).
2. **One primary action.** Each card has at most one filled `default` button. The rest are `outline`, `ghost` or `link`.
3. **Progressive disclosure.** Show the common path first. Put rare options under "Advanced".
4. **Safe defaults.** The default choice is the safe one. Risky options are never preselected.
5. **Undo over confirm.** Apply at once and offer Undo. Confirm only when an action cannot be reversed (section 4).
6. **Visible feedback.** Every action shows pending, done or failed. Nothing changes silently.
7. **Consistency.** Same thing, same word, same component, same place. Reuse `src/web/components` before adding a new pattern.

## 2. Writing

Follows GOV.UK content guidance and Nielsen heuristic 2 (match the real world).

- **Sentence case** everywhere: "Allow reviewer to push", not "Allow Reviewer To Push". Proper names keep their case (Claude Code).
- **Buttons are verbs that say what happens.** "Allow reviewer to push", "Stop service", "Empty trash". Never "Apply", "Submit", "OK" or "Yes".
- **Short.** One idea per sentence, active voice, no "please", no exclamation marks.
- **No internal jargon.** Use the UI term from the glossary.

| Internal term | UI term |
|---|---|
| overlay | Temporary permission |
| authority, delegation | What managers may grant |
| policy, matrix | Protection (the one setting); Set by hand (an owner's cell) |
| audit, notice | What happened |
| control cap | Change this protection |
| escalate | (removed, do not show) |
| triage | (removed, do not show) |
| floor | (don't use; say what is blocked and why) |
| heartbeat | Last activity |
| context | Memory left |
| stalled | Stalled (with how long it has been idle) |
| archive | Archive (notes not loaded at start; found with search) |
| reaped | Sleeping |
| pinned | Default for this project |
| fork | Copy to a new manager |
| vault | Backup |

Add a row here in the same change that introduces a new internal term the user could see.

**Names, not ids.** Show the name (a manager's call name and project, a chat's title, what a job does), never an id, folder key or code.
A missing name is said in words ("a manager that is gone", "Untitled chat", "Scheduled job"). An id stays only in a copy action or a `title`.

**Errors say what happened, why, and how to fix it.** Pattern: `<What failed>. <Why>. <Fix>.`

- Good: "Could not save settings. The file changed on disk. Reload, then try again."
- Bad: "Error 409", "Something went wrong", "Invalid request".
- Put the fix next to the error as a button when one exists ("Reload"). Never show a stack trace or raw status code as the only message.

**Numbers, time and dates.**
- Under 7 days old: relative ("5 min ago", "Yesterday"). Older: absolute ("12 Nov 2026").
- Every time value has a tooltip with the exact local time. Use `<time dateTime=...>` with a `title`.
- Money is estimated and says so ("est. $1.20"). Say "not reported yet" for values that cannot be read, never `0`, `—` or blank.

## 3. Layout and disclosure

- **One primary action per card.** Put it bottom right of the card or dialog.
- **Advanced** options sit collapsed under a "Advanced" disclosure (`<details>`), closed by default.
- **Empty states** say "No X yet." and give a next step: "No managers yet. Start one to delegate work." plus a button when the user can act. In read-only mode, say what is missing and drop the button. Reference: `EmptyManagers`.
- **Destructive actions** sit apart from the others (own row or far end), use the destructive style (section 5) and never share a row with the primary action.
- Group by task, not by data model. Put the most common thing first.
- **Judge, don't list.** A page that shows a state opens with one sentence that judges it ("Within today's limit, $0.64 of $15.00"), then what is worth doing with the button that does it, then the details. No sentence when there is nothing to judge.
- **Colour only what needs attention.** A good or normal value is neutral.
- **A row is one sentence and one button.** What it is, how it stands, the one next step; the rest sits in "⋯". Repeated events fold into one row with a count.
- **Zeros and blanks don't get a box.** Leave out a tile, section or row that holds nothing, or name the empty ones together in one line.
- **Numbers lead somewhere.** A tile that counts things filters or opens those things.
- **Open where the user left off** (last project, last note, last chat), and say so in the address.
- **One left edge.** Title, tabs and content start at the same x; a page may have a maximum width but is not centred.
- Keep page state in the URL hash, as the dashboard already does, so a reload or shared link restores the view.

## 4. Confirm vs undo

Based on Nielsen heuristic 3 (user control and freedom) and the Apple HIG and Material guidance to prefer undo for reversible actions.

**Confirm** only when the action is irreversible or loses data:
- Empty trash, delete sessions permanently, uninstall.
- Stop the service.

**Everything else applies immediately** and shows a success notice, "Done · Undo", for about 8 s (`NOTICE_AUTO_DISMISS_MS.success`). Archive, hide project and Protection edits follow this. Undo must restore the exact previous state.

**Confirm copy rules** (`ConfirmDialog`):
- **Title** names the action: "Empty trash?"
- **Body** names the consequence, and says what is not affected: "This permanently deletes 42 files (1.2 GB). Claude Code transcripts are not touched."
- **Confirm button** repeats the verb: "Empty trash". Never "OK" or "Yes".
- The cancel button says "Cancel" and has initial focus, so Enter never destroys anything.
- Pass `destructive` for data loss. Never add a confirm "just to be safe"; it trains users to click through.
- Dangerous but allowed edge cases need an explicit checkbox or typed word ("I understand"), as hiding the home folder does.

## 5. Components

| Need | Use |
|---|---|
| Main action on a card | `Button` `default`, one per card |
| Secondary action | `outline` (or `secondary`) |
| Toolbar, row or icon action | `ghost`, `icon-sm`; give it `aria-label` |
| Navigation-like text action | `link` |
| Destructive action | `destructive` button, or the `outline` + danger tone used by `ConfirmDialog` |
| Status or risk label | `Badge` or the tone classes in `lib/color.tokens.ts` (`TONE_CLASSES`) |
| Result of an action | `NoticeBar` |
| Irreversible action | `ConfirmDialog` |
| Extra info on hover or focus | `Tooltip` (never the only place a fact appears) |
| Data | `Table` inside a `Card` |

**Standard parts.** Use the shared part. If it is missing something, complete the shared part; never write a second one inside a card.

| Need | Shared part (`src/web/components/`) | Pattern it follows |
|---|---|---|
| Pagination | `Pager` (cards), `TablePagination` (tables), both drawn by `pagination.tsx` | Previous, clickable page numbers, next; current page filled and `aria-current="page"`; "…" jumps 5 pages |
| On/off switch | `Switch` (`ui/switch.tsx`) | Radix/shadcn Switch: `role="switch"`, busy spinner, reason when disabled, 44 px touch area |
| Filter chips | `FilterChips` (`filter.chips.tsx`), one choice | Toggle buttons with `aria-pressed` and counts; nothing when there is nothing to filter. `FacetFilter` (several choices) wears the same chip |
| Choose one in a form | `Select` (`ui/select.tsx`) | Native select with `label` as its name; never a bare `<select>` |
| Search box | `SearchField` (`search.field.tsx`) | `type="search"` with icon and clear button; Esc clears |
| Sort or choose one | `ChoiceMenu` (`choice.menu.tsx`) | Menu button: current choice checked, arrow keys, Esc and Tab close it |
| Row with a "⋯" menu | `CardActions` (`card.actions.tsx`) | One main action, the rest in an overflow menu |
| Page header | `PageHeader` (`page.header.tsx`) | Title (`text-title`) and actions on one row, description below; every page has one `h1` |
| Tabs | `ui/tabs.tsx` | ARIA tabs with arrow keys. An underline row means where you are in the app (the section strip, a record's own tabs); a pill group means a view inside the page (`variant="segment"`, or `PillNav` for links with `aria-current`). Never two underline rows |
| Dialog | `ConfirmDialog`, native `<dialog>` | Modal: Esc closes, focus returns |
| Popover | `ui/popover.tsx` | Opens from a button and takes focus; arrows, Home, End move in lists; Esc and outside click close; follows its button |
| Tooltip | `ui/tooltip.tsx` | Shows on hover and focus |
| Toast with Undo | `UndoToast` (`workspace.toast.tsx`), `NoticeBar` | Snackbar with one Undo |
| Table | `DataTable`, `ui/table.tsx` | Sortable headers, pagination below |
| Empty state | `EmptyState` | What is missing and the next step |
| Skeleton | `ui/skeleton.tsx` | Placeholder in the shape of the content |
| Fold | `ui/fold.tsx` | Disclosure with a chevron and `aria-expanded` |
| Row of facts | `StatStrip` (`kpi.card.tsx`) | One bordered strip, not separate cards; `empty` replaces it when every number is zero |
| Page verdict | `VerdictLine` (`verdict.line.tsx`) | Icon, one sentence, at most one action |
| Suggestion | `AdviceRow` (`advice.row.tsx`) | What, why, what it gains, one button, the rest in "⋯" |
| Row with one sentence | `SmartRow` (`smart.row.tsx`) | Name, sentence, actions; wraps on phones |
| Several agents in little room | `FaceStack` (`face.stack.tsx`) | Faces with a solid ring and "+N"; the names are its label |
| Selected state | `SELECTED*` (`lib/selected.style.ts`) | One blue tint for segments, chips, cards and toggles |
| Proof of finished work | `ProofCard` (`proof.card.tsx`) | Before and after side by side, one above the other on a phone, each whole; a tap opens the viewer, which steps between the two and zooms |

**Separating things.** Use a step in background, or space. A border or line is allowed only on a form control (WCAG 1.4.11), for focus, on a floating layer (menu, dialog), for a drop target while dragging, or with a reason written beside it. No coloured or thick side stripes: a selection is a tinted background with stronger text, and a state is a `StateBadge` icon with its words. A quoted block in Markdown keeps its one thin neutral line. A card is a background step (`bg-card` on the page, `bg-foreground/[0.04]` inside a card) and its rows stand apart by space and hover, never `divide-y`; a card that needs him has a tinted background (`bg-tone-warning-bg`) and an icon. `test/web.calm.surfaces.test.ts` guards this.

**Colour meaning** (use tone tokens, not raw colours):
- Red: deny or danger. Amber: ask or attention. Green: allow or ok. Muted: default or unset.
- Model-family and role hues are identity colours. Do not reuse them for status.
- **Never rely on colour alone.** Pair it with an icon or text: "Allow", "Ask", "Deny" with a matching icon, not a coloured dot.

**Agent avatars.** `AgentAvatar` (`components/agent.avatar.tsx`) is the round character with a role badge: manager (tie, briefcase), architect (hard hat, set-square), coder, reviewer, researcher, writer; every other agent gets the plain default. Role mapping lives in `lib/agent.avatar.ts`; the artwork reference is `docs/brand/agent-avatars.png`. Sizes: 20 px in dense rows, 32 px in cards and headers, 48 px on agent detail. Always put the role name next to it and pass `decorative` (hidden from assistive tech). Never show an avatar alone; an avatar without text keeps its `aria-label`.

**NoticeBar.** Tones: `success` (auto-dismiss 8 s, polite status), `info` and `warning` (stay until closed, polite), `danger` (`role="alert"`, stays). One notice per result, placed near the control that caused it. Include the fix in the message when there is one.

**Tables.** Sortable headers, sticky first column where wide, tooltips for exact values. They scroll inside their card (section 7). Provide search and filters before pagination gets deep.

**Empty, loading, error.** Every list and chart handles all three.
- Loading: a skeleton or "Loading…" with `role="status"`. No layout jump when data arrives.
- Error: say what failed, why, and add a "Try again" button.
- Empty: section 3.

**Tooltips.** Add detail, never required to complete a task. Must open on keyboard focus too. Touch users cannot hover, so key facts need a visible form.

**Edited dot.** A small dot marks a cell or field changed from its saved value. Pair it with an `sr-only` "Edited" label and a Revert action. Remove it on save.

## 6. Accessibility (WCAG 2.2 AA)

- **Contrast.** Text at least 4.5:1, large text and UI components (borders, icons, focus ring) at least 3:1 (WCAG 1.4.3, 1.4.11). Check both themes. Muted text still needs 4.5:1.
- **Keyboard.** Everything works without a mouse, in a logical order, with no traps (2.1.1, 2.1.2). Custom widgets follow the native keyboard model. Dialogs use native `<dialog>` and `showModal()`.
- **Visible focus** (2.4.7, 2.4.11). Use the repo convention on any custom interactive element:
  `outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring`
  `Button` and `Badge` already carry the `ring-[3px]` equivalent. Never remove an outline without a replacement.
- **Target size.** At least 44 px on touch (Apple HIG, Material 48 dp). WCAG 2.5.8 minimum is 24 px. Use `min-h-11` on small screens, for example `min-h-11 sm:min-h-0`. The small `Button` sizes (`xs`, `sm`, `icon-xs`) need that padding on phones.
- **Buttons in dock cards.** `xs`/`icon-xs` only, one line of actions per item (`CardActions`: main action, Ask, "⋯"); the 44 px comes from `TAP` and `TAP_ROW` (`card.actions.tsx`), not from a taller button.
- **Labels.** Every input has a visible `<label>` or `aria-label`. Placeholder text is not a label (3.3.2, 1.3.1). Icon-only buttons need `aria-label`, and decorative icons need `aria-hidden`.
- **Status changes.** Announce them with `role="status"` / `aria-live="polite"`, or `role="alert"` for errors (4.1.3). `NoticeBar` already does. Do not move focus for a plain notice.
- **Motion.** Respect `prefers-reduced-motion`. Use `motion-safe:` or `motion-reduce:` on transitions and animation. Nothing flashes more than 3 times a second.
  - Live status keeps one fixed slot; only its content changes.
  - No size or presence depends on scroll position.
  - Whole blocks move through `lib/move.ts`; never streamed text or history.
  - Hero only with a visible origin and destination; motion never blocks input.
- **Errors.** Identify the field in text, not only with a red border (3.3.1), and keep `aria-invalid` and a described-by message together.
- Don't use hover as the only way to reach a function (1.4.13, 2.5.1).

## 7. Responsive

- Test at **390 px** (phone) and **1440 px** (desktop), in light and dark.
- **No horizontal page scroll.** `document.documentElement.scrollWidth <= innerWidth`.
- **Tables scroll inside their card** (`overflow-x-auto` on the card body), never the page. Long cells truncate with a tooltip.
- **Nav is a drawer on phones.** The app has more than five destinations, so Material 3 calls for a drawer, not a bottom bar. Below 1024 px a menu button in the 48 px top bar (`aria-label` "Open menu", `aria-expanded`) opens a native `<dialog>` with the same grouped links. It closes on the backdrop, the X button, Esc and any navigation, and focus returns to the menu button. Rows are at least 44 px and the slide uses `motion-safe:`.
- **Menu button mirrors the Needs-you count**, so a waiting approval is visible with the drawer closed.
- **From 1024 px the nav is a sidebar** with five groups (Work, Team, Activity, Analytics, System; Settings is pinned at the foot): a 56 px icon rail at 1024 to 1279 px, and at 1280 px and up 240 px expanded or the rail, by the stored preference (`cm-sidebar`). In the rail, link labels stay for screen readers and show in a tooltip on hover and focus.
- **The page scrolls on the window**, never inside `<main>`, so sticky table headers sit at `top-12`, right under the top bar.
- Dialogs fit `calc(100vw - 2rem)`. Primary actions stay reachable without scrolling.
- Tap targets follow section 6. Spacing between adjacent targets is at least 8 px.

## 8. Feedback and state

- Every action shows **pending** (button disabled with "Working…" or the spinner), then **done** (NoticeBar `success`, with Undo when reversible) or **failed** (NoticeBar `danger`, with the fix).
- Keep the user's input on failure. Never clear a form that did not save.
- **Nothing changes silently.** Background changes, such as sync, auto-archive or a Protection change by another tab, are shown as a notice or a visible badge.
- Optimistic UI is fine only when Undo exists and a failure rolls back with a message.
- **Read-only mode** hides write controls and shows one "Read-only" chip in the top bar. Do not scatter disabled buttons with repeated explanations.
- Disabled controls that stay visible say why ("Needs the installed binary").
- Long work (scans, installs) keeps the page usable and reports progress in place.

## 9. Review gate

Reviewers answer every item with yes or no on each UI change. Any "no" needs a fix or a written reason.

1. Is all text in the reader's language (no English sentence on an Indonesian screen), sentence case, free of glossary terms marked removed or "don't use"?
2. Does every button say a verb that names what happens?
3. Does each card have at most one primary action?
4. Is the safe option the default?
5. Are rare options under "Advanced"?
6. Do empty states say "No X yet." with a next step (or none in read-only mode)?
7. Is `ConfirmDialog` used only for irreversible or data-losing actions, with title, body and confirm label following section 4?
8. Do reversible actions show "Done · Undo" and does Undo restore the previous state?
9. Does every error say what happened, why and how to fix it?
10. Does every action show pending, done and failed, with no silent change?
11. Is meaning carried by an icon or text as well as colour, using tone tokens?
12. Do text and UI contrast meet 4.5:1 and 3:1 in light and dark?
13. Does the whole flow work by keyboard with a visible focus ring, and do inputs and icon buttons have labels?
14. Are touch targets at least 44 px (`min-h-11`) at 390 px, and is motion reduced under `prefers-reduced-motion`?
15. Is there no horizontal page scroll at 390 and 1440, with tables scrolling inside their card?
16. Are times relative under 7 days, absolute after, with an exact-time tooltip?
17. Does read-only mode hide the controls and show the single chip?
18. Is each control the standard part of section 5, complete, in every state?
19. Did someone look at it on a real screen, at the narrowest place it appears, in light and dark?

**Attach screenshots** at 390 and 1440 (light or dark, both when colours changed) to the PR for every UI change, including empty, error and read-only states when touched. Run the page once with the keyboard only before asking for review.
