# Fast, low-token UI checks for agents (T-2252, research as of 2026-12-29)

## Answer: build in this order (ranking is this report's judgement; no gain was measured)
1. One `check` call: every width x light/dark x state, returning text findings only (overflow, clipped text, tap size, plus axe contrast and names). One call replaces many, with no picture tokens.
2. Cheaper pictures: cap the size, skip unchanged ones, crop to the element with the finding.
3. One contact sheet for a visual look. It saves calls; it saves tokens only if scaled down.
4. Live view: confirm the screencast stops with no viewer, then try `maxFramesInFlight`. Start by using agent-browser's own `batch`, `a11y`, `diff` and `--if-changed`.

**How to read:** "Date" is the source's own date; "read" means undated, read 2026-12-29. All links were accessed 2026-12-29.
Conf.: H = official docs or source, M = one maker or one person's measurement, L = second-hand.
Pages were read through a fetch tool that summarises them, so check a number at its link before relying on it.

## 1. Checking tools for agents

| Thing | What it gives | Number | Limit | Link | Date | Conf. |
|---|---|---|---|---|---|---|
| agent-browser 0.45.1 (ours) | `batch` of steps; `--observe` returns only what changed | no number found | Docs site may be newer than our copy | [release](https://api.github.com/repos/vercel-labs/agent-browser/releases/latest), [snapshots](https://agent-browser.dev/snapshots) | 2026-12-15 | H |
| agent-browser commands | `set viewport`, `set device`, `set media` dark/light, `hover`, `focus`, `screenshot --annotate`, `a11y`, `vitals` | no number found | No matrix or contact-sheet command seen | [commands](https://agent-browser.dev/commands) | read | H |
| Playwright CLI 0.1.27 | `resize`, `set-color-scheme`, `hover`, `run-code` (many steps, one call), `show --annotate` for a person | "token-efficient", maker's claim, no number found | No batch or sheet command seen | [repo](https://github.com/microsoft/playwright-cli), [release](https://api.github.com/repos/microsoft/playwright-cli/releases/latest) | 2026-12-17 | H |
| Playwright 1.66 library | WebP screenshots (1.62), aria snapshot with boxes (1.60), `page.screencast` (1.59) | no number found | A library, not an agent tool | [notes](https://playwright.dev/docs/release-notes), [1.66.1](https://api.github.com/repos/microsoft/playwright/releases/latest) | 2026-12-18 | H |
| Playwright MCP | `--snapshot-mode none`, `--image-responses omit`, snapshot `depth` and `boxes` | CLI is leaner than MCP: maker's claim, no number | Tool definitions cost context | [repo](https://github.com/microsoft/playwright-mcp) | read | H |
| Chrome DevTools MCP 1.17.0 | `emulate` (scheme, viewport, contrast, motion), Lighthouse audit, `--slim` (3 tools), CLI | no number found | No batch tool and no hover-state option seen; each `emulate` replaces the last | [tools](https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/main/docs/tool-reference.md), [release](https://api.github.com/repos/ChromeDevTools/chrome-devtools-mcp/releases/latest) | 2026-12-17 | H |
| Stagehand 4.5.0 | Trimmed accessibility tree, screenshot | "exactly the page context", maker's claim, no number | No visual check described; its cache is a paid service | [repo](https://github.com/browserbase/stagehand), [release](https://api.github.com/repos/browserbase/stagehand/releases/latest) | 2026-12-16 | M |
| browser-use 1.0.12 | CLI plus MCP with 4 tools, incl. `browser_exec` and `browser_screenshot` | no number found | No visual check described; cloud browsers are paid | [repo](https://github.com/browser-use/browser-use), [release](https://api.github.com/repos/browser-use/browser-use/releases/latest) | 2026-12-08 | M |
| facetshot 0.1 (new in 2026) | One call: desktop/tablet/phone x light/dark/large text, one contact sheet per screen, plus `check` without pictures | no number found (tokens, time) | 1 star, "early"; hover/focus not mentioned; MIT; needs Bun and Playwright | [repo](https://github.com/Sung-eon/facetshot), [meta](https://api.github.com/repos/Sung-eon/facetshot) | created 2026-11-13 | M |

**Tokens per page (third party only, method not given):** agent-browser 200-400 per page; Playwright CLI 13,000+ per snapshot; 10 steps cost about 114K (Playwright MCP) against 27K (CLI).
All come from one [blog](https://www.ytyng.com/en/blog/ai-browser-automation-tools-comparison-2026) (2026-03-27, partly quoting others, conf. L). The pages measured differ or are not stated, so do not compare them.

**Hover and focus without moving the mouse:** DevTools `CSS.forcePseudoState` (not marked experimental; valid values not listed) ([source](https://raw.githubusercontent.com/ChromeDevTools/devtools-protocol/master/pdl/domains/CSS.pdl), read, H).

## 2. Automatic checks without a model

| Thing | What it gives | Number | Limit | Link | Date | Conf. |
|---|---|---|---|---|---|---|
| axe-core 4.14.1, MPL-2.0 | Contrast, missing names, labels, zoom block | "57% of WCAG issues on average", maker's claim, method not given | Unsure cases come back "incomplete"; one theme and width per run | [repo](https://github.com/dequelabs/axe-core), [release](https://api.github.com/repos/dequelabs/axe-core/releases/latest) | 2026-11-16 | H |
| axe `target-size` | Tap targets (WCAG 2.5.8) | 24x24 px minimum | **Off by default**: must be switched on | [rules](https://raw.githubusercontent.com/dequelabs/axe-core/develop/doc/rule-descriptions.md) | read | H |
| axe run time | `axe.run` in Chromium 159 | 57 ms at 293 elements; 281 ms at 2,481; 1,761 ms at 16,918 | M3 Max, median of 5, 71 rules; measured by a rival's author | [article](https://dev.to/tpbraun/announcing-glance-012-axe-core-4141s-api-with-axerun-303x-faster-on-a-17000-element-page-4fch) | 2026-12-24 | M |
| glance 0.1.2, MIT/Apache | Same API as axe, faster | 40 to 581 ms on the same pages, maker's claim | New and third party; same machine and method as above | [article](https://dev.to/tpbraun/announcing-glance-012-axe-core-4141s-api-with-axerun-303x-faster-on-a-17000-element-page-4fch) | 2026-12-24 | M |
| `agent-browser a11y` | Embedded axe-core, works under strict CSP, filter by tag or selector | no number found | Needs a CDP browser (Chrome is fine) | [commands](https://agent-browser.dev/commands) | read | H |
| Lighthouse, Apache-2.0 | Accessibility score and audits | run time: no number found | DevTools MCP audit leaves out performance | [repo](https://github.com/GoogleChrome/lighthouse), [tool](https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/main/docs/tool-reference.md) | read | H |
| Layout Instability (`layout-shift`) | Shift score and the elements that moved | no number found (cost) | Not in all browsers; `agent-browser vitals` reports CLS | [MDN](https://developer.mozilla.org/en-US/docs/Web/API/LayoutShift) | 2026-11-10 | H |
| layout-guards, MIT | In-page function: unreachable sideways content, clipped content, scroll lock, fixed bars over controls, tap targets | default tap size 44 px (can be 24) | No text-over-text check (search summary); 0 stars | [repo](https://github.com/stavares843/layout-guards), [meta](https://api.github.com/repos/stavares843/layout-guards) | created 2026-12-06 | M |
| layout-inspector, MIT | Overlap, clipping, truncated text, covered content, sideways scroll; short output | at most 10 issues shown; time: no number found | Python/Playwright; small project | [repo](https://github.com/Rixmerz/layout-inspector) | read | M |
| tabbable, MIT | Elements in tab order | no number found | Computed list, not real Tab presses; judging the order is ours | [repo](https://github.com/focus-trap/tabbable) | read | H |
| axe `focus-order-semantics` | Checks roles of elements in the focus order | no number found | Experimental, off by default; no ready tool found that judges the order itself | [rules](https://raw.githubusercontent.com/dequelabs/axe-core/develop/doc/rule-descriptions.md) | read | H |

## 3. Pictures

Claude cost is `ceil(width/28) x ceil(height/28)` tokens. Models 4.7 and later: up to 2576 px long edge and 4,784 tokens; others: 1568 px and 1,568. Format and file size do not change the token count; size in pixels does.

| Screenshot size | Tokens, 4.7 and later | Tokens, older | How obtained | Link | Date |
|---|---|---|---|---|---|
| 390x844 (phone) | 434 | 434 | computed from the formula | [vision docs](https://platform.claude.com/docs/en/build-with-claude/vision) | read |
| 768x1024 (tablet) | 1,036 | 1,036 | computed | [vision docs](https://platform.claude.com/docs/en/build-with-claude/vision) | read |
| 1280x800 | 1,334 | 1,334 | computed | [vision docs](https://platform.claude.com/docs/en/build-with-claude/vision) | read |
| 1440x900 | 1,716 | scaled down to fit 1,568 | computed | [vision docs](https://platform.claude.com/docs/en/build-with-claude/vision) | read |
| 1920x1080 | 2,691 | 1,560 (becomes 1456x819) | from the docs | [vision docs](https://platform.claude.com/docs/en/build-with-claude/vision) | read |
| 3840x2160 | 4,784 | 1,560 | from the docs | [vision docs](https://platform.claude.com/docs/en/build-with-claude/vision) | read |
| 720x450 (1440x900 halved) | 442 | 442 | computed | [vision docs](https://platform.claude.com/docs/en/build-with-claude/vision) | read |

Computed: phone + tablet + 1440x900 cost 3,186 tokens per theme, 6,372 for both. A sheet of them at full size would be wider than 2576 px, so it gets scaled down and text shrinks. Prefer sheets for overview, then crop.

| Thing | What it gives | Number | Limit | Link | Date | Conf. |
|---|---|---|---|---|---|---|
| Readable text | PNG, or lossy WebP/JPEG checked by eye; resize before sending | minimum readable text size: no number found | Heavy JPEG can make text hard to read | [vision docs](https://platform.claude.com/docs/en/build-with-claude/vision) | read | H |
| DevTools MCP size flags | `--screenshotMaxWidth/Height`, format, quality | no number found | An idea to copy; default is PNG, no cap | [config](https://raw.githubusercontent.com/ChromeDevTools/chrome-devtools-mcp/main/docs/configuration.md) | read | H |
| agent-browser `screenshot --if-changed --threshold` | No new picture if nothing changed | example threshold 1% | Confirm it exists in 0.45.1 | [commands](https://agent-browser.dev/commands) | read | H |
| agent-browser `diff screenshot` | Changed pixels in red, count and percentage | threshold default 0.1 | Different sizes: no comparison; PNG/JPEG baseline only | [diffing](https://agent-browser.dev/diffing) | read | H |
| pixelmatch 8.0.0, ISC | No dependencies; new OKLab metric; `windowSize`, `ignoreMask` | speed: no number found on its page | Diff counts differ from older versions | [release](https://api.github.com/repos/mapbox/pixelmatch/releases/latest), [repo](https://github.com/mapbox/pixelmatch) | 2026-10-06 | H |
| odiff 4.5.1, MIT | Native diff, ignore regions | 1.17 s vs pixelmatch 7.71 s (full page); 1.95 vs 10.61 s (8K): maker's claim, method not given (no machine) | pixelmatch version not given | [repo](https://github.com/dmtrKovalenko/odiff), [release](https://api.github.com/repos/dmtrKovalenko/odiff/releases/latest) | 2026-12-08 | M |
| BlazeDiff 7.0.0, MIT | Faster diff (Rust, WASM, JS) | 3.33x odiff 4.3.8 over 34 fixtures (2.37 s vs 7.89 s), maker's claim; M1 Max, mean of 25 | odiff version is older than 4.5.1 | [benchmark](https://www.blazediff.dev/vs/odiff) | 2026-11-12 | M |
| Honeydiff, MIT | Returns changed **regions** with bounds: good for cropping | about 2.8 ms default screenshot case: maker's claim, method not given | Image size of that case not given | [repo](https://github.com/vizzly-testing/honeydiff) | read | M |

**Sources disagree on BlazeDiff against odiff:** its [benchmark page](https://www.blazediff.dev/vs/odiff) says 3.33x (run 2026-11-12); its [repo](https://github.com/teimurjan/blazediff) says 5.1-5.9x on 4K (read 2026-12-29, method not given there). Both are the maker's claims.

## 4. Live picture of a headless page

| Thing | What it gives | Number | Limit | Link | Date | Conf. |
|---|---|---|---|---|---|---|
| `Page.startScreencast` | jpeg/png, `quality`, `maxWidth/Height`, `everyNthFrame`, `maxFramesInFlight`, `sendLastFrame` | no number found | Experimental | [protocol source](https://raw.githubusercontent.com/ChromeDevTools/devtools-protocol/master/pdl/domains/Page.pdl) | read | H |
| agent-browser stream loop | JPEG, every frame, acks on arrival; **stops the screencast at zero clients** | no number found (CPU) | Read on `main`, not the 0.45.1 tag; `maxFramesInFlight` not set | [source](https://raw.githubusercontent.com/vercel-labs/agent-browser/main/cli/src/native/stream/cdp_loop.rs) | read | H |
| agent-browser stream settings | Quality and max size by environment variable; `maxFps` per client | 1280x720: about 54 KB/frame at q80, 25 KB at q20; 9 KB at 640x360 q20: maker's claim, method not given | Bytes, not CPU | [streaming](https://agent-browser.dev/streaming) | read | M |
| `maxFramesInFlight` 3 to 6 | About twice the frame rate | 25.9 to 51.6 fps, 0.96 to 1.04 cores (animated canvas); Apple Silicon, Chrome 154, JPEG q70 1280x800, 8 s | Acked 100 ms late there; agent-browser acks at once, so expect less gain. PR closed, not merged | [PR](https://github.com/pingdotgg/t3code/pull/19462) | 2026-10-14 | M |
| Screencast CPU, software | 1440x900 at scale 2, `--disable-gpu` | 30.8 fps at 2.8 cores; scale 1 with GPU: 60 fps at 2.8 cores | Ryzen 9 5950X + RTX 3080 Ti, Chrome 156 | [issue](https://github.com/pingdotgg/t3code/issues/26523) | 2026-10-28 | M |
| Screencast CPU, large canvas | 3200x1800, `--disable-gpu` | 40.5-41.8 fps at 5.13-5.18 cores | Ryzen 9 9950X, Chrome 159; heavy case | [issue](https://github.com/pingdotgg/t3code/issues/26523) | 2026-12-24 | M |
| `Page.startScreenRecording` (Chrome 153+) | Chrome's own AV1 MP4/WebM recording | Same case: 57 fps at 2.40-2.57 cores. [Other test](https://github.com/paulirish/chrome-capture) (undated, M4 Max, 1280x800): 450 KB vs 10.5 MB sent | Experimental; use as a live feed **not verified** | [issue](https://github.com/pingdotgg/t3code/issues/26523) | 2026-12-24 | M |
| Nobody watching, or still page | No repaint means no frames | [PR 1](https://github.com/pingdotgg/t3code/pull/19462): 0 fps, 0 cores (2026-10-14). [PR 2](https://github.com/GUYI-AI/gugu/pull/6027): 0 frames but 5% CPU (app + Chrome, "macOS test machine", method partly given) | These are still pages. An animating page with no viewer: no number found (stop the screencast) | [PR 2](https://github.com/GUYI-AI/gugu/pull/6027) | 2026-12-19 | M |
| WebCodecs | A possible encoder for the live feed | CPU in headless Chrome: no number found | No WebCodecs capture seen in the protocol source | [protocol source](https://raw.githubusercontent.com/ChromeDevTools/devtools-protocol/master/pdl/domains/Page.pdl) | read | M |

The screencast figures that look far apart (30.8 fps at 2.8 cores; 51.6 fps at about 1 core) use different machines, pages and Chrome versions.

## Not opened or not usable
- https://chromedevtools.github.io/devtools-protocol/tot/Page/ gave only a redirect notice; the protocol source on GitHub was used instead.
- The Chromium issue on screencast CPU (issues.chromium.org/issues/40934921) was seen in search results only and is not used.

## Not verified
- No tool was run or downloaded. Nothing here was tried against our Chrome 159 and agent-browser 0.45.1.
- How the agent's own file reader resizes a saved picture before the model sees it was not checked.
