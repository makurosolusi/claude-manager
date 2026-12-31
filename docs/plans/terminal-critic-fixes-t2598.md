# Terminal: four repairs after the first look (T-2598)

A person who opens the Terminal tab sees no way to split it, two buttons that seem to belong to one pane but act on the whole panel, a card whose "go" button looks like its title icon, and the floating avatar on top of a menu button. Two independent pieces of work.

## A. Strip, panel bar and card

**A1. A visible split button.**
- In every pane's strip, right after "+": one `IconButton` with `Columns2` (`size-7`, icon `size-3.5`, like "+" beside it). Label: "Split terminal" / "Bagi terminal".
- It opens the existing `ContextMenu` under the button (`at` = the button's left and bottom) with exactly two entries: the menu's own "Split right" and "Split down", with their icons, keys and the "Not enough room" reason. Take them from the same function as the right-click menu (`arrangeItems` in terminal.menu.tsx): split that function so both menus share the entries, no copied texts. The first of the two has no separator above it here.
- It splits the pane it stands in: the terminal in front there (`front` in `strip`).
- Closing the menu without a choice puts the focus back on the button. After a choice the new terminal has the focus, as today.
- Not shown: on a phone (`phone`), and when the pane has no terminal in front.
- When the panel is too narrow to show the panes side by side (`alone` with more than one pane), it stays and both entries carry the reason, as in the right-click menu.
- With one pane, "+ New" keeps its word; the split button stands after it.

**A2. Minimize and maximize move up to the panel's own bar.**
- They act on the whole panel, so they stand in the panel's top bar, left of the X and right of the divider: `divider · Minimize · Maximize · X`. Same icons, labels, pressed state and behaviour as today; the size of the X beside them.
- Only while the Terminal tab is in front and only where they exist today (from 1024 px).
- `ShellTab` loses `max`, `onMax`, `canMax`, `onMin` and the `corner` code; the words move with the buttons. `PanelTabBar` gets one optional prop for what stands before the X (a node), so it knows nothing of terminals. The browser tab keeps its own button.
- In a narrow panel (its smallest width) the tabs, the divider and the three buttons fit on one line; nothing is cut or wraps.

**A3. The card's go button.** `ChevronRight` in place of `SquareTerminal`, `size-3.5`, as the closed cards have. Label, tooltip, size and target stay.

**Words** in the tests, docs and `changes/terminal-split.new.md` follow the new places (it says how to split: the button first, then the right-click menu and keys).

## B. The avatar stays out of the way

File: `src/web/components/companion.layer.tsx`; its rules are pure functions with tests in `test/web.companion.test.tsx`.

**B1. Beside the chat whenever the chat is visible.** Today `columnRight` ignores a side panel that begins in the left half of the page (meant for full-page views). A maximized panel leaves the chat 320 px, so the avatar lands on the terminal's text. New rule: a panel counts when the part of the column left of it is wide enough to stand in: at least 240 px. A full-page view (begins at or near the column's left edge) still does not count.
- 1440 px page, column 56–1440, panel from 377: right edge 377, the avatar stands over the chat column, above the message box.
- Panel from 1000: as today. Panel of width 0: does not count. Panel at 10 in a column from 0: does not count.
- With the message box's stack as wide as the chat column, the avatar stands above it, never on it (the existing `dodgeComposer`).
- A place the person dragged it to stays his.

**B2. The Overview as a drawer.** In a narrow window the Overview covers the page and the avatar stands on the cards' "…" and grip buttons. The people chat's box already solves this with `data-companion-clear="beside"`: beside the box when there is room, else inside it and off every control. Give the drawer's Overview the same mark (not the docked one).
- The drawer scrolls and its content is taller than the window: the free places are searched only in the part that is on screen, and controls outside the window do not count. Do this where the area is measured, so every marked page gains by it.
- Full-width rows and tiles may be covered when no other place is left (`data-companion-row=""`), small buttons never.
- While the drawer is scrolled, the avatar does not jump on every step: it moves only when it covers a control, at the existing once-a-second check.
- 320 px and 390 px: the avatar covers no "…", no grip, no "go" button, no close X. 1000 px with the drawer open: it stands beside the drawer.
- Closing the drawer: back to its usual place.

## Pictures wanted (dark, Indonesian, realistic data)
1. The strip with the split button and its open menu, one pane and three panes.
2. The panel's top bar with the two moved buttons, 1440 px and the narrowest panel.
3. The card with `>`; with a stopped terminal; with none; with a very long line; its open list of terminals.
4. 320 px: the Overview with the open Terminal card and the avatar clear of it.
5. The maximized split with the avatar over the chat.
6. A tab in mid-drag with its landing area; the tab's right-click menu.
