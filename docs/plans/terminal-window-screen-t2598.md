# A terminal in its own window (slices 5 and 6)

Belongs to terminal-layout-t2598.md (sections "Window" and "Slices"); where they differ, this page wins. The owner's words, translated: "I want to
make it into a new window by pressing a certain button and bring it back again, or by dragging it out and putting it back in".
He uses Chrome on a Mac, dark theme, Indonesian, often over a slow network. He dislikes double buttons and extra text.

## Slice 5: by button, menu and key

### In the panel
- **Button:** one icon in each part's strip, after the split button: `SquareArrowOutUpRight`, "Move to a new window" / "Pindah ke jendela baru". It takes the
  terminal in front in that part. The same is in the menu (after Rename, before Split) and on Alt+Shift+O. Not on a phone and not without a terminal.
- **While it is away:** its tab stays where it is, with a small window mark instead of the state mark. Its place shows one centred compact state:
  "In another window" / "Ada di jendela lain", with "Bring it back" / "Kembalikan ke sini". That button becomes
  "Show the window" / "Tampilkan jendelanya", which brings that window to the front; only in the tab that opened it (a browser ignores a window that raises itself),
  another tab offers "Bring it back" alone. The layout keeps its place, so it returns to where it was.
- "Go to terminal" of the Overview card, and "Show" in notices, bring the window to the front when the terminal is away; in another tab they open the panel at the terminal's place.
- Splitting, dragging and renaming other terminals work as before. An away terminal can be moved to another part, renamed and closed as usual; closing
  asks as usual and the window then says "Ended".
- The panel's xterm of an away terminal keeps its text but takes no size, no focus and sends nothing.

### The window
- Address `#/terminal?root=<id>&shell=<id>&pop=1`. `src/web/main.tsx` decides before the app is drawn: this address draws only the terminal window. None of the
  app's parts runs there: no side bar, no voice, no reply sounds, no notices, no companion, no offers, no kept view (`writeTab`, `keepScroll`).
- One bar of 36 px: the terminal's name (cut, whole in its tooltip), its state as on the tab, the agent's name when an agent opened it, and on the right one
  button: `PanelRightClose` with "Bring back" / "Kembalikan" (whole name "Bring back to the dashboard" / "Kembalikan ke dashboard"; the word goes under 260 px width). Below it the terminal fills the window.
- The browser window's title is "<terminal> · <project>", so that he finds it in Mission Control.
- Right-click menu as in the panel, without the entries for places and for the open chat. The same keys for copy, paste and clear.
- Theme and language follow the app, also when he changes them in the other window.
- The window gets the focus and the typing at once, holds the size while it is used, and draws again after its size changed.

### States of the window
| State | What he sees |
|---|---|
| Loading | plain background, then the terminal; no flash of the app |
| Connection lost | the lines stay, the bar says so with the words used elsewhere; it comes back by itself |
| The program ended | the lines stay, "Ended" with the code |
| claude-manager restarted, the terminal is gone | the lines stay, "Ended"; it never closes by itself |
| Signed out, device removed | the same page as the app shows for it |
| The address opened by hand for a terminal that is already in a window | "This terminal is already in another window" / "Terminal ini sudah ada di jendela lain", with "Use it here" / "Pakai di sini" |
| Pop-ups blocked | nothing moves; one notice with "Open window" / "Buka jendela": "The browser blocked the window. Allow pop-ups for this page." / "Browser memblokir jendelanya. Izinkan pop-up untuk halaman ini." |

### Rules
- **Who has it:** the window holds a Web Lock `cm-term:<root>:<shell>` as long as it lives. The panel knows from `navigator.locks.query()` and by waiting for the same lock:
  when it gets the lock, the window is gone (closed, crashed) and the terminal is back at once, with the focus only when he pressed "bring back".
- A `BroadcastChannel("cm-terminal-window")` carries `here` (the window has the lock) and `back` (either side asks).
  Bring back: the window lets go and closes itself (`window.close()` works, since a script opened it).
- **Opening:** `window.open` runs in the click itself, before anything is awaited, with the name `cm-term-<shell>` and `popup,width=…,height=…` (the size of the part it had,
  at least 640x400, at most the screen). The panel marks the terminal as away only after `here`; after 5 s without it, it stays in the panel.
