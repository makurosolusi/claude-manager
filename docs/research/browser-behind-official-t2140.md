# T-2140: official ways to act in the user's own browser while it is behind (macOS)

Accessed: 2026-12-28. Reading only; nothing was run or tested. Chrome stable is 159.

Confidence: **High** = official page read. **Medium** = official page read, but the key point is inferred or only reported by others. **Low** = third party only.

| way | reaches his own logins | works while behind | what he has to do once | what he sees each time | since version | source |
|---|---|---|---|---|---|---|
| Chrome: DevTools autoConnect | Yes, running profile | Likely; no official statement | Turn on remote debugging at `chrome://inspect/#remote-debugging` | Allow dialog per connection, plus automation banner | Chrome 144 | [C1], [C2] |
| Chrome: extension + `chrome.debugger` + native messaging | Yes | Likely; no official statement | Install extension (Web Store) | Warning bar in every window of the profile | long-standing; flat sessions 125 | [E1], [E2], [E3] |
| Chrome: `--remote-debugging-port` | **No** for default profile | n/a | n/a | n/a | closed since Chrome 136 | [C3] |
| Safari: `safaridriver --mcp` | **No** (Medium): opens its own window | Focus stealing fixed in 27.2 | Enable developer features and "Allow remote automation and external agents" | Banner on the agent window | Safari 27.0 | [S1]-[S4] |
| Safari: WebDriver (classic) | **No**, isolated window | n/a | Allow remote automation | Orange address field | long-standing | [S5] |
| Safari: AppleScript `do JavaScript` | Yes | Likely; not documented | "Allow JavaScript from Apple Events" | Not found | long-standing | [S6], [S7] |
| Safari: Web Extension + native messaging | Yes (runs in his Safari) | Likely; not documented | Install the app holding the extension, enable it (not verified) | Not found | port messaging documented | [S8] |
| Edge: autoConnect | Yes | As Chrome | Tick box at `edge://inspect` | Consent prompt | page of 2026-12-08 | [G1] |
| Firefox: `firefox-devtools-mcp --connect-existing` | Only if started with flags | Not found | Restart with `--marionette --remote-debugging-port` | Not found | disputed, 100+ or 153+ | [F1] |
| macOS: a new agent API for other apps' windows | **Not found** | | | | | [M1], [M2] |

## 1. Chrome, attach to the running default profile (High, unless marked)

- **Yes.** Chrome 144+ with remote debugging switched on at `chrome://inspect/#remote-debugging` (off by default); `chrome-devtools-mcp --autoConnect` then attaches to the running browser. Announcement dated **2025-12-11** [C1]; the current config file still says "Chrome 144+" [C2].
- "every time the Chrome DevTools MCP server requests a remote debugging session, Chrome will show a dialog". During a session the banner reads "Chrome is being controlled by automated test software" [C1].
- How often in practice: once per new connection, so every restart or reconnect asks again. A request to remember the approval was closed as not planned [C4] (Medium: read as a search extract).
- Closed off: since Chrome 136, `--remote-debugging-port` and `--remote-debugging-pipe` are ignored for the default data directory (post of **2025-03-17**) [C3]. A separate `--user-data-dir` is a different profile without his logins.
- The server reads `DevToolsActivePort` in the user data directory to find the endpoint [G1]. The connection is the DevTools protocol, so our own client could use it (inference, not tested).
- Google officially supports only Chrome and Chrome for Testing in this server [C5].
- Unknown: whether the Allow dialog raises Chrome or takes focus.

## 2. Chrome extension (High, unless marked)

- `chrome.debugger` exposes among others `Input`, `Page`, `Runtime`, `DOM`, `Accessibility` and `Emulation` [E1].
- Banner: a warning bar appears in **every browser window of the profile**; only "Cancel" dismisses it, which ends the session [E1] (page undated).
- A launch switch `--silent-debugger-extension-api` hides it (Low; needs him to launch Chrome that way) [E4].
- Native messaging: **Chrome starts the host**; our service cannot start the conversation. The extension must open the port; content scripts cannot call it and go through the service worker [E2] (page undated).
- Install on macOS: a local CRX file is not allowed. An app can register an external extension, but it must come from the Web Store update URL and the user must confirm an enable dialog [E3].
- Without the user: only enterprise policy force-install was reported (Low) [E4]. "Load unpacked" and Web Store review rules: not checked.
- Content scripts only, without `debugger`: no official statement found on behaviour in covered windows. Whether their synthetic events are accepted by sites was not researched.

