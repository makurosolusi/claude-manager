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
  "Show the window" / "Tampilkan jendelanya", which brings that window to the front. The layout keeps its place, so it returns to where it was.
- "Go to terminal" of the Overview card, and "Show" in notices, bring the window to the front when the terminal is away.
- Splitting, dragging and renaming other terminals work as before. An away terminal can be moved to another part, renamed and closed as usual; closing
  asks as usual and the window then says "Ended".
- The panel's xterm of an away terminal keeps its text but takes no size, no focus and sends nothing.

### The window
- Address `#/terminal?root=<id>&shell=<id>&pop=1`. `src/web/main.tsx` decides before the app is drawn: this address draws only the terminal window. None of the
  app's parts runs there: no side bar, no voice, no reply sounds, no notices, no companion, no offers, no kept view (`writeTab`, `keepScroll`).
- One bar of 36 px: the terminal's name (cut, whole in its tooltip), its state as on the tab, the agent's name when an agent opened it, and on the right one
  icon "Bring it back" / "Kembalikan ke sini" (`PanelRightClose` or what the panel uses for the like). Below it the terminal fills the window.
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
| Pop-ups blocked | nothing moves; one notice: "The browser blocked the window. Allow pop-ups for this page, then try again." / "Browser memblokir jendelanya. Izinkan pop-up untuk halaman ini, lalu coba lagi." |

### Rules
- **Who has it:** the window holds a Web Lock `cm-term:<root>:<shell>` as long as it lives. The panel knows from `navigator.locks.query()` and by waiting for the same lock:
  when it gets the lock, the window is gone (closed, crashed) and the terminal is back at once, with the focus only when he pressed "bring back".
- A `BroadcastChannel("cm-terminal-window")` carries `here` (the window has the lock), `back` (either side asks) and `show`.
  Bring back: the window lets go and closes itself (`window.close()` works, since a script opened it).
- **Opening:** `window.open` runs in the click itself, before anything is awaited, with the name `cm-term-<shell>` and `popup,width=…,height=…` (the size of the part it had,
  at least 640x400, at most the screen). The panel marks the terminal as away only after `here`; after 5 s without it, it stays in the panel.
- **To the front:** the reference of the opener, else `window.open("", "cm-term-<shell>")`, only while the lock is held, so no empty window can open.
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
- **Out:** letting a tab go outside the browser window moves it to a new window there (`dragend` with a point outside the window and `dropEffect` "none", and not after Escape).
  When the browser blocks the window because the drag was slow, the notice has one button "Open window" / "Buka jendela".
- **In:** the bar of the window can be dragged (`draggable`, the same private data type) onto the panel; the landing place shows as for a tab; on the drop it goes to that part and the window
  closes. The panel is not asked anything.
- Escape, or letting go over another program's window by accident: what cannot be told apart from "out" opens the window; "Kembalikan ke sini" is one click.
