# Scrolling short video beside an AI agent (TikTok, Instagram Reels, Facebook Reels, YouTube Shorts)

Task T-1101 (#387). All links accessed 2026-12-23. Public pages only; no login, no scraping of the video sites. **Nothing here was tested on a machine.**

Confidence: **High** = read on an official or primary page. **Medium** = project README or listing, or one secondary source. **Low** = search snippet only. Lines marked *Conclusion* are inference, not something a source says.

## 1. Recommendation

*Conclusion.* None of these puts all four real feeds inside the dashboard page itself and stays light. The feed should be a real top-level Chrome page next to the dashboard.

| Rank | Way | All four / own login | Lightness | Biggest limit | Source |
|---|---|---|---|---|---|
| 1 | **Chrome Split View**: dashboard tab plus feed tab. By hand with no code, or a small extension that calls `tabs.createSplit()` (Chrome 155+) and pauses video when the agent is done | Yes / the normal profile | No header hacks, no debug port, no new runtime | Needs tabs, so it likely does not work when the dashboard is an installed app window (not confirmed) | [chrome.tabs](https://developer.chrome.com/docs/extensions/reference/api/tabs) |
| 2 | **Small Chrome `--app` window**, own persistent profile, opened and paused by claude-manager over CDP | Yes / sign in once in that profile | No extension; the pattern most tools use | Separate window; keeping it on top on macOS needs a private call or a third-party utility; an open debug port lets local programs take the cookies | [claude-reels](https://github.com/tylerho5/claude-reels), [reel-break](https://github.com/NironR/reel-break) |
| 3 | **Extension side panel** that removes frame headers only for non-tab requests (`tabIds: [-1]`, session rules) | Unproven for all four / normal profile | Light; sits beside any tab | Precedent read only for Instagram; strips a clickjacking defence; the frame can get a different cookie partition than a tab | [TDPlay OS panel](https://github.com/mircix/tdplay-os/tree/main/chrome-sidepanel), [cookies doc](https://developer.chrome.com/docs/extensions/develop/concepts/storage-and-cookies) |

If it **must** be drawn inside the dashboard page: mirror claude-manager's controlled Chrome with CDP [`Page.startScreencast`](https://raw.githubusercontent.com/ChromeDevTools/devtools-protocol/master/pdl/domains/Page.pdl) and send input back. All four and own login, but the frames carry no audio, the method is experimental, and it is not light. *Conclusion:* sound would still come from the source window on the same Mac.

## 2. Existing tools

"Pushed" is the GitHub `pushed_at` date. Most agent-wait repos are a few days of work with few or no stars, so treat maintenance as unproven. None of the agent-wait tools read lists Facebook Reels.

| Tool | How it shows video | Sites | Login | When agent is done | Licence, last push | Conf. |
|---|---|---|---|---|---|---|
| [time-to-work](https://github.com/OGMonK/time-to-work) (VS Code + Claude hooks) | 420x820 Chrome/Edge/Brave window, own profile; VS Code panel only for embeddable URLs | Shorts, TikTok, Webtoon, custom | Own, in separate profile | Closes, focuses Claude input | MIT, 2026-11-26 | Medium |
| [kreslavskiy/doomscroller](https://github.com/kreslavskiy/doomscroller) (macOS) | Reuses a tab in your browser (AppleScript) | Reels, Shorts, any URL | Your browser session | Pauses, switches back | MIT, 2026-11-01 | Medium |
| [teatimedev/doomscroll](https://github.com/teatimedev/doomscroll) | Terminal pane (Ghostty/kitty), `yt-dlp` + `ffmpeg` | TikTok public creators, not your feed | None | Pauses | MIT, 2026-10-02 | Medium |
| [claude-reels](https://github.com/tylerho5/claude-reels) | Chrome app window 390x844, iPhone user agent, private macOS call to float | Reels | Own profile | Closes | none stated, 2026-11-07 | Medium |
| [cursor-brainrot](https://github.com/brayanspagnol/cursor-brainrot) (Linux, Windows) | 3 browser windows | TikTok, Reels, Shorts | Your existing profile (README) | Closes | MIT, 2026-11-09 | Medium |
| [claude-brainrot](https://github.com/unoptimal/claude-brainrot) (macOS) | 4 Chrome windows | TikTok, Reels, Shorts, X | Not stated | Closes | none stated, 2025-12-06 (181 stars) | Medium |
| [agent-reels](https://github.com/YashDuhan/agent-reels) (Linux, Windows) | Small Tauri window or Chrome app window | Reels | Own | Stop/toggle command | MIT, 2026-10-26 | Medium |
| [reel-break](https://github.com/NironR/reel-break) (Windows, Edge) | Separate window/profile | YouTube, Instagram, TikTok | Own | Kill, or pause via DevTools port | MIT, 2026-10-21 | Medium |
| [reels-while-you-wait](https://github.com/jemsley06/reels-while-you-wait) (macOS) | Safari window; auto-scroll by JavaScript from Apple Events | Reels | Safari session | Closes | none stated, 2026-10-11 | Medium |
| [reels-for-claude](https://github.com/lennbuu/reels-for-claude) | Claude desktop browser pane, or Chrome window | Reels | Once, own profile (Chrome) | Closes | MIT, 2026-11-27 | Medium |
| [Claude Scroll](https://marketplace.visualstudio.com/items?itemName=HalilAkkaya.claude-scroll) (VS Code) | Browser window beside VS Code | Shorts | Not stated | Closes | not stated, v0.1.14 | Medium |
| [Gurugokul05/doomscroller](https://github.com/Gurugokul05/doomscroller), [scrollbreak](https://github.com/chinhcoolngau2006/scrollbreak) (Windows) | Browser focus/window switching | social feeds | n/a | Switches back | not checked | Low |
| [VibeScroll](https://vibescroll.net/) (Mac app, macOS 14+) | Own always-on-top player | Shorts, Reels, TikTok | Optional | No agent hook described | not stated, v2.10.1, "free to start" | Medium |
| [TDPlay OS side panel](https://chromewebstore.google.com/detail/tdplay-os-%E2%80%94-side-panel-fo/hkacdfhmaojpanffljaecpclcdaghaja) | Side panel, frame header removed for panel only | Instagram | Your Chrome session | No agent hook | not stated, v1.9.0, 2026-10-10, 3 users | Medium |

## 3. Technical ways and limits

| Way | What sources say | *Conclusion* for claude-manager |
|---|---|---|
| Iframe in the dashboard (`127.0.0.1`) | Cross-site cookies need `SameSite=None; Secure`; storage is partitioned | Only YouTube embed and TikTok player. An extension removing headers would still leave logins unreliable |
| Extension page or side panel iframe | Third-party cookies "are never blocked" under a `chrome-extension://` top-level page; host permissions make requests same-site; the embedded site uses the extension origin as partition key ([doc](https://developer.chrome.com/docs/extensions/develop/concepts/storage-and-cookies)). `tabIds` rules are session-only; `TAB_ID_NONE` matches non-tab requests ([DNR](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest)) | Whether the side panel counts as that top-level case is not confirmed. TDPlay also has to rewrite `Referer`/`Sec-Fetch-*` for Instagram |
| Installing the extension | Branded Chrome 137+ ignores `--load-extension`; use Developer mode "Load unpacked" ([Chromium group](https://groups.google.com/a/chromium.org/g/chromium-extensions/c/1-g8EFx2BBY/m/S0ET5wPjCAAJ)) | One manual step per profile |
| Split View | `splitViewId` Chrome 140+; `createSplit()`, `splitWithTabId` Chrome 155+ ([doc](https://developer.chrome.com/docs/extensions/reference/api/tabs)). Stable is around Chrome 159 ([Wikipedia](https://en.wikipedia.org/wiki/Google_Chrome), Low) | Best fit for a dashboard tab |
| IWA `<controlledframe>` | Only inside Isolated Web Apps ([doc](https://developer.chrome.com/docs/iwa/controlled-frame)); IWA features are for managed users and "selected partners and customers" ([Admin help](https://support.google.com/chrome/a/answer/15820883?hl=en)) | Not usable on an unmanaged Mac |
| Document Picture-in-Picture | Floats on top, cannot navigate, needs a user gesture, never outlives the opener ([doc](https://developer.chrome.com/docs/web-platform/document-picture-in-picture)); may contain cross-origin iframes ([spec](https://github.com/WICG/document-picture-in-picture/blob/main/spec.bs)) | Cannot host a real feed page. Could float embeds or a screencast canvas |
| `--app` window + CDP | Chrome 136+ ignores the debug port/pipe on the default profile; needs another `--user-data-dir` ([Chrome blog](https://developer.chrome.com/blog/remote-debugging-port), High). Open port exposes cookies; README says Google may refuse sign-in with it ([reel-break](https://github.com/NironR/reel-break)) | Prefer `--remote-debugging-pipe` over a TCP port; test Google sign-in |
| CDP screencast into the page | Image frames only, no audio field, experimental ([protocol](https://raw.githubusercontent.com/ChromeDevTools/devtools-protocol/master/pdl/domains/Page.pdl)). Covered, minimised or background windows can stop sending frames ([example report](https://github.com/SkillfulAgents/tabtender/pull/1), Low) | Source window must stay rendering |
| Tab capture (`getDisplayMedia`) | User picks the tab; audio is opt-in ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia)). `forwardWheel()` scrolls the captured tab, Chrome 136+ desktop, permission prompt ([doc](https://developer.chrome.com/docs/web-platform/captured-surface-control)) | Mirror plus scroll with no extension, but no click or like, and a picker each session |
| Electron `WebContentsView` | Loads any URL as a child view ([doc](https://www.electronjs.org/docs/latest/api/web-contents-view)) | All four, but a second Chromium, new logins, and no longer a plain web app |
| Tauri child webview | Multiple webviews need the `unstable` feature; a separate `WebviewWindow` is stable ([docs.rs](https://docs.rs/tauri/latest/tauri/window/struct.Window.html), Low) | Lighter than Electron; WebKit playback per site untested |
| WKWebView | Default data store persists ([Apple](https://developer.apple.com/documentation/webkit/wkwebviewconfiguration/websitedatastore)) | Native app needed; logins untested |
| CEF | Persistent cookies need a `cache_path` ([settings](https://cef-builds.spotifycdn.com/docs/127.0/structcef__settings__t.html), Low) | Heaviest to build; no reason to pick it |
| Embedded-browser Google sign-in | Google bans OAuth requests from embedded user agents a developer controls ([policy](https://developers.google.com/identity/protocols/oauth2/policies), High) | The policy is about OAuth; whether direct YouTube sign-in fails in these shells is not confirmed |

## 4. Official routes

| Site | What exists | Personal feed? | Conf. |
|---|---|---|---|
| YouTube | Embed player; API autoplay only when more than half visible, one autoplaying player per page ([RMF](https://developers.google.com/youtube/terms/required-minimum-functionality), Low). Data API `activities.list?home` is deprecated ([doc](https://developers.google.com/youtube/v3/docs/activities/list)) | No | Medium |
| YouTube without key | `youtube.com/feeds/videos.xml?channel_id=UC...`: last 15 uploads, Shorts mixed in; `playlist_id=UUSH...` for Shorts only is undocumented | No, per channel | Low |
| TikTok | [Embed Player](https://developers.tiktok.com/doc/embed-player/): one video, autoplay, loop, `onStateChange`. [Display API](https://developers.tiktok.com/docs/en/display-api-overview): the authorising user's own videos | No For You endpoint found | Medium |
| Instagram | Basic Display API ended 2024-12-04 (Low). [oEmbed](https://developers.facebook.com/blog/post/2026/06/15/tokenless-access-to-meta-oembed-apis/): single public post, tokenless since 2026-06-15 (Low) | None found | Low |
| Facebook | oEmbed for single public post or video (same source) | None found | Low |

*Conclusion:* an own "For You" feed is only available on the sites themselves. An embed-only player can show chosen channels or videos, never the user's feed.

## 5. Terms and account risk

| Site | Quote | Frames / auto-scroll | Source |
|---|---|---|---|
| YouTube (effective 2023-12-15 on the US page fetched; a search summary said 2025-03-17) | No access "using any automated means (such as robots, botnets or scrapers) except" public search engines, written permission, or law | Embeddable player is allowed; auto-scroll not named in what was read | [terms](https://www.youtube.com/t/terms?hl=en&gl=US) |
| TikTok US (updated 2026-07-15) | No scraping or extraction "using any automated system or software, including automated 'bots,'" unless approved; may ban or suspend "at any time and without prior notice" | No framing clause found | [US terms](https://www.tiktok.com/legal/page/us/terms-of-service/en) |
| TikTok rest of world (published 2026-12-15, effective 2027-01-14) | No scraping or crawling "whether by hand or using automated tools like bots" without written approval | No framing clause found | [ROW terms](https://www.tiktok.com/legal/page/row/terms-of-service/en) |
| Facebook (effective 2025-01-01) | "You may not access or collect data from our Products using automated means (without our prior permission)"; may suspend or disable | No framing clause found. A tracker reports a 2026-07 revision, not verified ([PolicyWatcher](https://policywatcher.online/change/6851aafc-7813-4bf9-aef3-794dc09cba9f)) | [terms](https://www.facebook.com/legal/terms?locale=en_US) |
| Instagram | Help page: restriction for "automating access to or collecting information in an automated way without our permission" | Official Terms of Use page could not be read | [help](https://en-gb.facebook.com/help/instagram/740480200552298/) |

*Conclusion (not legal advice):* a person scrolling in a real Chrome window is ordinary use. Auto-scroll, injected scripts, a spoofed user agent and header removal are progressively more exposed. No source read reports an account banned for auto-scrolling, and none says it is safe.

## 6. Not confirmed

- Nothing was run: playback, login and pause on each of the four sites in any option.
- Split View in an installed Chrome app window; minimum pane width; which Chrome version the owner has.
- Side panel login and partitioning for TikTok, Facebook and YouTube.
- Instagram Terms of Use text (official page not readable); any clause on frames or auto-scroll for Instagram.
- A Facebook or Instagram home-feed API (absence not proven from an official page).
- Google sign-in with `--remote-debugging-pipe`.
- How claude-manager's own controlled Chrome is launched (its code was not read).
