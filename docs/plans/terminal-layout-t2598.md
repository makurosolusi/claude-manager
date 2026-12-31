# Terminals arranged freely: split, drag, widget, own window (T-2598)

31 December 2026. Wishes of the owner: split vertical and horizontal, move terminals by dragging, a widget that shows the active terminal, a terminal in its own window by button or drag and back again. Designed by the architect, checked against the code and amended by the manager; the amendments win.

## Amendments by the manager
1. **Taking the size.** `shresize` gets an optional `claim: true`, sent only when the owner clicks, focuses or types in a view. Without `claim` the host takes the size only from the holder, or when nobody holds it; from anyone else it is ignored, not refused. So two views that both see "nobody" cannot steal from each other.
2. **Replies of xterm.** A view sends what xterm produces only while it holds the size (set at once on focus, before the host answers) and never while a snapshot is still being written.
3. **Words.** "Panel" already means the side panel. A part of the split area is "bagian" in Indonesian and "pane" in English: Bagian sebelumnya / berikutnya, Gabungkan bagian.
4. **Tab strips.** One pane: the strip as today. More panes: each has its own strip with its tabs and a small "+"; Minimize and Maximize stay once, in the strip at the top right.
5. **Every pane says which one is in focus**, by its tab strip, not by a frame around everything. New terminals open in the focused pane.
6. **Undo.** After a drop or a join, Cmd/Ctrl+Z is not taken (it belongs to the program); dragging back or the menu undoes it.



## Recommendation
| Option | Size | Verdict |
|---|---|---|
| **Own code** | about 700 lines, 5-8 KB gzip (estimate), lazy | **Pick.** Fits all cases; we maintain the tree, dividers and drag |
| dockview 8.11.1 (React 16.8-19) | core 101 KB gzip | Its popout is run by the opener page, so a dashboard reload is a risk; xterm in it is unproven |
| react-resizable-panels 4.28.2 | not verified | Dividers only; nesting remounts xterm on moves |

**No remount:** all `ShellView`s stay flat siblings keyed by shell id, placed absolutely over rectangles from a pure `rects(tree)`. A move changes only style. The one resize that follows makes vim, less and claude redraw.

## Layout (`src/web/lib/terminal.layout.ts`, new, pure)
```ts
type Pane = { kind:"pane"; id:string; tabs:string[]; active:string|null }
type Split = { kind:"split"; id:string; dir:"row"|"column"; ratio:number; a:Node; b:Node }
type Node = Pane | Split
type Layout = { v:1; root:Node; focus:string }
```
- **Actions:** `sync(ids)`, `move(shell,pane,"center"|"left"|"right"|"up"|"down",index?)`, `split(pane,dir,newShell)`, `select`, `focus`, `ratio`, `equal`, `join(pane)`.
- **Storage:** `cm-terminal-layout:<rootId>` in localStorage. Bad data gives one pane. No migration.
- **Gone shell:** `sync` removes it and collapses an empty pane.
- **Join:** tabs go to the neighbour; nothing ends.
- **Agent or log shell:** a background tab in the pane already holding agent shells, else the focused pane. It never splits, selects or takes focus.
- **Limits:** a pane is at least 240 x 120 px. An edge without room is not offered, so a fifth split works only where it fits. At 320 px only up/down splits.
- **Too narrow, or phone:** the focused pane only, all tabs in one strip; the tree is kept.
- **Two dashboard tabs:** read at load, written on own change, never followed live. The last change is what the next load gets.

## Sizes between viewers (host change)
The place he last focused or typed in holds the size.
- The host sends `sh.size {id, cols, rows, holder:"you"|"other"|null}` on change, and `null` when the holder unsubscribes or its socket closes.
- `shresize` takes the hold. A view sends it only on focus or click, when it is holder, or when nobody is and it is visible.
- Others draw at the shell's size, clipped with scroll, and send no replies. The widget never sends anything.
- Logs have no PTY, so each view fits alone.
- After a replay into a full-screen program at an unchanged size, send rows-1, then rows, to force a redraw.
- An old host without `sh.size` behaves as today.

## Window
- **Page:** `#/terminal?root=&shell=&pop=1`, with its own socket and xterm, so a dashboard reload does not touch it.
- **Open:** `window.open(url, "cm-term-<id>", "popup,width=900,height=600")` without `noopener`. `null` means blocked: nothing moves and a toast says so.
- **Presence:** the window holds a Web Lock `cm-term:<root>:<shell>`. The panel finds windows with `locks.query()` and queues for the same lock. Close, crash or reload releases it, and the terminal is back. No heartbeat.
- **Messages:** a `BroadcastChannel` carries `here` and `back`.
- **Window reload:** back in the panel briefly, then away again on `here`.
- **Second window for one shell:** no lock within 1 s, so it says so and closes.
- **Dashboard restart:** the shell is gone (404), so the window closes, or says "ended" if it cannot.
- **Panel place:** the tab stays, with "In another window" and "Bring back".

## Widget (Overview card `terminal`)
- **Content:** name (cut, full in tooltip), running or exit code, agent badge, port, and the last 8 non-blank lines. An unopened xterm at the shell's size parses them.
- **Automatic (default):** the shell with the latest output, held 5 s between switches; else the active one; else the first.
- **Pin:** picking one pins it per project; a gone pin returns to automatic.
- **Buttons:** "Go to terminal" (panel tab, or its "In another window" place) and a scrolling picker.
- **States:** none ("No terminal yet", New), loading, waiting for output, exited (lines stay), offline.
- **Connection:** its own `ManagersSocket` with `useShells`, open only while the card is open and on screen.

## Keys and words
Active only with focus in the terminal area, outside the rebindable table, because that treats Cmd and Ctrl alike and Ctrl+D ends a shell.

