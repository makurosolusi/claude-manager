# What the owner sees: split, drag and the Terminal widget (slices 3 and 4)

Belongs to terminal-layout-t2598.md; the amendments there win. The owner's words, translated: "a feature to split vertical and horizontal, move it up, down and sideways just by dragging, so that it is flexible and I decide it myself" and "a widget that shows the active terminal so that I need not look at or open the terminal again and again, with a button or icon to go to the terminal, and I can choose which terminal is shown, but the default is perhaps the first terminal or the active one".

The owner uses the dark theme, Indonesian, a wide Chrome window on a Mac, often over a slow network. He dislikes double buttons, extra text and anything he has to learn first.

## Slice 3: split and drag in the panel

### One source of truth
The layout decides which shell is in focus and which ones are shown. Everything that selects a shell today ("+ New", the shortcut for a new terminal, "Show" in a crash notice, a click on a tab) goes through the layout. The shell in focus is the one the suggestion chips, the context menu and the unseen marks follow; every SHOWN shell counts as seen, not only the one in focus.
`sync` and `writeLayout` run only after the list of shells was really read: an empty list during loading or after a failed read must never collapse or overwrite the remembered layout.

### Drawing
- All `ShellView`s stay flat siblings keyed by shell id in one box with `position: relative`; `rects` gives each its place. A move changes style only. The xterm element of a shell must be the same DOM node before and after every split, move and join.
- One pane looks exactly as today: strip, "New", Minimize, Maximize. Nothing new is visible until he uses it, except in the menus.
- More panes: every pane has its own strip with its tabs and a small "+" (tooltip "New terminal"). Minimize and Maximize appear once, in the strip at the top right.
- The strip of the pane in focus is clearly the active one (text and tab at full strength, the others muted). No coloured frame around a pane.
- Too small (`fits` is false) or phone: only the pane in focus, all tabs in one strip; the tree is kept and comes back when there is room.

### Dragging a tab
- HTML5 drag and drop (needed later to drag between windows), pattern of `workspace.dock.reorder.ts`. Private data type `application/x-cm-terminal`; the plain text is empty, so dropping on a text box writes nothing.
- While dragging, the landing place is shown as one translucent area: half of the pane (left, right, up, down) or the whole pane (join). The tab strip shows a line at the place between two tabs.
- A half without room (`roomFor`) is not offered: there the area shows "join" instead.
- Escape, or letting go outside, changes nothing and leaves no area behind.
- xterm must not swallow the drag: during a drag a transparent layer lies over the panes.
- After the drop, a live region says what happened ("Moved api to the right" / "api dipindah ke kanan").

### Divider
5 px, cursor `col-resize` or `row-resize`, drag changes the share live (the terminals fit when the pointer rests, as RESIZE_DEBOUNCE_MS does today), double-click or Enter makes both halves equal, arrow keys move it 16 px, `role="separator"` with `aria-orientation` and `aria-valuenow`. Same look as the divider in `workspace.split.tsx`.

### Menus and keys
- The terminal's right-click menu gets after "Rename": Split right, Split down, Move left / right / up / down (only the ones that change something), Join panes (only with more than one pane). The same menu opens by right-click on a tab, without the entries that need a selection. Each entry shows its key. An entry without room is off and says why ("Not enough room").
- Keys come from `layoutKey`, only with the focus in the terminal area. They are listed in the shortcuts dialog (`shortcuts.list.ts`).
- "Split" opens a new terminal in the new half. When starting it fails, no empty half is left behind.
- The menu's words are English only today; make all of its entries follow the interface language through `words(en, id)`, with these: Salin, Tempel, Pilih semua, Bersihkan, Tanya manager, Sebut ke manager, Ganti nama terminal, Bagi ke kanan, Bagi ke bawah, Pindah ke kiri / kanan / atas / bawah, Gabungkan bagian, Ruangnya tidak cukup.

### "Go to terminal"
The page listens with `onTerminalShow`: it opens the side panel on the Terminal tab and shows that shell, also when the panel was never open or still loads its list.

## Slice 4: the Terminal widget

- A card `terminal` in the Overview, placed after `now` in `DOCK_CARD_IDS`; title "Terminal" in both languages; icon `SquareTerminal`. It is a tile like the others: closed it says one line, open it shows the lines.
- **Head:** the terminal's name (cut, whole in the tooltip), its state in words with a mark: running, ended, failed with its code; the agent's name when an agent opened it; a port.
- **Lines:** the last 8 lines that are not blank, monospace, never wrapped (cut at the right, whole in the tooltip of the line), in the terminal's dark or light colours but plain text. A click on them opens the terminal.
- **Reading:** an xterm that is never opened (`new Terminal(...)` without `open`), at the shell's own size from `sh.snapshot` and `sh.size`, scrollback 200. It never sends `shin` or `shresize`. Prove this first with a small test in a real browser page or in bun; when it cannot parse without `open`, stop and report.
- **Which one, automatic:** the shell whose output came last, held 5 s before it switches; without any output since opening: the shell that is active in the panel (`readLayout`), else the first. Agent logs count too.
- **Choose:** a small menu at the name lists all terminals (scrolls from 8 on) with "Automatic" on top; a choice is remembered per project (`cm-terminal-widget:<root>`); when that terminal is gone it is automatic again, silently.
- **Button:** one icon "Go to terminal" / "Buka terminal" calls `goToTerminal(shell)`. No second button for the same.
- **States:** none: "No terminal yet" / "Belum ada terminal" with "New terminal" / "Terminal baru"; loading; running without output: "Waiting for output" / "Menunggu keluaran"; ended: the lines stay; connection lost: the lines stay, with the same note the other cards use.
- **Cost:** its own connection, open only while the card is open AND on screen AND the tab is visible; closed otherwise. xterm is loaded only then. Nothing of it may enter the first load (`test/web.bundle.test.ts`).
- Drawing at most 4 times a second, however fast the output.

## Looking at it
A separate dashboard, never the owner's (port 5757):
```sh
T=/tmp/claude/term-<slice>; mkdir -p $T
bun scripts/seed.demo.ts $T/.claude
HOME=$T CLAUDE_CONFIG_DIR=$T/.claude CLAUDE_MANAGER_HOME=$T/.cm CLAUDE_MANAGER_DEV_POLICY=1 bun src/cli.ts dashboard --port <port>
```
Port 5861 for slice 3, 5862 for slice 4. Run it in the background and stop it at the end. Look with `claude-manager browser open "http://127.0.0.1:<port>/#/workspace" --profile t2598-<slice> --task "terminal layout"`, then `browser snapshot -i`, `browser shot`; close your browser at the end. Dark theme, language Indonesian. Pictures go to `/Users/bip/Projects/claude-manager/dist/proof-t2598/`.
