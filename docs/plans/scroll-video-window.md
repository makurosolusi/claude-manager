# Short videos beside the chat, nothing to install (T-1101): design

2026-12-23. Replaces the extension in scroll-video-split.md, which needed about five steps from the user. First the proof (step 0), then A and B, then C.

STATUS: DONE: he can have this with no install, setting or new login, but hide and small window are weaker than with the extension. Read-only; nothing was run in a browser.

**Recommendation: a "Videos" button in the chat header.** One click opens the site as a popup in his own Chrome, and the dashboard shrinks to sit beside it.

**His part:** once: nothing. Per use: 1 click (2 the first time, to pick a site).

| Option | Once | Per use | Verdict |
|---|---|---|---|
| **1+2. Popup, dashboard makes room** | 0 | 1 | Pick |
| 2b. Chrome's split view from a link | a Chrome flag | 1 | Later, if on by default |
| 3. AppleScript moves the windows | 1 macOS prompt (likely) | 1 | No: a burden |
| 4. Embeds or Picture-in-Picture | 0 | 1 | No: chosen videos, not his feed |

**His four wishes**
- **Beside:** yes. From a normal tab, the server opens the dashboard as an app window, because a tab can't resize itself.
- **Hide:** the dashboard widens over the video; Show narrows it again. The sound may go on (unknown).
- **Resize:** he drags either window's edge. There is no shared divider.
- **Small window:** opens at 360×640, bottom right, with the dashboard ending beside it. It isn't kept on top.

**Main limit (headers checked today, logged out):** YouTube, Instagram and Facebook send `same-origin-allow-popups`, which cuts our link to the popup. We can't close, focus or pause it. TikTok sends no such header, so close and focus work there. When he switches site or size on the other three, he closes the old window himself.

**Lost compared with the extension:** a real split, automatic pause, auto-scroll, next/previous, lower sound while a manager speaks, and moving the same video into the small window.

**Prove first (windowless, muted):** an `--app` window can resize itself, and the popup lands where asked. If resizing fails, stop: there is no "beside".

**Not provable windowless:** window stacking, sound when covered, macOS full screen, his logins. A visible test would show on his screen, so these stay "unknown" until his first use.

**Tasks:** A server route, B page, C docs; no shared files. Start after the open merge is committed: `docs/dashboard.md` is in conflict and `test/web.lang.test.ts` is staged.

**Question for the owner:** none.

## Details

**Facts**

| Fact | Status |
|---|---|
| `moveTo`/`resizeTo` aren't callable on a cross-origin window; `close`, `closed`, `focus` are [1] | proven |
| An `unsafe-none` opener loses a `same-origin-allow-popups` popup; `closed` then reads true [2][3] | proven by docs |
| Popup position and size are honoured, but corrected to fit the screen; one popup per click [3] | proven by docs |
| An installed app may move and resize its own window [4]; a tab can't [5] | proven by docs |
| The same holds for a plain `--app=` window | likely |
| His logins are kept (same Chrome profile) | likely |
| Reusing the popup's name after the link is cut opens a second window | likely |
| `window.open(…, "split")` is a developer trial in Chrome 158; app windows aren't mentioned [6][7] | proven by docs |
| Window Management adds multi-screen data and may ask permission [4]; not needed | proven by docs |
| Picture-in-Picture stays on top, but can't be navigated or positioned by the site [8] | proven by docs |
| TikTok's player takes a post ID [9]; YouTube's takes videos, playlists or uploads [10] | proven by docs |
| Those embeds play without login; Instagram and Facebook embeds | likely; not checked |
| All four sites refuse framing of their pages (`X-Frame-Options`) | proven, headers |
| `open -na <browser> --args --app=` needs no permission prompt (`src/commands/open.app.ts:90`) | likely |

**Interfaces**
- `POST /api/app-window` with `{}` returns `{ok:true, way:"installed"|"window"}`, or 501 when no browser can do it.
- `type BreakSite = "youtube"|"tiktok"|"instagram"|"facebook"`; `type BreakMode = "beside"|"small"`
- `breakLayout(screen, mode): {chat: Rect; video: Rect}`. Beside: video 480 px wide, full height, right edge. Small: 360×640, bottom right. Chat takes the remaining width.
- localStorage: `cm-break-last` (site and mode), `cm-break-room` (`{at, mode}`, ignored after 10 s). No database change.

