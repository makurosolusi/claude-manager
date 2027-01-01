# DeskDive against our Hands-free (T-2740, 1 January 2027)

Question: the owner read that <https://github.com/lymvista/DeskDive> is lighter, faster and more accurate than our Hands-free
(`claude-manager desktop`). Is that true on a Mac, and what should we take from it?

Looked at: the stable version 0.5.2 (26 December) and 0.6.0-rc1, released today at 17:39 and marked "Latest" on GitHub, so it is what a visitor
downloads now. Both release programs for Apple chips, checksums right. Measured on the iMac M1 with 8 GB, macOS 15.6.1, in a closed box
without network, screen, mouse or keyboard. **DeskDive never saw this screen and never moved this mouse**: that needs the owner's yes
(docs/plans/desktop-engine-t2140.md).

## Answer

Revised the same evening. The first version looked at DeskDive from outside only and said "keep ours". The owner asked to look inside, and he was right
about ours: its road is slow, it is as large as theirs for one system instead of three, and it grew by repairs.

- **Lighter: as a program half true, as code yes.** At rest its test version takes 13 MB where our helper takes 27 to 29 MB; its program is four times larger.
  But its 26,065 lines serve Linux, Windows and Mac with voice. Ours are about 30,000 for the Mac alone (Swift 13,766, server and
  commands about 10,100, spoken orders 7,095), and 9,114 more lines of trials.
- **Faster: the design yes, the product not shown.** One connection stays open, and every act brings its picture back. Ours makes an agent start a command and
  spend another model turn for each look. Nobody has published how long DeskDive takes for a task.
- **More accurate: no evidence.** There is no figure from its maker. The only test of whole tasks we found, by a rival, gave it 3 of 9. Faults
  on the Mac are open, and today's version has a fault in its code that puts clicks in the wrong place on a Retina screen. But ours is not good
  enough either: of 485 real lists since 29 December 59% went through to the end (the rest include refusals that tests wanted).
- **Recommendation:** take the two ideas, not the code: one open session for a whole job, and "act, then show" instead of judging every step by
  rules. Plan: `docs/plans/desktop-one-road-t2740.md`.

## What it is

An open copy of the idea of OpenAI's Skydive, in Rust: looks at the screen, moves mouse and keyboard, for any model, also as an MCP server
for coding agents. MIT or Apache 2.0. Created 15 December 2026, about 7,500 stars, 48 open issues. Linux, Windows and Mac; the Mac programs
are not signed by a known developer, so macOS warns at the first start. Version 0.6.0-rc1 is a rewrite: about 208,000 lines became about 26,000
in one commit.

Good in it: one program for three systems; any model; one connection stays open instead of a command per step; a kept-open
picture stream makes repeated looks cheap; its own Stop on the owner's hand (5.6 to 10.6 ms by its own test).

## Side by side

| | DeskDive | Ours | Source for DeskDive |
|---|---|---|---|
| Size of the program that holds the mouse | 15.5 MB (0.5.2), 12.3 MB (0.6.0-rc1) | 3.4 MB | measured |
| Memory at rest | 13 MB (rc1, before its first look) | 27 to 29 MB | measured |
| Memory at work | about 213 MB (0.5.x, M4, 20 starts and stops) | 29 to 36 MB in ten minutes without a break | its docs/macos.md |
| Ready for the first order | 15 to 47 ms (rc1, server started and answering, no look yet) | 0.3 to 0.5 s for a look; **2.5 to 4.3 s for the first one with a browser** after more than two minutes of rest | measured |
| One picture on a Mac | 115 ms; 25 ms with the stream kept open (1280 x 800, M-series laptop) | 165 ms for a look with picture and every control by name | its PR 297 and 313 |
| One picture on Linux | 5.7 ms | does not run there | its docs/benchmarks.md |
| Small targets hit | no figure | 100 of 100, 8 to 40 points | – |
| A form of nine parts | no figure | 1.4 to 2.3 s, 0 wrong | – |
| Everyday tasks | 3 of 9 on Windows, by a rival | 23 of 23 that can be tried | SkyDesk post |
| Steps in one go | 12, by position | 50, by name | its tool description |

Our figures: docs/plans/desktop-engine-t2140.md, desktop-fast-t2140.md and desktop-everyday-tasks-t2081.md, same Mac. The two columns never
did the same task on the same Mac, so no row is a race; where a cell has no figure, none exists.

## How it works inside

Read in the code of 0.6.0-rc1:

- Four parts: a core with one owner of the session (`owner.rs`), the three systems (the Mac part has about 1,500 lines), adapters (MCP, a live voice and
  picture connection, normal model turns) and the program around them.
- Six tools. An act is one action, a block or a workflow of at most 12 steps, and brings a fresh picture back by itself (`post_action: automatic`).
- No step is proved by rules. Version 0.5.2 did that and said "confirmed" while Calculator stayed at 0 (issue 442); the rewrite removed it. A step is "applied",
  and the model looks at the picture.
- No question before something risky; the person lists limits himself.

The maker of our model describes the same loop for computer use ("Batch actions"): run the steps of an answer in order, stop at the first that fails, attach one
picture to the last result, and let the model judge.

## What is wrong with ours

Measured on this Mac on 1 January, from the sessions and the log of the app itself.

