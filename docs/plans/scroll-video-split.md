# Short videos in a split screen (T-1101): design

**Withdrawn, 2026-12-23: the extension is not built.** It needed about five steps from the owner. `docs/plans/scroll-video-window.md` replaced it ([docs/break.md](../break.md)). The text below is history.

2026-12-23. The owner chose the split screen: hide, resize, and a button for a small window. Recommendation: A, a small extension in his normal Chrome. All four wishes can be met there, with the limits below. Nothing was built or run.

P = proven by source, L = likely, U = unknown

| | A: extension | B: own Chrome window |
|---|---|---|
| Split | P in a tab [1] | L; a normal tab cannot move its own window to make room [6] |
| Hide | P: `unsplit` [1], video paused in a background tab | P: minimise [7] |
| Resize | L: Chrome's own divider; no ratio setting found in the API [1] | L: our divider sets both windows |
| Small window | P [2]; not kept on top [2] | P [7]; on top U |
| Login | L: the logins he has now | Four new ones; Google may block [5] |
| His clicks, once | About 5 (below) | 0, plus 4 sign-ins |
| Per use | 1 | 1 |
| Smart pause | L | P on YouTube/TikTok (measured windowless) |
| Installed app | L: two windows side by side, no real split [3] | U |
| Sound | L | L, unmeasured |
| Two screens / full screen | L: one window, moves together | L: comes apart |
| Main risk | Chrome changes the API | Google login; ~600 MB more on 8 GB (`browser.session.ts:20`) |
| Effort | Medium | Medium to large |

**C:** a window over an empty column inherits B's faults and slips when he moves the dashboard. A plus B's small window means two logins. Rejected.

