# Terminal card: one stream, and four small faults (T-2598)

Result of the independent review of the split terminals and the Terminal card. The owner reads this dashboard over a
mobile network, so a stream that is sent twice costs him time and data.

## What is wrong now

`src/web/components/workspace.dock.terminal.tsx` (`useTail`) opens its own `ManagersSocket` and subscribes to every shell of the
project. So:

- with the Terminal panel open, every byte of every shell is sent twice; with the card enlarged (`ExpandedBody` in
  `workspace.dock.tsx` draws a second body) three times;
- every return of the card into view sends a full snapshot (up to about 340 KB) of every shell again.

## The design

1. **One connection.** The card uses the page's shared socket (`useManagersSocket()` from `lib/use.managers.ts`). Its own
   `ManagersSocket`, the `term-` page id and the `retryNow` on its own socket go away ("Try again" calls `retryNow` of the shared one).
2. **Counted shells.** `shSubscribe(id)` / `shUnsubscribe(id)` in `lib/managers.socket.ts` are counted like `fsSubscribe`: the
   first take sends `shsub`, the last one gives `shunsub`. A view that only needs the picture again does not take: split that off as
   its own method (for example `shRefresh(id)`: sends `shsub` again for a shell that is already taken, no count). `ShellView`
   (`workspace.shell.view.tsx:147`) calls `shSubscribe(id, true)` today without ever giving it back and leans on `useShells`; it
   becomes `shRefresh` (or takes and gives back; pick one and say why). `useShells` gives back exactly what it took, also on a
   project change.
3. **Only the shown shell.** The card takes the one shell it shows, not all. "Automatic" picks by the time of the last output, which
   `GET /api/workspace/shells` already returns per item as `lastOutputAt` (ms or null; add it to the web type `ShellInfo` as optional).
   While the card is on screen it re-reads the list every 5 s; `sh.data` that arrives anyway (panel open, or the shown shell) counts at
   once. `pickShell`, `HOLD_MS` and his saved choice keep their meaning.
4. **The panel's screen is reused.** A small module `lib/terminal.live.ts` keeps `shell id -> xterm` for every xterm that is fed by the
   shared stream. `ShellView` puts its own there once it is made and removes it when it goes (only if the entry is still its own); it
   wins over an entry of the card. The card reads the lines from the live xterm when there is one. Only when there is none it makes
   its own (scrollback `TAIL_SCROLLBACK`, never opened in the page), registers it, takes the shell and asks for one snapshot. A second
   card body (enlarged) then finds the first one's xterm and asks for nothing.
5. **Short absence costs nothing.** Out of view or in a hidden browser tab the card keeps its take for 30 s and then gives it back;
   back within 30 s: no snapshot, the lines are right at once. Closed card or unmounted: given back at once.
6. The card still never sends `shin` or `shresize`.

## Cases

| # | Situation | Expected |
|---|---|---|
| 1 | Panel closed, card open, 12 shells | one `shsub` (the shown shell), one snapshot |
| 2 | Panel open first, then the card | no new `shsub`, no snapshot; the panel's terminals do not reset, blink or change size |
| 3 | Card first, then the panel | the panel draws every shell whole; the card goes on showing lines, never empty in between |
| 4 | Panel closed again while the card is open | the shown shell goes on; only that one stays subscribed |
| 5 | Card closed while the panel is open | the panel's stream goes on, no `shunsub` |
| 6 | Card enlarged | no second stream; closing the enlarged one stops nothing |
| 7 | Out of view 10 s, back | no `shsub`; out of view 40 s: `shunsub`, and one snapshot on return |
| 8 | Automatic: another shell prints while the shown one is held 5 s | after the hold the card moves to it: one `shunsub`, one `shsub` |
| 9 | Connection lost and back | the shared socket subscribes again by itself; the card is right again and the "connection lost" line goes |
| 10 | The shown shell is closed | the next one by the rule, its xterm is disposed |
| 11 | Another project is opened | nothing of the old project stays subscribed |
| 12 | A full-screen program (vim) runs in the panel, the card opens | the program gets no resize |

## The four small faults (same branch)

- `test/web.dock.since.test.tsx:47`: the expected card order lacks `terminal`; add it where the default order has it.
- `workspace.dock.terminal.tsx` `useWatching`: `IntersectionObserver` (and `document` in the initial state) may be missing (test DOM,
  old browsers): then the card counts as on screen. All `web.dock` test files must pass when run together in one command.
- `workspace.shell.tsx:169,185`: `canDrag` turns false when the only other shell ends in the middle of a drag; the handlers go away and the
  dragged tab stays half transparent. Keep the handlers while `drag.shell === s.id`.
- `workspace.shell.view.tsx` `createShellLink.size` (line 54): a view in a hidden browser tab takes the size when the holder's connection
  drops. Take it only when the page is visible; when it becomes visible and nobody holds the size, take it then.
- `workspace.dock.terminal.tsx`: when xterm cannot be loaded the card stays on "Loading". Show the card's error state with "Try again",
  which loads it again.

## As built, where it differs from the plan

- An xterm is read only once its snapshot is drawn (`Live.ready`). Until the panel's is, the card goes on with its own; that is what keeps
  it from being empty in between (case 3). The card's own xterm is shared by a count, not put in the panel's map.
- When the panel's view goes while the card stays (case 4), the card sends `shunsub` and `shsub` as a pair: one page has one take per
  shell, and only `shunsub` lets go of the size the panel held, which another page may be waiting for.
- "Who printed last" is compared by the host's clock only. Output on the shared connection counts as newer than all known times.
- On an automatic change the old shell stays drawn until the new one's first picture is there (case 8).
- `ShellView` asks with `shRefresh`, not a second take: `useShells` already holds one take per listed shell.
- xterm's next try asks under another address (`&again=N`): a browser may remember a failed `import()` by its address.

## Found on screen, same branch

- "Go to terminal" left the focus on the button when the terminal was already the current one. Every `select` is now a request the
  view answers with one focus, so a press on the current tab moves into its terminal too.
- The icon sits at the right edge of the card's head row: its `ml-auto` was on the button inside the tooltip's box, where it does nothing.
