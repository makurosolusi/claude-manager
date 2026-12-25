# Standard parts, and a check nobody can skip (T-1522)

The owner, 25 Dec: the pager in the cards is a bare "1–5 of 12 ‹ ›". A standard one has page numbers you can click. He asked for a way to
make the standard hold every time, maybe through QC or the reviewer.

Why it happened: `docs/ux.md` had no entry for a pager, so nothing said which part to use; two pagers grew side by side
(`pager.tsx`, `table.pagination.tsx`); and a UI change could be reported done after reading its diff, without anyone looking at the screen.
So there are two parts: the pagination itself, and a check that holds in every project.

## A. One pagination

`src/web/components/pagination.tsx` draws every pager. `Pager` (cards) and `TablePagination` (tables) keep their props and use it, so callers do not change.

- Previous, page numbers, next. Every number is a button that opens that page. The current page is marked by more than colour (filled, `aria-current="page"`).
- All numbers when they fit in 5 places. More pages: always 5 places, so buttons do not move under the pointer: `1 2 3 … 9`, `1 … 5 … 9`, `1 … 7 8 9`. Tables may use 7 places.
- "…" is a button too: it moves 5 pages, never past the gap it stands for (as Ant Design). Its name says the page it opens.
- The list goes on beyond what was read (`more`): the numbers known so far, then an inert "…", and Next stays on.
- Cards: 24 px buttons (`xs` height), touch area 44 px through the shared `TAP` rules in `card.actions.tsx`. The range ("1–5 of 12") keeps its `role="status"`.
  At 255 px the whole pager fits without overflow: range and buttons on one line when they fit, else the range on its own line.
- Tables: as now, also with numbers on a phone (today the numbers are hidden below `sm`), first/last buttons only where there is room.
- Previous/next at the end stay focusable (`aria-disabled`). `menu` mode keeps its `menuitem` roles.
- A guard test: no other file in `src/web` may build a pager (a "previous page"/"next page" word pair, or `ChevronLeft` with `ChevronRight` outside a short list with reasons such as calendar, lightbox, timeline).

`docs/ux.md` section 5 gains the table "Standard parts": need, our one shared part, and the pattern it follows, for pagination, filter chips, row with a "⋯" menu, tabs, dialog,
popover, tooltip, toast with Undo, table, empty state, skeleton, fold. Rule: use the shared part; missing or incomplete: complete the shared part, never a second one in a card.
Section 9 gains two items: "Is each control the standard part of section 5, complete, in every state?" and "Did someone look at it on a real screen, at the narrowest place it appears, in light and dark?".

## B. The check that holds in every project

Text alone did not hold, so the report check (`src/verify`) enforces it.

1. **Screen check.** A worker report that changed interface files (`.tsx .jsx .vue .svelte .css .scss .less .html`, not tests, stories or docs) gets `screen: true` and needs verification.
   Reading the diff or running tests no longer clears it. What clears it: after the report, the manager opened a picture of the screen (a successful Read of a png, jpg or webp),
   or a reviewer or tester whose brief cites the report opened one and reported no FAIL. One look clears every interface report made before it. `[unverified r-…]` still clears it, so the owner is told plainly.
   The label says `needs: screen` and the block reason says "look at the changed screen (screenshot) and compare it with the standard pattern".
   A record without interface files behaves exactly as before. Old records without the field read as false.
2. **Foundation line** (reaches every manager, worker, custom and hired agent): "Build every screen part as the best-known products do: the complete standard pattern with all its states, never a bare minimum."
3. **Coder**: reuse the project's shared part; name in the report the standard pattern each new or changed control follows.
4. **Reviewer**: a UI diff is compared with the project's own standard and the well-known pattern for that control; a home-made or incomplete control is P1 and sends the work back.
5. **Tester**: every UI check looks at real pictures at the narrowest width, phone and desktop, light and dark, and compares with the pattern; "works but bare" is a FAIL.
6. **Manager**: a UI brief names the pattern to follow; nothing with a screen is called done before a picture was opened.

What the owner must do: nothing.
