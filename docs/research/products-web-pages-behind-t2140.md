# T-2140: how computer-use products act inside web pages while the browser is behind (Mac)

All links accessed 2026-12-28. Dates after a link are the source's own date; "undated" means none shown.
Marks: [M] maker's claim, not independently tested. [3P] third party. [S] seen only in a search result summary, page not opened.
"Behind: yes [M]" means the maker says so; nothing here was run by us.

| product | way for web pages | Safari behind | Chrome behind | Electron behind | source |
|---|---|---|---|---|---|
| OpenAI Skydive | not found (not published) | not found | not found | not found | [1][2] |
| Codex computer use | macOS Accessibility/screen; browser extension in Chromium; built-in browser | open bugs [S] | background scoped task [M]; extension | background [M]; flash-to-front bug (Slack) | [3][4][5] |
| Claude Code / Desktop | refuses in computer use (view only); sends to Browser pane or Claude in Chrome | no (view only, no extension) | extension; behind/covered not stated | "full access" tier, background [M] (inference: not classed as browser) | [6][7][8] |
| cua-driver | AX + routed pixel events; CDP browser tool; isolated profiles | partly, open bug | yes [M], with refusals | yes [M], with fixes | [9]-[13] |
| Peekaboo | Chrome DevTools MCP; AX for the rest | only wheel scroll on some WebKit surfaces | yes over existing CDP connection [M] | not found | [14] |
| agent-desktop (Vercel) | AX; CDP port (driven by agent-browser) on apps it launched | not found | behind not stated | AX or CDP; behind not stated | [15] |
| Freefall | AX, else input sent to that app | not found | not found (tested only on a fixture app) | not found | [16] |
| DeskDive | OS APIs; nothing browser-specific found | not found | not found | not found | [17] |
| openSkydive (thd2020 fork) | AX + events to the process; SkyLight for Electron | not found (one benchmark uses Safari) | yes [M] | partial [M] | [18][19] |
| UCU | own Chrome extension for pages; app tools for windows | not found | yes [M] (Chrome only on Mac) | not found | [20][21] |
| open-computer-use (Nov 2026) | AX + window-targeted process events; no DOM/CDP | not tested | not tested | not tested | [22] |

## 1-2. Mechanism and behind-window behavior

### OpenAI Skydive (closed)
- Announced 2026-12-14, updated 12-18. The page does not mention Chrome, Safari or background operation [M] [1].
- [3P] test of 2026-12-15: it drove the user's local Chrome 159, keystrokes were trusted events, pointer moved between fields. The article does not identify the mechanism [2].
- [S][3P] MacStories: designed to be the primary cursor, does not work when locked. https://www.macstories.net/stories/openais-skydive-redefines-computer-use-again/

### Codex computer use and ChatGPT browser extension (closed)
- macOS can run "a scoped task in the background while you keep working elsewhere"; Chrome shows "Connected to browser extension for additional control"; local web apps: built-in browser first; to keep your browser free, use a different browser [M] [3] (undated).
- Extension: Chrome, Edge, Brave, Opera, Vivaldi; install lists "Access the page debugger"; Safari not listed; background tabs and internals not described [M] [4] (undated).
- Open bug: target window flashes to front during background typing (Slack, not a browser), 2026-11-04 [5].
- [S] Safari bugs: coordinate click fails -10005 https://github.com/openai/codex/issues/36459 ; getState hangs https://github.com/openai/codex/issues/45279 ; access repeatedly denied https://github.com/openai/codex/issues/65415

### Claude Code / Claude Desktop (closed)
- Tiers are fixed: browsers and trading platforms "View only: see the app in screenshots" [M] [6] (undated).
- Background mode: macOS 15+ (CLI needs v2.1.340+) in approved apps [M] [6][7].
- Claude in Chrome: Chromium browsers only; opens new tabs, shares login state; actions "run in a visible Chrome window in real time" [M] [8]. The page says nothing about covered or minimized windows, and nothing about the internal mechanism. [S][3P] says it uses the `debugger` permission.