- **To the front:** the reference of the opener, else `window.open("", "cm-term-<shell>")`, only while the lock is held and only in the tab that opened it
  (`cm-term-opened` in its `sessionStorage`), so no empty window can open.
- Reload of the dashboard: finds the lock, shows "In another window". Reload of the window: it is back in the panel for a moment at most.
- Two dashboards on two devices: only this browser's windows count; the other device goes on showing the terminal (sizes as already built).
- A browser without Web Locks: no button, no menu entry, no key. Web Locks need a secure page, and so does the microphone, which he uses on the
  dashboard over the network: so they exist where he works, and no second way is built.
- **Voice:** a page that says hello is counted by `src/server/voice.relay.ts` as a place that can speak. The terminal window must never be chosen to read a reply, hold the microphone or count as "he is
  looking at the chat".
- Nothing of it enters the first load (`test/web.bundle.test.ts`, `test/web.budget.test.ts`).

### Two steps
1. **The window** (first): `src/web/lib/terminal.window.ts` (address, lock, channel; pure parts apart from the browser's), the page drawn by `main.tsx`, its states, the
   voice rule on the server. It can be tried by opening the address by hand.
2. **The panel**: button, menu entry, key, the away state, "bring back", "show the window", the card and the notices.

### Looking at it
Pictures (dark, Indonesian): the panel with the button; the window beside the panel with "Ada di jendela lain"; the window with vim; the ended state; a narrow window.

## Slice 6: drag out and back in

The button, the menu entry and the key stay; dragging is a second way to the same two actions (`open`, `bringBack`), never the only one. Mouse only, not on a phone.

### Out
- A tab can be dragged as soon as the terminal may be moved to a window (`own.can`), also when it is the only one and while one part is maximized. Landing on the parts
  stays as it is today (more than one terminal, no part maximized).
- Two places move it to a new window, whose top left corner is a little above and left of the pointer, as large as its part: **the chat beside the panel**, and
  anywhere **outside this browser window**. The chat counts because a browser window that fills the screen has no outside; it is also the surer of the two, since a drop
  is a press for the browser and a pop-up is then allowed.
- The chat shows it as it does for a file dragged onto it (`MentionDropZone` in `workspace.mention.chips.tsx`: dashed frame, one line in the middle): the window mark and
  "Drop to open in its own window" / "Lepaskan untuk membukanya di jendela sendiri". Only while the pointer is over the chat: whoever just moves a tab from part to part
  never sees it. No chat on the page (the panel fills it): only the outside is left.
  Outside = the point of `dragend` (`screenX`, `screenY`) is not within `window.screenX/screenY` and `outerWidth/outerHeight`, and `dropEffect` is "none".
  Both 0 = the browser does not tell the point (old Firefox): nothing happens.
- Letting go anywhere else inside the browser window (the lists on the left, the panel's own bar, the address bar) changes nothing, as today.
- A terminal that is away already: its window comes to the front, nothing else.
- **A slow drag to the outside.** `dragend` is no press for the browser, and the press that began the drag counts for 5 s only. So `navigator.userActivation.isActive` is asked first.
  When it is false, or `open` answers "blocked", the notice says "Let go outside: open it in its own window?" with one button "Open window" /
  "Dilepas di luar: buka di jendela sendiri?" with "Buka jendela"; that press opens it at the same place. No notice about pop-ups in that case, unless this press is blocked too.
- Escape cannot be told apart from letting go when the pointer is outside at that moment: the window opens then. One press brings it back.

### In
- The bar of the window can be dragged (`draggable`, "grab" pointer; not while its name is typed). It carries the same private type and, because a page may only read the *types* while
  something is dragged over it, a second type `application/x-cm-terminal.<shell id>`.
- The panel shows where it would land exactly as for its own tab, for a terminal of this project only (one its list knows). Any other: no landing, no drop.
- The drop: the terminal goes to that place in the layout, then `bringBack`: the window closes itself and the keyboard is in the terminal.
  A tab dragged in from a second dashboard of the same project, not away: it goes to that place in this layout, nothing else.
- When the panel shows one terminal only or a maximized part, dropping it anywhere on the terminal area brings it back without changing the layout.
- Letting the bar go anywhere else changes nothing: the window stays where it is.

### Proof
Tests with drag events that carry `screenX/screenY/dropEffect` and `types`; a real Chrome drives both directions by hand on the Mac (the synthetic drag of a test browser does not prove
`dragend` outside a window). Nothing of it in the first load.