## 3. DevTools input in covered or background tabs (Low to Medium)

- **Official statement: not found.** `Emulation.setFocusEmulationEnabled` is experimental: "Enables or disables simulating a focused and active page" [D1].
- Field reports, not official [D2]-[D4]:
  - Background tab: `Input.dispatchMouseEvent` can stall for seconds yet still be delivered (a retry double-clicks), or be dropped. Focus emulation is the common cure.
  - `Page.bringToFront`: **sources disagree.** One says it does not help, another that the same dispatch then works. It activates the tab, so avoid it.
  - Covered window: one report says input returns success but nothing arrives [D4] (raising behaviour described there is Windows).
  - One Electron-based app reports that Chromium takes keyboard focus on mouse down [D5]; test this on real Chrome.
- `Input.insertText` and `Input.dispatchKeyEvent` behind: nothing specific found. Official list of what is throttled: not checked.
- We must test on Mac: covered window, other Space, minimised, background tab.

## 4. Safari

- Safari 27.0 (**2026-09-14**) is offered for macOS 27, macOS 26 and macOS Sequoia [S3]. The page names no Sequoia point release, so 15.6 itself is not confirmed. Safari 27.2 (**2026-10-26**) also covers Sequoia [S4].
- **Apple's MCP server** (in `safaridriver`; post of **2026-07-01**): click, type, scroll via `page_interactions`; it "does not have access to your personal information in Safari (e.g. AutoFill or other browser activity)" [S1]. Apple's guide: it opens a **new Safari window** with a banner; it does not say that tabs he already has open are usable, nor whether cookies are shared [S2].
  - Not his logins: Apple's WebDriver page says sessions start from a clean slate in isolated windows [S5], and third-party tests agree [S9]. That this applies to `--mcp` is an inference (Medium).
  - 27.2 fixed Safari taking keyboard focus from other apps on tab creation and screenshots under MCP [S4].
  - Setting name differs: "Allow remote automation and external agents" [S1], [S2]; the general settings page still says "Allow remote automation" [S6].
- **WebDriver BiDi in Safari:** not found in the pages read (Safari 27.0 and 27.2 posts).
- **AppleScript:** "Allow JavaScript to be executed on webpages via AppleScript" [S6]. It runs in a tab of his own Safari. It is page script, not real input (inference). A forum user on a macOS 27 beta reports an error even with the switch on [S7] (Low). The macOS Automation permission prompt was not researched.
- **Web Extension:** background or extension pages can `connectNative`; the macOS app can then push messages with `SFSafariApplication.dispatchMessage`. Content scripts cannot message the app [S8].
- Other Apple agent interface for Safari: not found.

## 5. Electron (Slack, VS Code, Notion)

- A remote debugging port must be set at startup [N1] (Medium, search extract).
- `SIGUSR1` can start the **main-process Node inspector** in a running app unless the app disabled the `EnableNodeCliInspectArguments` fuse [N2]. This is a developer debugger, not a supported automation route; with the fuse off the signal may end the process (Low). Do not send it blindly.
- Per-app fuse state of Slack, VS Code, Notion: not checked.

## 6. Other browsers

- **Edge:** official autoConnect through `edge://inspect` "Allow remote debugging for this browser instance" on the default profile; the port switch needs a non-default directory [G1] (updated 2026-12-08).
- **Arc:** no official way found; community projects relaunch it with `--remote-debugging-port` [A1] (Low).
- **Brave:** not found (one combined search for `brave://inspect` and autoConnect).
- **Firefox:** Mozilla's MCP server can connect to an existing Firefox only if it was started with both flags; Marionette makes sites see automation [F1] (search extract).

## 7. New macOS interfaces for agents