### cua-driver (open source, github.com/trycua/cua, under libs/cua-driver)
- v0.85.0 (2026-12-23): raw CDP browser tool and event-driven BrowserState; legacy browser engine removed. v0.86.0 (12-24): MCP browser targeting and focus policy. v0.87.0 (12-27): isolated browser profiles, Chromium AX tree waits, background clicks/drags, keys to web menu buttons [M] [9].
- Nightly 2026-12-23: refuses background set_value on occluded Chromium windows unless occlusion is disabled; stops background actions closing Electron apps [M] [9].
- Safari: background type_text with element_token typed into the previously focused field. Open, 2026-10-14, PR 8069 open [10].
- Safari: empty AX tree (v0.23.2), closed 2026-09-29 as duplicate; fullscreen-Space case tracked separately (#3458) [11].
- Electron/Chromium: background pixel click silently turned into AXPress (2026-10-19; a commenter saw it in Safari too). Board says done, PR 8099 linked; merge not confirmed [12].
- [S] Chromium performs AXPress on web content only in screen-reader mode, so the driver falls back to a routed pixel click: https://github.com/trycua/cua/pull/9063
- [S] Background wheel events dropped by Chromium behind other windows; routed through the Electron AX path: https://github.com/trycua/cua/pull/9492
- [M] Binds an exact Chromium tab to its native window: https://x.com/trycua/status/2085413703101403570 [S]
- Mechanism file in repo: not confirmed. A skill index names WEB_APPS.md (Safari via Apple Events "do JavaScript" [S]); both guessed paths returned 404 [13].

### Peekaboo (open source), file `skills/peekaboo/SKILL.md` [14]
- "Prefer existing browser tooling for page content, DOM, forms". Own `browser` command runs a pinned Chrome DevTools MCP 1.17.0; background calls need an existing exact connection.
- Generic AXPress and AXShowMenu require foreground mode; only AXIncrement/AXDecrement are background-safe [M].

### agent-desktop (open source, vercel-labs/agent-desktop) [15]
- Reads apps by AX. `launch --cdp` opens a loopback DevTools port; agent-browser drives the pages. Refused for an already running app. The port has no authentication [M].
- Evidence is the vendor guide page; the repo source file was not read.

### Freefall (open source, walidboulanouar/freefall), folders `app/`, `src/freefall` [16]
- Background mode "Acts ... through Accessibility (press, focus, insert text), else sends input to that app only" [M]. Tested end to end only against its own FixtureApp. Exact mechanism file not named. v0.3.1 dated 2026-12-23.

### DeskDive (open source, lymvista/DeskDive) [17]
- README: talks directly to OS APIs; only Chrome appears (a demo). Web-page mechanism: not found.

### openSkydive (open source, thd2020 fork; other forks exist, original not determined)
- macOS executor "clicks and types through the accessibility tree and posts pointer events to that app only"; pixel clicks can reach a covered window [M] [18] (2026-12-24).
- `docs/native-executor.md`: default CGEventPostToPid; Electron uses SkyLight (private API), brief focus steal as fallback; code in `native/Sources/OSDNative/Pointer/`, `src/executor/native.js` [19].

### UCU (open source, aha-duoduoduo/UCU)
- Pages use `browser_*` tools through its Chrome extension (native messaging), per tab, per-site approval; extension folder `integrations/chrome` / `chrome-extension` [M] [20][21].
- Limits [M]: hover needs a short mouse borrow; some sites ignore script-generated clicks; hidden tabs throttle timers [21].

### open-computer-use (open source, patryksztuczka), `native/`, `src/server.mjs` [22]
- AX first, then process-targeted events; private CoreGraphics function required; DOM/CDP listed as a gap [M].

### Other new projects seen, not examined
- [S] joelhagvall/mac-use, title claims "background Safari AppleEvents" and Chrome CDP [M]: https://github.com/joelhagvall/mac-use
- [S] https://github.com/00cyre/opencomputer , https://github.com/actuallyepic/background-computer-use (release dates not found)

## 3. Do they send the agent elsewhere for web pages?
| product | yes/no | how it is decided |
|---|---|---|
| Claude | yes | fixed order: connector/MCP, shell, Browser pane or Claude in Chrome, computer use last; browser app tier is view only [6][7] |
| Codex | partly | user picks browser by @-mention; built-in browser first for local web apps [3][4] |
| Peekaboo | yes | skill text tells the agent to prefer browser tooling for page content [14] |
| agent-desktop | yes | agent asks for `--cdp`, then uses agent-browser [15] |
| UCU | yes | separate `browser_*` tools; `browser_show` hands back to window tools [21] |
| cua-driver | partly | has its own browser tool beside AX tools [9]; decision rule not found |
| Skydive, Freefall, DeskDive, openSkydive, open-computer-use | not found | no routing rule seen |

## 4. Speed and accuracy (none isolates Safari; almost none isolates web)
- openSkydive [M], measured 2026-12-15, "Chrome 2048": openSkydive 6.3 s, Skydive 9.8 s, Freefall 31.4 s (the latter two ran once) [18].
- openSkydive [M], ten mixed tasks, median: 5.3 s (10/10), Skydive 10.2 s (9/10), Freefall 14.7 s (4/10) [18].
- UCU [M], ten mixed desktop and web tasks: with Codex 26.6 s vs 35.7 s built-in; with Pi 73.5 s vs 272.1 s for Cua [20].
- OpenAI [M]: Skydive 10x+ faster than its previous computer use; not web-specific [1].
- Freefall [M] (simulated app) and open-computer-use [M] (AppKit test app) figures are not web pages [16][22].
- Independent web-page benchmark: not found.

## 5. What they have in common; is there an agreed way?
- Page work goes through a page-level channel in at least six: extension (Claude, Codex, UCU) or DevTools protocol (cua-driver, Peekaboo, agent-desktop).
- Accessibility stays the base for window and native UI (cua-driver, openSkydive, Freefall, UCU, open-computer-use, agent-desktop, Peekaboo).
- A "successful" AX action is not proof on web content; they read back, refuse, or fall back (cua-driver [10][12], Peekaboo [14]).
- Private SkyLight/CoreGraphics calls for background pointer input (cua-driver, openSkydive, UCU, open-computer-use).
- Agreed best way (our inference, medium confidence): Chromium = extension or CDP for the page, AX for everything around it. No single agreed choice between extension and CDP.
- Safari behind made to work well: not found (medium-low confidence: absence of evidence; WEB_APPS.md and mac-use not read).
- For our AX-into-Safari-and-Chrome approach (inference): not wrong as a base and as the only route seen for Safari besides Apple Events; incomplete as the sole route for Chrome.

## Unknown
- Skydive's mechanism. Claude in Chrome and Codex extension on fully covered or minimized windows. Current cua-driver Safari state on v0.87.0. Electron behavior of UCU, Peekaboo, Freefall.
- Not read: earlier local notes (desktop-speed-products-t2140.md, desktop-agents-newer-t2037.md, desktop-speed-techniques-t2140.md); no file-read tool, so overlap was not checked.

## Sources
1. https://openai.com/index/meet-skydive/ (2026-12-14, upd. 12-18)
2. https://castle.io/blog/openai-skydive-when-humans-and-ai-agents-share-the-same-browser (test 2026-12-15)
3. https://learn.chatgpt.com/docs/computer-use (undated)
4. https://learn.chatgpt.com/docs/chrome-extension (undated)
5. https://github.com/openai/codex/issues/59265 (2026-11-04, open)
6. https://code.claude.com/docs/en/desktop (undated; first 100k characters read)
7. https://code.claude.com/docs/en/computer-use (undated)
8. https://code.claude.com/docs/en/chrome (undated)
9. https://github.com/trycua/cua/releases?q=cua-driver&expanded=true (to 2026-12-27; year inferred, page shows day and month)
10. https://github.com/trycua/cua/issues/5182
11. https://github.com/trycua/cua/issues/3501
12. https://github.com/trycua/cua/issues/5484
13. https://skills.lc/trycua/cua/trycua-cua-libs-cua-driver-skills-cua-driver-skill-md ([S][3P])
14. https://github.com/openclaw/Peekaboo/blob/main/skills/peekaboo/SKILL.md (undated)
15. https://agent-browser.dev/desktop/guides/chromium-and-electron (undated)
16. https://github.com/walidboulanouar/freefall (2026-12)
17. https://github.com/lymvista/DeskDive (undated)
18. https://github.com/thd2020/OpenSkydive (2026-12-24)
19. https://github.com/thd2020/OpenSkydive/blob/main/docs/native-executor.md (undated)
20. https://github.com/aha-duoduoduo/UCU (undated)
21. https://github.com/aha-duoduoduo/UCU/blob/main/docs/reference.md (undated)
22. https://github.com/patryksztuczka/open-computer-use (undated; [S] first commits 2026-11-15)

## Confidence
- High: Claude tiers and routing [6][7]; Chrome extension browser lists [4][8]; open issues opened directly [5][10].
- Medium: open-source mechanisms (from READMEs/docs, code itself not read); cua release notes.
- Low: anything marked [S] or [3P]; all speed figures.