| | |
|---|---|
| Median time of one `desktop do` in real use | 3.73 s, and 3.65 s for the model turn before it |
| Share of our own commands in real use | about 73% |
| Lists since 29 December (485, tests included) | 59% done, 33% stopped midway, 8% sent without proof |
| Most frequent stops | a name that is not in the window (about 25), "The screen changed" (about 20), a question to the owner (about 20), another window over it (about 11) |
| A picture opened with an extra turn right after a look | 84 times |
| Changes to this part since 28 December | 86 repairs, 77 additions |
| Repairs by kind | proof of a step about 35, when to ask about 25, tidying our own windows about 10 |

Two causes:

1. **The road.** Every look and every list is a command of its own, with a model turn of the whole agent in between. Only spoken orders have an open session.
2. **The judge.** About 1,250 lines decide by rules whether a step worked; every program that behaves differently needed another exception.

Trials, same Mac, same model, same three jobs (a sum, the scientific view of Calculator, a letter in TextEdit):

| | Time |
|---|---|
| An agent through the shell, as today | 57.8 s (model 30.1 s, commands 22.3 s, 12 calls) |
| One open session that answers with steps | 32.8, 27.2, 24.8 s; all sums right |
| Six clicks with the proof of each step, and without | 1.9 to 3.0 s, and 1.4 to 2.1 s |

So the road is worth about half of the time and the judge about a quarter of what the hands need. I had expected more from the judge; what it costs most is code,
stops and repairs.

## Accuracy on the Mac

Open today in its own list, all for 0.5.2 (442, a false "confirmed", and 445, clicks refused in After Effects, were closed by the rewrite):

- 440: typed text is lost in Calculator; `12*34=` left 0.
- 441: `*`, `+`, `?` cannot be pressed as keys.
- 346, 431: clicks are refused with Gemini Live and after a system window.
- 420: the question to the person cannot be reached, so Return stays refused.

In 0.6.0-rc1, **read in the code, not run**:

- `macos/capture.rs` takes the picture at twice the points of the screen and hands on its width in pixels; `macos/input.rs` multiplies the
  place by that width and gives it to macOS, which counts in points. The factor of 2 is known (`scale_factor`) and not used there. So
  on a Retina screen every click lands at double the distance from the corner; the middle becomes the far corner.
- The Mac part takes only positions. A target by name or number is passed on and then refused.
- A step is reported as applied without looking whether anything changed.
- A drag jumps in one move.
- Nothing in the Mac part looks for password fields. Its new settings dropped the automatic lock for password managers; the person lists the
  programs himself (`[boundaries].private_apps`). Ours paints such fields black and never touches those programs.

## What others measured

- A rival's author (SkyDesk, 28 December, Windows 11, DeskDive 0.5.2): picture 248 ms, 16 MB at rest, 124 MB at the peak, 3 of 9 tasks
  with 35 errors, against 7 of 9 for his own and for Windows-MCP. He has an interest, but also names where DeskDive wins: start (40 ms) and
  memory at rest. <https://dev.to/apartman36/skydesk-v500-benchmarking-an-open-source-1125-kb-windows-alternative-to-openai-skydive-against-16ci>
- A hands-on on Linux (25 December, 0.4.2) calls it smaller and says it asks less often; no speed or accuracy figures. Read by a helper, not by me.
  <https://www.rakibulinux.com/blogs/openai-skydive-linux-alternatives-tested>
- Nobody compared it with ours. Articles that say "under 6 ms on all systems" repeat the maker's Linux figure.

## Our slow spot

The first look after more than two minutes of rest, when a browser is involved (three looks in a row, the same Mac, 1 January):

| Look | First after the rest | Right after |
|---|---|---|
| The whole screen | 3.1 to 4.3 s (five times) | 0.4 s |
| A browser window, from behind | 2.7 s | 0.3 s |
| The window in front | 2.5 s | 0.3 to 0.5 s |
| The Dock | 0.4 s | 0.3 s |
| The menu bar | 0.7 s | 0.4 to 0.5 s |

Cause: Chrome itself. It tells what can be pressed on a page, and which fields hold a password, only after it is asked for the whole page, and then waits two
seconds on purpose before it starts (`kTwoSecondDelay` in its `chrome_browser_application_mac.mm`, read today). From outside that cannot be made shorter. We take
the request back after two minutes of rest, because it makes the browser slower, so the next first look waits again. DeskDive does not have
this wait because it knows nothing of a page: it has only the picture.

What follows from it:

- For a spoken order the wait is already hidden: the look begins when the owner begins to speak (`src/server/quick.ahead.ts`).
- For an order in writing it stays: about two seconds, once at the start of the work, nothing afterwards. Asking earlier would mean slowing the browser down at
  every message, also those that need no mouse. Not worth it.
- For a picture of the whole screen it stays too: it keeps passwords out of the picture.
- `see --screen --no-image` waited as well, and took pictures that it then threw away. That was our own waste, and is repaired: it answers in 0.3 to 0.4 s now (2.6 s before).

## Not checked

- DeskDive was never run with a screen, mouse or keyboard here. The fault with the Retina screen is read in the code.
- The memory of 0.5.2 at rest and of 0.6.0-rc1 while it looks: the closed box has no screen, and without one 0.5.2 stops.
- No task was done by both on the same Mac. That would take the owner's yes, since it is other people's code with hands on his mouse. Worth it only
  once a stable 0.6 is out and the fault above is gone.
