# Blood Browser against our browser (T-2723, 1 January 2027)

Question: <https://github.com/context-dot-dev/blood-browser> says it is much faster than Chrome. Is that true here, why, and what should
our `claude-manager browser` do with it?

Measured on the iMac M1 with 8 GB, macOS 15.6.1: Blood 0.1.14 (release binary, checksum matches, run in a sandbox with its own folder),
Google Chrome 159, agent-browser 0.45.1. Times are medians; the Mac was in light use, so differences under 15 % mean nothing.

## Answer

- **The claim holds for starting, memory and pictures, not for loading real pages.** One page from a cold start to a picture: a small
  page 34 ms against 763 ms, real sites mostly 1.2 to 2 times faster, a news site (Kompas) four times *slower* and one crash.
- **Our own UI check (`browser qc`) ran about twice as fast on it**, with the same findings on nearly every page, and with no change to
  our code except the address of the browser program.
- **Not ready to be our browser.** The project is one week old, calls itself pre-alpha, has no security audit, says its processes are
  "not a sandbox", plays no video or sound, and was twice as slow on our own page with charts.
- **Recommendation:** keep Chrome. Take the one cheap gain this study found for Chrome (15 to 29 % off a UI check, below). Look at Blood
  again when it has a stable release; the switch is one program address, so waiting costs nothing.

## What it is

A new engine written from zero in the language Blood: no Chromium, no V8. By Context.dev, MIT licence, repository created on
25 December 2026, about 6,000 stars and 291 open issues. One 26 MB program with a command line, an HTTP service, MCP, and the same remote
control protocol as Chrome (CDP), which is why our tools could drive it unchanged. Linux and Apple Silicon; Windows experimental; no Intel
Mac. On the Mac its JavaScript runs without a compiler (interpreter only).

Its own numbers: 34 times less memory on a 933-page crawl, 3.8 times faster crawling, 7 times faster from launch to picture on a small page,
1.8 to 2.1 times on real pages, all on Linux against `chrome-headless-shell` 151. It also says "The gap is biggest on light pages. On heavy
sites it shrinks, and Chrome wins some." That matches what we saw.

Why it is fast: one small process per page that starts in milliseconds; nothing is laid out or drawn until somebody asks; pictures are drawn by
the processor straight into memory, without a graphics process and without waiting for a screen frame.

## One page, cold start to picture

| Page | Blood | Chrome |
|---|---|---|
| small page | 34 ms | 763 ms |
| app with 2,000 cards | 161 ms | 760 ms |
| example.com | 375 ms | 755 ms |
| Hacker News | 1,457 ms | 1,947 ms |
| Wikipedia "Bali" | 877 ms | 1,479 ms |
| MDN | 756 ms | 1,069 ms |
| GitHub | 956 ms | 1,416 ms |
| react.dev | 943 ms | 1,395 ms |
| Tailwind | 1,357 ms | 1,586 ms |
| Kompas | **17,380 ms, one crash** | 4,415 ms |

With both browsers already running: ready after 26 against 440 ms, 6 against 172 MB idle, 27 to 209 against 240 to 448 MB with a page (Kompas
567 against 794). Loading itself is mostly *slower* in Blood (Wikipedia 754 against 453 ms); the picture is what it wins (10 to 60 against
194 to 361 ms).

## Our own commands on both

Same copy of our source, five runs, milliseconds:

| Step | Blood | Chrome | | Step | Blood | Chrome |
|---|---|---|---|---|---|---|
| open | 607 | 1,291 | | upload | 334 | 409 |
| snapshot | 289 | 305 | | shot | 279 | 387 |
| fill | 333 | 448 | | follow a link | 459 | 625 |
| click | 351 | 535 | | back | 423 | 471 |
| select | 347 | 423 | | close | 452 | 383 |

Everything worked: forms, upload, download, a saved profile, links, back, ad blocking. About 170 ms of every command is our own program
starting, and an agent's turn between two commands takes seconds, so a faster engine is hardly felt in step-by-step work.

`browser qc` (three sizes, light and dark, checks and pictures), milliseconds:

| Page | Blood | Chrome |
|---|---|---|
| our dashboard, Tasks | 2,901 | 6,704 |
| our dashboard, Settings | 3,406 | 6,335 |
| our dashboard, Workspace | 3,486 | 5,471 |
| our dashboard, Team | 3,968 | 8,364 |
| **our dashboard, Usage (charts)** | **15,243** | 7,433 |
| react.dev | 6,339 | 8,393 |
| Tailwind | 7,840 | 9,302 |
| Hacker News | 6,979 | 7,534 |
| Wikipedia "Bali" | 13,521 | 11,379 |

None of 24 repeats failed. Findings were the same on Hacker News, Wikipedia and react.dev; on Tailwind Blood missed some contrast faults.

Differences seen in the pictures: one search icon missing (Tailwind, dark, phone), and text a touch wider, so some lines break at another
word. Good enough for a quick check; the last word on looks must stay with the browser people use.

Other limits: after "back" a form is empty again; sites with bot protection block it; no video or sound; its text says not to run it "on a
machine with secrets you can't afford to lose", so never with a logged-in profile.

## Where Chrome loses the time, and what we can take

A trace of one check of our Tasks page (6.6 s in Chrome, 2.8 s in Blood): opening 886 against 391 ms; each of the seven pictures 181 to
303 against 10 to 25 ms; each wait for a drawn frame after a change of size 150 to 415 against 23 to 107 ms. So the gap is pictures and
waiting for frames, not loading.

Tried on Chrome, same engine, same findings:

| Idea | Result |
|---|---|
| `--disable-frame-rate-limit --disable-gpu-vsync` | Tasks 5,954 → 5,037 ms (-15 %), Usage 7,315 → 5,200 ms (-29 %), react.dev 8,416 → 6,638 ms (-21 %); seven runs each (react.dev four) |
| the same flags on a page left open | still page 3 % of one core, as before; page with an animation **108 %** instead of 3 % |
| `chrome-headless-shell` (106 MB more to download) | 5,401 against 5,908 ms, opening and scrolling no better: not worth it |
| no graphics process, other picture formats | no gain |

The frame flags therefore belong only in the short-lived browser that `browser qc` opens and closes itself, never in a session that stays open.

## Not checked

Live view and recording on Blood, sites with bot protection (taken from its own documentation), long sessions, other Macs.
This corrects `browser-light-t2252.md`, which said no other engine could judge looks: this one nearly can.