| English | Indonesian | Mac | Win/Linux |
|---|---|---|---|
| Split right | Bagi ke kanan | Cmd+D | Ctrl+Shift+D |
| Split down | Bagi ke bawah | Cmd+Shift+D | Ctrl+Shift+E |
| Previous / next pane | Bagian sebelumnya / berikutnya | Cmd+[ / ] | Ctrl+Shift+[ / ] |
| Move to new window / Bring back | Pindah ke jendela baru / Kembalikan ke sini | Alt+Shift+O | same |
| Move left, right, up, down | Pindah ke kiri, kanan, atas, bawah | Alt+Shift+K, then arrow | same |
| Join panes | Gabungkan bagian | Alt+Shift+X | same |
| Make halves equal | Samakan ukuran | Enter on divider | same |

Other words: In another window / Ada di jendela lain; Go to terminal / Buka terminal; Automatic / Otomatis. Moves are announced through a live region. Split by key or menu opens a new shell in the new half.

## Slices
Paths are under `/Users/bip/Projects/claude-manager`. Each ends with `bunx tsc --noEmit` and `bun test` on its named tests.

**1. Size holder and safe replay** (parallel with 2)
- Files: `src/server/workspace.shells.ts`, `src/server/workspace.shells.frames.ts`, `src/server/managers.types.ts`, `src/web/lib/managers.socket.ts` (add `sh.size`; resend a size on reconnect only if holder), `src/web/components/workspace.shell.tsx` (replies off until `write` calls back; holder rule).
- Tests: `test/workspace.shells.test.ts`, `test/workspace.shells.web.test.ts`: two sockets, holder leaves, replay sends no `shin`.
- Picture: vim in two dashboard tabs; the clicked one fits.

**2. Pure layout** (parallel with 1)
- New: `src/web/lib/terminal.layout.ts`, `src/web/lib/terminal.layout.keys.ts`, `src/web/lib/terminal.goto.ts` (`onTerminalShow`, `goToTerminal`, copied from the video store).
- Tests, new: `test/terminal.layout.test.ts`, `test/terminal.layout.keys.test.ts`: five panes, 320 px, gone shell, bad storage.
- Picture: none.

**3. Split and drag in the panel** (after 1 and 2; parallel with 4)
- Files: `src/web/components/workspace.shell.tsx`, new `workspace.shell.view.tsx` and `workspace.shell.panes.tsx` beside it, `src/web/components/terminal.menu.tsx`, `src/web/components/workspace.panel.tsx`, `src/web/pages/workspace.page.tsx` (listen to goto), `src/web/lib/workspace.shells.ts` (every shown shell counts as seen), `src/web/lib/shortcuts.list.ts`.
- Reuse the drag pattern of `workspace.dock.reorder.ts` and the divider keys of `workspace.split.tsx`.
- Tests: `test/web.terminal.menu.test.tsx`, `test/workspace.shells.web.test.ts`, new `test/web.terminal.panes.test.tsx` (same xterm node after a move).
- Picture: five terminals, one in vim, landing place shown; 320 px; phone.

**4. Widget** (after 1 and 2; parallel with 3)
- New: `src/web/components/workspace.dock.terminal.tsx`, `src/web/lib/terminal.tail.ts`.
- Files: `src/web/lib/workspace.layout.ts`, `src/web/components/workspace.dock.icons.ts`, `workspace.dock.data.tsx`, `dock.expanded.body.tsx`.
- Tests: new `test/terminal.tail.test.ts`; `test/web.dock.work.test.tsx`, `test/web.dock.widgets.state.test.tsx`, `test/web.bundle.test.ts`.
- Picture: none, exited, 12 terminals, long name, blank tail.

**5. Window by button and key** (after 3)
- New: `src/web/pages/terminal.page.tsx`, `src/web/lib/terminal.windows.ts`.
- Files: `src/web/app.routes.tsx`, `src/web/app.tsx` (no frame for this page), `workspace.shell.tsx`, `workspace.shell.panes.tsx`, `terminal.menu.tsx`, `shortcuts.list.ts`.
- Tests: new `test/terminal.windows.test.ts` with fake locks: closed, reloaded, blocked, dashboard reload.
- Picture: window beside the panel's "In another window".

**6. Drag out and in** (after 5)
- Files: `workspace.shell.panes.tsx`, `terminal.page.tsx`, `terminal.windows.ts`.
- `dragend` is not a user gesture in the HTML standard, so a slow drag may be blocked. Then show a toast with "Open window".
- Tests: `test/terminal.windows.test.ts`, `test/web.terminal.panes.test.tsx`.
- Picture: both directions.

## Risks and rollback
- The `ShellView` change is the largest; revert slices in reverse order. A leftover layout key is harmless.
- Another browser cannot see the lock; the size rule still keeps both usable.
- Opening the card loads up to 256 KB per shell once.

## Not verified
- An unopened xterm 6 parsing text; slice 4 proves this first.
- Browsers giving the page Cmd+D and Cmd+[ ]. The menu always works.
- Popup permission after a drag, per browser.
- Lock release on a crash: expected from the standard, not tested.
- Whether the Overview stays visible beside an open panel, and which docs page describes the Terminal tab.

## Questions for the owner
None.

**Sources:** [dockview popouts](https://dockview.dev/docs/core/groups/popoutGroups/), [npm registry](https://registry.npmjs.org), [bundlejs](https://deno.bundlejs.com), [VS Code terminal](https://code.visualstudio.com/docs/terminal/basics), [Warp panes](https://docs.warp.dev/terminal/windows/split-panes.md), [iTerm2](https://iterm2.com/documentation-one-page.html), [HTML user activation](https://html.spec.whatwg.org/multipage/interaction.html), [Web Locks](https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API)