**Step 0. Proof** (one coder, throwaway script and profile, deleted afterwards)
- Run Chrome with `--headless=new --mute-audio`, the `--screen-info` value from `browser.launch.ts:13`, and `--app=http://127.0.0.1:<random port>`. Never 5757.
- Serve made-up pages: one plain, one with the COOP header.
- Read window bounds over CDP. Check own resize, popup bounds, and `close()` with and without the header.
- Whether headless honours `--app` is unknown. If it doesn't, report that instead of opening a visible window.

**Task A. Server**
1. `src/server/app.window.api.ts` (new): copy the guards of `files.reveal.api.ts:42-46` (no agents, write check, this computer only). Call `appWay("http://127.0.0.1:<port>/")` and `launch` from `src/commands/open.app.ts`. Accept no URL from the request.
2. Register it in `src/server/api.routes.ts` beside `revealModule` (line 197), and in `src/control/ops.catalog.ts` beside line 141.
3. `test/app.window.api.test.ts` (new): agent, remote and missing token refused; 501; exact argv with a fake launcher. Run `bun test test/app.window.api.test.ts`.

**Task B. Page**
1. `src/web/lib/break.window.ts` (new): the site list, `breakLayout`, and `openBreak`, `hideBreak`, `showBreak`, `endBreak`.
   - Call `window.open` first, inside the click; then move and resize the dashboard.
   - Save the old bounds and restore them on End. Call `close()` only while the handle is alive.
   - In a tab on this computer: write `cm-break-room`, then POST. If it fails, the popup still opens.
2. `src/web/components/break.button.tsx` (new), words in English and Indonesian.
   - Main click opens the last site, then toggles Hide/Show. The menu has the four sites, Beside the chat, Small window and End.
   - In an app window it reads `cm-break-room` on mount and on `storage`, then makes room.
   - Not shown on phones or in the native macOS app, which sends links to the browser (`native/macos/AppDelegate.swift:210-212`).
3. `src/web/components/workspace.header.more.tsx:214`: mount it before Files and tools.
4. `test/web.break.test.tsx` (new) with a fake `window`: layouts, popup called first, cut handle, blocked popup, stale room key. Add the component to `test/web.lang.test.ts`.
5. Run `bun test test/web.break.test.tsx test/web.lang.test.ts test/web.header.more.test.tsx test/qc7b.layout.test.tsx test/qc5.reminders.chip.test.tsx`.

**Task C. Docs:** `docs/break.md` (new, with the limits above), `docs/app-window.md`, `docs/plans/scroll-video.md` and `scroll-video-split.md` (mark the extension withdrawn), `changes/break-videos.added.md` (new; match the folder's naming).

A and B run in parallel once step 0 passes; C follows. Then `bunx tsc --noEmit`.

**Risks and rollback**
- From a tab, the installed app may show another chat than the one he had open.
- If he closes the video with its own x, the dashboard stays narrow until he clicks Hide or End.
- A site can change its headers; the button still opens it.
- Rollback: remove the button and the route.

**Sources:** [1 HTML spec](https://html.spec.whatwg.org/multipage/nav-history-apis.html), [2 COOP](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cross-Origin-Opener-Policy), [3 window.open](https://developer.mozilla.org/en-US/docs/Web/API/Window/open), [4 PWA windows](https://web.dev/learn/pwa/windows), [5 resizeTo](https://developer.mozilla.org/en-US/docs/Web/API/Window/resizeTo), [6 blink-dev](http://www.mail-archive.com/blink-dev@chromium.org/msg17982.html), [7 split proposal](https://github.com/mfreed7/split-tabs), [8 Document PiP](https://developer.chrome.com/docs/web-platform/document-picture-in-picture), [9 TikTok player](https://developers.tiktok.com/doc/embed-player), [10 YouTube player](https://developers.google.com/youtube/player_parameters), [macOS Automation prompt, secondary source](https://gist.github.com/terrylica/d42b26ea559c0c6d8c46b95579102188/dcfbb7b189a7bd0ad87a7a67965e212724713b9f). Site headers were read through [hackertarget](https://api.hackertarget.com/httpheaders/?q=https://www.youtube.com/shorts/). I could not find Chromium's own resize check in its source.
