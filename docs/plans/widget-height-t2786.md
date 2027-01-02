# The height of a widget card (T-2786)

His words: "pada setiap widget card buat tingginya bisa disesuaikan ketika terbuka ada min height dan max height juga". The picture shows the Connection card with an arrow along its right side, from its head to its bottom edge.

## What he gets

Every open card of the Overview has a grip on its bottom edge. Drag it and the card follows the pointer. What no longer fits scrolls inside the card. Nothing has to be set first: a card he never touched is as tall as what it holds, as today.

## The rule

- **What is sized is the body** (below the head band), so the head always stays whole. Kept per card in this browser, like the column's width: `localStorage["cm-workspace-dock-heights"]` = `{"connection": 220}` in px.
- **Limits.** Smallest 96 px of body (about three lines), largest 80% of the window's height, never above 900 px. The kept number is clamped again at use: a smaller window makes the card smaller, a larger one gives his height back.
- **Real height, not a ceiling.** Dragged taller than its content, the card is that tall. He dragged it; a grip that stops following the pointer looks broken.
- **Back to automatic:** double-click the grip, or "Automatic height" in the card's "⋯" menu (there only while a height is set). "Reset" in Customize widgets clears all of them too.
- **Keyboard:** the grip is a focusable separator. ↑/↓ 16 px, Home the smallest, End the largest, Enter automatic.
- **Touch:** the same grip, 16 px tall for a finger.
- **Folded card:** no grip; the height waits until it is open again. The large layer (Expand) keeps its own size.
- **Everywhere the same:** block or tile, docked column or drawer, every card id. In the video card the picture keeps its own shape and scrolls like any other content.

## Looks

The bottom edge: a short pill in the middle (32 × 4 px, 40 px wide for a finger, rounded, `bg-muted-foreground/50`), always seen; on hover, keyboard focus and while dragging it takes the ring colour. `cursor: row-resize` on the whole page while dragging, as the width handle does with `col-resize`. No text selection while dragging.

A body of a set height fades its content out at an edge that hides more (the outer 8 px fully, opaque from 40 px); an edge with nothing hidden is not faded.

## Words

| | English | Indonesian |
|---|---|---|
| Grip's name | Resize {title} | Ubah tinggi {title} |
| Hint | Drag to change the height, double-click for automatic | Seret untuk mengubah tinggi, klik dua kali untuk otomatis |
| Menu | Automatic height | Tinggi otomatis |