**Sources**
1. [tabs](https://developer.chrome.com/docs/extensions/reference/api/tabs): `createSplit` "Splits two existing tabs into a Split View"; `unsplit` "Separates the tabs" (both 155+). `move`: "only be moved to and from normal" windows. [Blog](https://developer.chrome.com/blog/split-view-api-extensions): "don't require any permissions".
2. [windows](https://developer.chrome.com/docs/extensions/reference/api/windows): `create` takes `tabId`, `type`, `width`, `height`; `alwaysOnTop` can only be read.
3. [Chromium source](https://raw.githubusercontent.com/chromium/chromium/main/chrome/browser/extensions/browser_extension_window_controller.cc): only devtools windows are hidden from extensions; app windows are `kApp`.
4. [Chromium group](https://groups.google.com/a/chromium.org/g/chromium-extensions/c/1-g8EFx2BBY/m/S0ET5wPjCAAJ): Chrome 137+ drops `--load-extension`; "Load unpacked" remains.
5. [Google](https://support.google.com/accounts/answer/7675428): may block browsers "controlled through software automation".
6. [MDN](https://developer.mozilla.org/en-US/docs/Web/API/Window/moveTo): can't move a window "that wasn't created by Window.open()".
7. [CDP](https://raw.githubusercontent.com/ChromeDevTools/devtools-protocol/master/pdl/domains/Browser.pdl): `setWindowBounds` "Set position and/or size".

**Install**
- Now: Show folder (our button), puzzle icon, Manage extensions, Developer mode, drag the folder in (drag is L; fallback is Load unpacked). Developer mode stays on.
- Web Store: about 2 clicks, but he must [register and pay a fee](https://developer.chrome.com/docs/webstore/register), then wait for review. Later.
- Enterprise policy: Mac rules not verified; not used.
- Updates: we rewrite the folder and call `runtime.reload()`, no clicks (L).
- Permissions: the four sites and 127.0.0.1/localhost. Chrome's exact warning text is not verified.

**What he would notice**
- The small window can go behind others.
- Going from small window back to split reopens the feed, so the video changes.
- In the installed app he sees two windows. Dragging an edge resizes the other one afterwards.
- It needs Chrome on this computer, not Safari.

**Prove first, without him**
Use a throwaway profile, muted, with made-up feed pages. Try windowless first; a visible run flashes a window, so ask before that. Load the extension over the debugging pipe (U on branded Chrome), else in Chrome for Testing.
1. Split, unsplit, split again; is his divider position kept?
2. Tab to popup without a reload.
3. An `--app=` window: is it seen, and can it be moved?
4. Pause, end of video, and a scripted ArrowDown. Then YouTube and TikTok without login.
5. Reload picks up changed files.

If 1 or 2 fails, stop. If 3 fails, the installed app gets the small window only. **Then he does** the install and opens Instagram and Facebook once, with sound.

**Plan** (after the proof; no file in two tasks)

Fix the protocol first, in `src/break/break.protocol.ts` (new):
- `BreakCmd = {do: "open", site, appWindow} | {do: "hide"|"show"|"small"|"split"|"next"|"prev"|"pause"|"resume"|"close"|"reload"} | {do: "auto", on} | {do: "volume", low}`
- `BreakState = {version, place: "none"|"split"|"hidden"|"small", playing, auto}`. No URL or title, ever.

1. **Extension**, new `src/break/extension/`:
   - `manifest.json`: MV3, `scripting`, `storage`, fixed hosts.
   - `worker.ts`: tabs, windows; state in `storage.session`; on install, injects the bridge into open dashboards.
   - `bridge.ts`: content script; acts only on a page with our meta tag; accepts only `BreakCmd`.
   - `player.ts`: injected only into the tab we opened; `ended`, or time jumping to 0, means next.
   - `chrome.d.ts`: only the calls used, no new dependency.
   - Test: `bun test test/break.extension.test.ts` with a fake `chrome`.
2. **Server:**
   - `src/server/break.assets.ts` (new): builds or embeds the files like `vad.assets.ts`, writes them to `appDir()/extension` when the version differs.
   - `src/server/break.api.ts` (new): GET version; POST reveal, guarded like `files.reveal.api.ts:42-46`.
   - Register in `api.routes.ts`, `src/control/ops.catalog.ts`, `scripts/build.ts`.
   - Test: `bun test test/break.api.test.ts`.
3. **Page:**
   - `src/web/lib/break.client.ts`, `break.rule.ts` (new). Pause on a new key in `useNeeds()`, or when `run.live`, bots and shells all end. Resume only what we paused. Lower the sound while `speechActive()`.
   - `src/web/components/workspace.dock.break.tsx` (new): sites and install steps.
   - `src/web/components/break.bar.tsx` (new), mounted in `app.tsx`: controls and the "done" line. Needed because a half-width dashboard turns the Overview into a drawer (`workspace.layout.ts:17`).
   - Edit `workspace.layout.ts` (id `break`, opt-in), `workspace.dock.tsx`, `dock.expanded.body.tsx`, `index.html` (meta tag).
   - Update pinned lists in `test/web.dock.work`, `web.dock.rule`, `web.dock.widgets.state`, `web.workspace.dock.widgets`, `web.sidebar.drag-tags`, `web.lang`.
   - Test: those files plus `test/web.break.test.tsx`.
4. **Docs:** `docs/break.md` (new), `docs/app-window.md`, a `changes/` entry.

All: `bunx tsc --noEmit`. Rollback: hide the widget, remove the extension; no database change. Agents' browser code is untouched.

**Words**
Break / Istirahat; Hide / Sembunyikan; Show / Tampilkan; Small window / Jendela kecil; Beside the chat / Di samping chat; Next / Berikutnya; Previous / Sebelumnya; Pause / Jeda; Auto-scroll / Gulir otomatis; Show folder / Tampilkan folder; "Your team is done. See the result?" / "Tim Anda selesai. Lihat hasilnya?"; "A manager needs you." / "Manager membutuhkan Anda."

**For the owner:** is the one-time install of about 5 steps all right? If not, only B is left, with the Google login risk.