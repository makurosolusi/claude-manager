# Rules of the terminal layout (slice 2 of terminal-layout-t2598.md)

Pure functions: no React, no DOM apart from localStorage. Every function takes a layout and returns a new one, or the SAME object when nothing changes. Never change the input.

## Types
Exactly as in the plan: Pane {kind, id, tabs, active}, Split {kind, id, dir, ratio, a, b}, Layout {v: 1, root, focus}. `dir: "row"` = beside each other, `"column"` = above each other. `ratio` = the share of `a`, 0.1 to 0.9. Ids come from a counter over the ids in the tree, never random.

## src/web/lib/terminal.layout.ts
- `emptyLayout()`: one empty pane.
- `sync(layout, shells)`, shells = `{id, owner?: unknown, kind?: "log"}[]`: gone shells leave, an emptied pane collapses into its neighbour, the last pane stays even when empty. A new shell of the owner goes to the focused pane as its last tab and is not selected, except in a pane without an active tab. A new shell with `owner` or kind "log" goes to the first pane that already holds such a shell, else to the focused pane, as a background tab.
- `move(layout, shell, pane, side, index?)`, side = "center" | "left" | "right" | "up" | "down". To "center" of its own pane without index: nothing changes; with index: reorders. The only tab of a pane to an edge of that same pane: nothing changes. A moved shell is active and its pane has the focus.
- `split(layout, pane, side, shell)`: a new shell in a new pane on that side, focused.
- `select(layout, shell)` (also focuses its pane), `focusPane(layout, pane)`, `setRatio(layout, splitId, ratio)`, `equalize(layout, splitId)`.
- `join(layout, pane)`: its tabs go to the end of its neighbour's (the first pane of its sibling); the neighbour keeps its active tab and gets the focus.
- `neighbour(layout, pane, side)`, `cyclePane(layout, 1 | -1)`, `paneOf(layout, shell)`, `panes(layout)` in reading order.
- When the active tab leaves a pane, the tab to its right becomes active, else the one to its left.
- `rects(layout, width, height, gap)`: per pane `{id, x, y, w, h}` and per split its divider `{id, dir, x, y, w, h}`, whole pixels, no overlap, no hole. `gap` = the divider's thickness.
- `roomFor(layout, pane, side, width, height, gap)`: false when a half would be under 240 px wide or 120 px high.
- `fits(layout, width, height, gap)`: false when any pane is under that size; the screen then shows only the focused pane.
- `dropSide(rect, x, y)`: the outer quarter of each side gives that side (the nearest edge wins in a corner), the inside gives "center".
- `readLayout(root)` / `writeLayout(root, layout)`: localStorage key `cm-terminal-layout:<root>`. Broken JSON, another version, a doubled shell id, a wrong type, more than 64 levels or storage that throws gives `emptyLayout()`, never an exception.

## src/web/lib/terminal.layout.keys.ts
`layoutKey(event, mac)` gives `{kind: "split", side}`, `{kind: "cycle", by}`, `{kind: "window"}`, `{kind: "move"}`, `{kind: "join"}` or null, after the table "Keys and words" in the plan. Alt combinations compare `event.code`, because Alt changes `event.key` on a Mac. Ctrl+D without Shift always gives null: it ends a shell.

## src/web/lib/terminal.goto.ts
`onTerminalShow(cb: (shell: string | null) => void)` returns the unsubscribe. `goToTerminal(shell)` calls every listener and returns whether there was one.