- **No new API for acting in another app's background window was found.** Searched: macOS 27 agents, App Intents, computer use, WWDC26; read the 27.3 release notes. App Intents covers actions an app itself declares; it is not a general way to drive a web page.
- **macOS 27.3 changes permissions, which affects our current product** [M1], [M2] (2026-12-14):
  - Accessibility-type access is split into "System & App Protection Override" and "Accessibility". Apps without an assistive-technology entitlement fall under the former.
  - The user can limit it to chosen apps or ask every time, and a live indicator shows while an app controls another. Existing grants remain.
  - Fixed: trouble interacting with Safari and WebKit apps under the override (192510863).

## Recommendation

- **Chrome:** one small extension using `chrome.debugger` plus native messaging (Medium-low). One install and no dialog per connection; the cost is the warning bar while attached. autoConnect is the fallback: no extension, but an Allow click on every new connection. Both need the background-input test first.
- **Safari:** a Safari Web Extension with native messaging (Medium-low); AppleScript `do JavaScript` is the quicker prototype. Apple's MCP server does not solve the own-logins gap.

## Links

- [C1] https://developer.chrome.com/blog/chrome-devtools-mcp-debug-your-browser-session (2025-12-11)
- [C2] https://raw.githubusercontent.com/ChromeDevTools/chrome-devtools-mcp/main/docs/configuration.md (main branch, undated)
- [C3] https://developer.chrome.com/blog/remote-debugging-port (2025-03-17)
- [C4] https://github.com/ChromeDevTools/chrome-devtools-mcp/issues/825 and /issues/1794 (dates not read)
- [C5] https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/main/README.md (undated)
- [E1] https://developer.chrome.com/docs/extensions/reference/api/debugger (undated)
- [E2] https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging (undated)
- [E3] https://developer.chrome.com/docs/extensions/how-to/distribute/install-extensions (undated)
- [E4] https://github.com/anthropics/claude-code/issues/69287 , https://github.com/thelabcorner/chrome-silent-debugger (search extracts)
- [D1] https://raw.githubusercontent.com/ChromeDevTools/devtools-protocol/master/pdl/domains/Emulation.pdl (master)
- [D2] https://github.com/deungjaho/argus/issues/22 (search extract)
- [D3] https://github.com/ai-ecoverse/slicc-cdp/pull/557 (search extract)
- [D4] https://github.com/kwaii8386/screen-agent/issues/1 (search extract)
- [D5] https://github.com/superset-sh/superset/issues/8372 (search extract)
- [S1] https://webkit.org/blog/18136/introducing-the-safari-mcp-server-for-web-developers/ (2026-07-01)
- [S2] https://developer.apple.com/documentation/safari-developer-tools/connecting-an-ai-agent-to-safari (undated)
- [S3] https://developer.apple.com/documentation/safari-release-notes/safari-27-release-notes (2026-09-14; first 100k characters read)
- [S4] https://webkit.org/blog/18515/webkit-features-for-safari-27-2/ (2026-10-26)
- [S5] https://developer.apple.com/documentation/webkit/about-webdriver-for-safari (undated)
- [S6] https://developer.apple.com/documentation/safari-developer-tools/developer-settings (undated)
- [S7] https://developer.apple.com/forums/thread/100414 or /700894 (search extract; exact thread not confirmed)
- [S8] https://developer.apple.com/documentation/safariservices/messaging-between-the-app-and-javascript-in-a-safari-web-extension (undated)
- [S9] https://dev.to/hiteshsisara/safari-has-a-built-in-mcp-server-now-i-ran-all-17-tools-against-real-pages-3490 (search extract)
- [G1] https://learn.microsoft.com/en-us/microsoft-edge/web-ai/devtools-mcp-server (2026-12-08)
- [F1] https://github.com/mozilla/firefox-devtools-mcp (search extract)
- [A1] https://github.com/ImMathanR/arc-cdp (search extract)
- [N1] https://www.electronjs.org/docs/latest/api/command-line-switches (search extract)
- [N2] https://www.electronjs.org/docs/latest/tutorial/fuses (undated)
- [M1] https://developer.apple.com/documentation/macos-release-notes/macos-27_3-release-notes (undated; text mentions "beta 2")
- [M2] https://support.apple.com/en-us/148830 (2026-12-14)
