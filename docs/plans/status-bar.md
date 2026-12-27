# A thin status bar, and a left list that belongs to the projects (T-2000)

The owner: the block under the Workspace's left list squeezes the project list. Drop what is not needed, move the rest to a thin
bar at the bottom of the window as other apps have, and drop the Central row, because Central is in the main menu already.

Two pieces, built side by side: **A** the bar, **B** the left list. "Wide" means the `lg` width and up.

## Where each thing goes

| Today, under the left list | Now |
| --- | --- |
| Central row | gone; its "waiting for you" is a badge on Central in the main menu |
| Tasks, My requests | gone (main menu); beside the chat: the chat header's "More" menu |
| Claude status | the bar, left |
| Fold button of the chats | the bar, left ("Chat history"), Workspace only |
| Archived, Archive older chats… | the "…" menu at the top of the list |
| New chat | right end of the "Projects" heading line |
| What's new, update, system status (sidebar footer) | the bar, right |

## A. The bar

1. Wide only, on every page, chat pages included. Under that width it is not rendered and the phone stays as it is (drawer and
   its footer too). 28 px high, top border, `bg-background`, text-xs, a landmark named "Status bar" / "Bilah status". Buttons fill
   its height and have hover, focus ring and a tooltip above.
2. It lies under both the icon sidebar and the page, full window width, always visible. One CSS variable `--status-bar` (0px,
   1.75rem when wide) is subtracted wherever a height is the window's: sidebar, page column, Workspace, Inbox, sticky side lists,
   session view. The page's own footer (cost, bind note) stays in the page. What is fixed to the window's bottom (toasts,
   reminder bars, companion, recording and speech pills, selection bars) moves up by the variable. Full-screen dialogs may cover it.
3. Left: the Claude connection, icon in its tone and `authStatus` text. A click opens the sign-in sheet when `sheet` is true,
   else Settings › Claude Code. The bar opens the sheet itself (lazy), on every page. A sign-in change made anywhere shows
   everywhere without a reload: `useAuth` shares one state for the tab and keeps its return shape. Then, on /workspace only, the
   "Chat history" / "Riwayat chat" toggle: `History` icon, `aria-expanded`, `aria-controls={CHATS_PANEL_ID}`,
   `data-chats-toggle`, tooltip with ⌥H.
4. `useChatsPanel` is a shared store (`useSyncExternalStore`) with the same return type and storage keys. Nothing saved: the
   panel starts closed. A saved "open" or "closed" is kept.
5. Right: an available update (only when there is one), What's new ("Yang baru") with its unread mark, system status (icon, tone,
   the status word alone while the sync is fine, plus the sync summary while it is connecting, failed or stalled; the click opens
   today's details popover, upward, which has the last sync's age). When wide these leave the sidebar footer, which keeps Settings and the
   theme button. The phone's drawer keeps all.
6. Central in the main menu gets a small count badge like its neighbours: what waits for the owner from Central itself. Its
   accessible name says it in words. None at 0.

Cases:
1. 1440 wide, /workspace → bar at the bottom, message box fully visible above it, the page itself does not scroll.
2. 1440 wide, a long page such as Settings → page scrolls, bar stays, last line reachable.
3. 1023 px and 390 px → no bar, layout as before.
4. Signed out → "Not signed in · Sign in", a click opens the sheet; after signing in the bar changes by itself.
5. Custom endpoint → its text and tooltip, a click goes to Settings › Claude Code.
6. Status still being read → a skeleton.
7. ⌥H, the bar's button or the list's button → all show the same state; remembered after a reload.
8. Nothing saved → closed; saved "open" → open.
9. Central has 2 waiting → badge 2; 0 → none; other managers' don't count.
10. A narrow wide window with long Indonesian texts → they truncate; nothing wraps or overlaps.
11. A toast or reminder bar → above the bar, not over it.
12. The host is not reachable → the system status in the bar says so.

Wrong if: two scrollbars; something hidden behind the bar; a status shown twice when wide; the bar polls the server on its own.

## B. The left list

1. The Central row goes everywhere (drawer, strip and compact too). Central's own page is unchanged.
2. When wide the whole foot block goes.
3. "New chat" moves to the right end of the "Projects" heading line: icon and text, same `data-new-chat`, same link (project in
   view), tooltip with ⌘⇧O; the line gets no taller. It exists once on screen: the chats panel's header no longer has it.
4. The icon row's "…" menu gets as its last group "Archived chats" (`Archive`) and "Archive older chats…" (`ClockArrowDown`,
   only when editable, off without a project). "Archived chats" opens the panel if closed, on the archive, focus on its search;
   the panel's header then says "Archived" and has a visible "Back to chats" button. The "older" dialog and its Undo toast work
   with the panel closed.
5. A closed panel takes zero height: no header, no divider. Open: a header with a close button (`X`, "Close chat history", ⌥H in
   its tooltip, `aria-controls`), the project's name and the compact toggle; then search and list as today. The divider and its
   saved height keep working; with no saved height the projects take up to 62% when wide. Closing from inside with the keyboard puts the focus on `[data-chats-toggle]`, else on "…".
6. Tasks and My requests beside the chat: if nothing else opens those two, both become entries in the chat header's "More" menu
   (same icons and words, checked while open).
7. Not wide: one slim line at the very bottom (44 px to touch) with "Menu" (`SHELL_MENU_EVENT`) and a "Chat history" toggle
   (`History`, `aria-expanded`, `data-chats-toggle`), and the Claude status only when `authStatus` has `sheet: true`.
8. The compact 52 px version follows the same rules: New chat at the top, no Tasks, My requests or status; the faces stay.
9. Indonesian: "Riwayat chat", "Chat arsip", "Kembali ke chat". Words, props and code left unused go. The icon row's other
   buttons stay as they are.

Cases:
1. 1440×813, panel closed → heading line with New chat, then projects to the bottom of the window.
2. Panel open → tree and chats share the height; the divider drags; the saved height is kept.
3. "…" › Archived chats with the panel closed → it opens on the archive; Back to chats → chats; another project → its chats.
4. "…" › Archive older chats… with the panel closed → the dialog, then result and Undo are visible.
5. ⌘⇧O with the panel closed → a new chat of the project in view.
6. No project in view → New chat works as today; "older" is off.
7. Read-only dashboard → no "Archive older chats…".
8. 390 px → latest chats, projects, the slim line; signed out → the sign-in shows; signed in → it doesn't.
9. A very long project name in the panel's header → it truncates; the close button stays visible.
10. Selecting several chats and archiving them → as today, with Undo.

Wrong if: something he could do there has no way left; New chat is there twice; a closed panel still takes a row.
