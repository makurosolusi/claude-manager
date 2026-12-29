# A lighter headless browser (T-2252)

**Try, biggest measured gain first** (other people's numbers, none measured on our M1 with 159):
1. One Chrome for all sessions, one browser context each: extra session 92 MiB, not 369 MiB (-75%). Needs code; agent-browser 0.45.1 does not have it.
2. `chrome-headless-shell` via `--executable-path`: up to -51% memory and 445 -> 124 ms start (M4 Pro Mac). Smallest change, so test it first.
3. Flags: `--renderer-process-limit=1` (Chromium 532 -> 355 MB), then a JS heap cap (-9%). Tests disagree; measure each.
No other engine found that is lighter and also shows what Chrome users see.

All links read 2026-12-29. "Undated" = the page shows no date. Last word in "Limit" = confidence (high, medium, low).
Adding up process sizes counts shared memory more than once, so compare setups by PSS (Linux) or one same method (Mac).

## 1. chrome-headless-shell

| Thing | What it gives | Number | Limit | Link | Source date |
|---|---|---|---|---|---|
| Release, Chrome 159 | 159.0.8154.112 for mac-arm64, linux64, linux-arm64 | see sizes below | not installed with Chrome; high | [version list](https://googlechromelabs.github.io/chrome-for-testing/latest-versions-per-milestone-with-downloads.json) | 2026-12-28 |
| Download, mac-arm64 | small package | 105.9 MB zip (full Chrome for Testing: 201.5 MB) | compressed size; high | [shell](https://storage.googleapis.com/storage/v1/b/chrome-for-testing-public/o/159.0.8154.112%2Fmac-arm64%2Fchrome-headless-shell-mac-arm64.zip), [full](https://storage.googleapis.com/storage/v1/b/chrome-for-testing-public/o/159.0.8154.112%2Fmac-arm64%2Fchrome-mac-arm64.zip) | 2026-12-16 |
| Download, linux64 | same | 132.0 MB zip | full Linux size not checked; high | [metadata](https://storage.googleapis.com/storage/v1/b/chrome-for-testing-public/o/159.0.8154.112%2Flinux64%2Fchrome-headless-shell-linux64.zip) | 2026-12-16 |
| Download, linux-arm64 | same | 130.1 MB zip | high | [metadata](https://storage.googleapis.com/storage/v1/b/chrome-for-testing-public/o/159.0.8154.112%2Flinux-arm64%2Fchrome-headless-shell-linux-arm64.zip) | 2026-12-16 |
| Mac test, M4 Pro 24 GB, macOS 15.6.1, CfT 149 | start and memory | start 124 vs 445 ms; peak RSS, 5 pages 477 vs 975 MB (second run 417 vs 799) | Playwright 1.61.1; seller of another browser; medium | [Gologin](https://gologin.com/blog/best-headless-browsers/) | 2026-11-10 |
| Mac M1 test (CfT 154), 1 and 5 tabs | memory | RSS 1.11-1.17 vs 1.65-1.75 GiB; 5 tabs 2.04-2.12 vs 2.82-2.85 GiB | one run, two machines pooled; shell had extra flags; low-medium | [chromeria #572](https://github.com/toolboxmd/chromeria/issues/572) | 2026-10-20 |
| Linux VM, EPYC 8 vCPU, CfT 157 | memory, start | peak PSS 216 vs 360 MB; start 2285 vs 2304 ms (includes 1 s page delay) | one React page: no start gain here; medium | [Ujeebu](https://ujeebu.com/blog/new-headless-browsers-for-scraping-and-ai-agents) | 2026-11-19 |
| Linux i7-9700, CfT 154, 10 real sites | memory and processor | settled PSS 1801 vs 2056 MB (-12%); idle CPU 70% vs 7.2% of a core; CPU to settle 131.6 vs 89.3 s | shell is WORSE on processor; 3 runs; medium | [ecomexperts](https://ecomexperts.au/blog/headless-browser-performance/) | 2026-10-09 |
| Same drawing? | no full match | no number found | fonts and canvas/screenshots can differ; redo picture baselines; medium | [Browser Layer](https://thebrowserlayer.com/posts/chromium-headless-mode-differences-between-old-and-new-headless) | 2026-08-14 |
| Behaviour | maker says it does not fully match Chrome | no number found | emoji and colour scheme: no comparison found; high | [Puppeteer](https://pptr.dev/guides/headless-modes) | undated |
| Video | H.264 may not play | no number found | CfT 149 shell on Windows failed to decode although it reported support; a second reporter's shell could decode; low | [OpenChatCut #162](https://github.com/0xsline/OpenChatCut/issues/162) | 2026-09-22 to 27 |
| Profile, screencast, downloads, dialogs | Playwright drives this shell by default when headless | no number found | no shell-specific test found: try all four (old headless saved PDFs as downloads); low | [Playwright](https://playwright.dev/docs/browsers), [Browser Layer](https://thebrowserlayer.com/posts/chromium-headless-mode-differences-between-old-and-new-headless) | undated, 2026-08-14 |
| agent-browser 0.45.1 | `--executable-path` or `AGENT_BROWSER_EXECUTABLE_PATH` | no number found | does not find the shell by itself; still adds `--headless=new`, effect on shell untested; medium | [chrome.rs](https://raw.githubusercontent.com/vercel-labs/agent-browser/v0.45.1/cli/src/native/cdp/chrome.rs) | tag v0.45.1 |

## 2. Bun.WebView

| Thing | What it gives | Number | Limit | Link | Source date |
|---|---|---|---|---|---|
| Added in 1.3.12, also in 1.4 | built into Bun; `webkit` (macOS default) or `chrome` (installed Chrome/Chromium/Edge/Brave) | no number found | Linux has Chrome only; high | [1.3.12](https://bun.com/blog/bun-v1.3.12), [1.4](https://bun.com/blog/bun-v1.4) | 2026-04-09, 2026-08-20 |
| Experimental? Sources differ | docs: "experimental and may change" | no number found | neither release post labels it so; high | [docs](https://bun.com/docs/runtime/webview) | undated |
| Functions | navigate, back, forward, reload, evaluate, screenshot, click, type, press, scroll, resize; raw `cdp()` on Chrome | size 1-16384 px | headless only; one call of a kind per view; dialogs, downloads, screencast not documented; high | [docs](https://bun.com/docs/runtime/webview) | undated |
| Storage | `ephemeral` (default) or `{ directory }` | no number found | on Chrome one directory per process; WebKit needs macOS 15.2+; high | [docs](https://bun.com/docs/runtime/webview) | undated |
| Process model | one browser per Bun process, views are tabs | no number found | separate cookies per view not documented; high | [1.3.12](https://bun.com/blog/bun-v1.3.12) | 2026-04-09 |
| Trap: attaching | Chrome backend first joins an already running Chrome | no number found | could join the user's own Chrome; pass `path`, `argv` or `url: false`; high | [docs](https://bun.com/docs/runtime/webview) | undated |
| Speed, Bun 1.4.4, arm64 Mac 10 cores, 10 rounds (7 quoted) | start / screenshot | Chrome 473-607 / 40 ms; WebKit 336-399 / 14 ms; Playwright shell 267-316 / 23-29 ms | open issue: Chrome backend slower; hash-only navigate never resolves; medium | [bun #48010](https://github.com/oven-sh/bun/issues/48010) | 2026-11-06 |
| Memory, Linux container, Chromium 141 | lowest working memory limit | full 168 MB, shell 104 MB, shell + flags 88 MB; Bun itself 27 MB PSS | a cgroup floor, not comparable to our 1.0 GB; WebKit: no number found; medium | [simonw/research](https://github.com/simonw/research/tree/main/bun-webview-json-api), [notes](https://raw.githubusercontent.com/simonw/research/main/bun-webview-json-api/notes.md) | undated |

## 3. One Chrome shared through browser contexts

| Thing | What it gives | Number | Limit | Link | Source date |
|---|---|---|---|---|---|
| Measured saving, Playwright 1.60, Chromium 148, Linux aarch64 | context instead of browser | 92 vs 369 MiB summed RSS each (baseline about 250 MiB); 3.4 vs 238 ms to create and close | 2 KB local page; real pages cost more; medium | [ACHIVX](https://forum.achivx.com/threads/a-playwright-browsercontext-costs-92-mib-a-whole-browser-370-mib-pool-co) | 2026-06-27 |
| What is lost | no own browser per session | no number found | by design one Chrome: a crash or restart hits every session, launch flags and version are shared (my inference, not from the source); HTTP cache and service worker isolation not tested there; low | [ACHIVX](https://forum.achivx.com/threads/a-playwright-browsercontext-costs-92-mib-a-whole-browser-370-mib-pool-co) | 2026-06-27 |
| agent-browser today | each `--session` has its own daemon and browser | no number found | high | [README v0.45.1](https://raw.githubusercontent.com/vercel-labs/agent-browser/v0.45.1/README.md) | tag v0.45.1 |
| Shared Chrome without isolation | `--cdp` / `connect` with `--pin-tab`, own tab per session | no number found | cookies and storage are shared; high | [v0.34.0](https://github.com/vercel-labs/agent-browser/releases/tag/v0.34.0) | 11 Aug (no year shown) |
| Open PR #1340 | `context new`, `tab new --context` | no measurement (author's estimate 250 vs 400 MB, method not given) | not merged, no human review; contexts inside one browser session; high | [PR #1340](https://github.com/vercel-labs/agent-browser/pull/1340) | 2026-05-09 |
| Closed PR #1117 | `--context` for shared Chrome | no number found | never merged; reviewer found cookies leaked in the first version; high | [PR #1117](https://github.com/vercel-labs/agent-browser/pull/1117) | closed 2026-12-02 |
| Request #1068 | the feature asked for | no number found | last comment 2026-09-05; closing note on #1117 says it moved to Discussions; medium | [#1068](https://github.com/vercel-labs/agent-browser/issues/1068) | 2026-03-29 |

## 4. Flags and DevTools calls

"In 159" = the switch is in the Chromium source at tag 159.0.8154.112. That proves it exists, not that it helps.

| Thing | What it gives | Number | Limit | Link | Source date |
|---|---|---|---|---|---|
| `--renderer-process-limit=1` | no spare renderer | Chromium alone 532 -> 355 MB PSS; all 654 -> 529 average, 906 -> 711 peak | includes a 10 s idle purge; 5 shop/news sites; machine not given; a soft limit; low-medium | [FreeClaw #24](https://github.com/eedeb/FreeClaw/pull/24) | 2026-10-04 |
| `--renderer-process-limit=2` (conflicts with above) | nothing here | PSS 418 -> 423 MB | shell build 1194, Linux arm64, one renderer only; medium | [shipyard #16](https://github.com/cosscom/shipyard/pull/16) | 2026-10-08 |
| `--js-flags=--max-old-space-size=512` | smaller JS heap | PSS 418 -> about 380 MB (-9%) | heavy pages may hit the cap and crash (inference); Mac: no measurable change; medium | [shipyard #16](https://github.com/cosscom/shipyard/pull/16) | 2026-10-08 |
| `--disable-site-isolation-trials`, `--process-per-site` | no gain | no gain over heap cap; isolation off alone 692 vs 654-689 MB baseline | weakens protection between sites; medium | [shipyard](https://github.com/cosscom/shipyard/pull/16), [FreeClaw](https://github.com/eedeb/FreeClaw/pull/24) | 2026-10-08, 2026-10-04 |
| `--in-process-gpu` (in 159) | GPU runs as a thread in the browser process | no verified headless number | GPU no longer has its own process; high (exists) | [source](https://raw.githubusercontent.com/chromium/chromium/159.0.8154.112/content/public/common/content_switches.cc) | tag 159 |
| `--enable-low-end-device-mode` (in 159) | forces low-end mode | no number found | effect on drawing not checked; high (exists) | [source](https://raw.githubusercontent.com/chromium/chromium/159.0.8154.112/base/base_switches.h) | tag 159 |
| `--no-zygote` + limit 1 + heap 32 MB | tested only together, on the shell | floor 104 -> 88 MB | 32 MB heap is too small for real sites (my judgement); medium | [notes](https://raw.githubusercontent.com/simonw/research/main/bun-webview-json-api/notes.md) | undated |
| `--single-process` (in 159) | one process | floor 64 MB for JS | heavy screenshots failed even at 96 MB; unsupported: do not use; medium | [notes](https://raw.githubusercontent.com/simonw/research/main/bun-webview-json-api/notes.md) | undated |
| Memory-pressure notice + garbage collection when idle | frees memory between calls | about 15 MB average, 50 MB peak | machine not given; low | [FreeClaw #24](https://github.com/eedeb/FreeClaw/pull/24) | 2026-10-04 |
| `--disable-features=BackForwardCache` | little | 380 -> 365 MB, within noise | changes Back; medium | [shipyard #16](https://github.com/cosscom/shipyard/pull/16) | 2026-10-08 |
| `--js-flags=--lite-mode`, `--disable-gpu` | no gain | 654 and 663 MB (baseline 654-689) | lite mode about 20% slower; low-medium | [FreeClaw #24](https://github.com/eedeb/FreeClaw/pull/24) | 2026-10-04 |
| `Page.setWebLifecycleState` `frozen` | pauses a page between calls (processor) | no number found | experimental; set `active` before use; in latest protocol, 159 not checked; medium | [Page.pdl](https://raw.githubusercontent.com/ChromeDevTools/devtools-protocol/master/pdl/domains/Page.pdl) | undated |
| What freezing stops | timers, event handlers, promises | no number found | describes Chrome's own freezing, from Chrome 133; high | [Chrome blog](https://developer.chrome.com/blog/freezing-on-energy-saver) | 2025-01-20 |

agent-browser already adds `--disable-renderer-backgrounding` and `--disable-backgrounding-occluded-windows`, which keep hidden pages at full speed ([chrome.rs](https://raw.githubusercontent.com/vercel-labs/agent-browser/v0.45.1/cli/src/native/cdp/chrome.rs), tag v0.45.1); user flags go in `--args`.

## 5. Other engines: can it judge the look of a page?

| Thing | Verdict and why | Number | Limit | Link | Source date |
|---|---|---|---|---|---|
| Playwright WebKit 27.2 (1.66) | YES for a Safari-like look, not Chrome's | no number found | not branded Safari; high | [notes](https://playwright.dev/docs/release-notes), [browsers](https://playwright.dev/docs/browsers) | undated |
| Bun.WebView `webkit` | YES for this Mac's system WebKit, not Chrome's look | speed in section 2; no memory number | macOS only; high | [docs](https://bun.com/docs/runtime/webview) | undated |
| WPE WebKit 2.54.6 | PARTLY: real WebKit for Linux; its headless pictures not checked | no number found | not Chrome's look; low | [releases](https://wpewebkit.org/release/) | 2026-12-23 |
| Firefox (agent-browser 0.45.0, `--engine firefox`) | YES for Firefox's look only; heavier | 10 tabs PSS 4464 vs Chrome 2056 MB | no memory gain; medium | [releases](https://github.com/vercel-labs/agent-browser/releases), [test](https://ecomexperts.au/blog/headless-browser-performance/) | 25 Nov (no year), 2026-10-09 |
| Servo 0.9.0 | NO: web support still being added monthly; has `--headless --output` | no number found | my judgement on compatibility; medium | [blog](https://servo.org/blog/), [options](https://raw.githubusercontent.com/servo/servo/main/ports/servoshell/prefs.rs) | 2026-12-11 |
| Ladybird alpha | NO: alpha for testers | no number found | agent-browser has a `ladybird` provider; high | [site](https://ladybird.org/) | 2026-11-23 |
| Lightpanda 1.0 | NO: partial layout, does not aim to draw like Chrome; PNG is text-only | not counted: pictures unusable | high | [InfoQ](https://www.infoq.com/news/2026/12/lightpanda-1-zig-browser/), [README](https://raw.githubusercontent.com/lightpanda-io/browser/main/README.md) | 2026-12-29, undated |
| Kitesurf (Cloudflare, 2026) | NO: maker says not pixel-perfect, no video or WebGL | not counted: pictures unusable | runs only on Cloudflare; high | [Cloudflare](https://blog.cloudflare.com/kitesurf) | 2026-08-06 |
| Moli (Lexmount) | NO: no pixel parity with Chrome; layout off unless `--layout` | not counted: pictures unusable | high | [GitHub](https://github.com/lexmount/moli) | undated |

## Not opened (not cited as read)

- https://github.com/7empes7s/keelfarm/pull/319 (404; a search summary reported flag numbers, not used)
- https://raw.githubusercontent.com/chromium/chromium/159.0.8154.112/base/base_switches.cc (404; the `.h` file was read)
- https://book.servo.org/running-servoshell.html (404)
- https://servo.org/blog/2026/12/11/november-in-servo/ (404, guessed address; the blog index was read)
- DevTools protocol web pages for Page and Target, and the chromium.org process-model page (redirect or pointer only)

## Still unknown, only a test on our machines will tell

- Memory and start time of the 159 shell against installed Chrome 159 on an M1 8 GB with macOS 15.6.
- Pictures side by side: fonts, emoji, dark scheme, H.264 video; then downloads, dialogs, screencast.
- Saving per context on real pages, and the effect of each flag alone.
