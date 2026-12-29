# Our browser, measured (T-2252, 29 December 2026)

iMac with M1 and 8 GB, macOS 15.6.1, Google Chrome 159, agent-browser 0.45.1. The Mac was in use (load 4 to 7), so the
memory figures are reliable and the times are rough. "Memory" is the real footprint of all processes of one browser (`footprint`), not
the resident size, which counts shared pages several times.

## Today's commands (example.com)

| Step | Time |
|---|---|
| `open`, new profile | 2,728 ms |
| `open`, known profile | 1,305 ms |
| `snapshot` | 179 to 236 ms |
| `get title` | 180 to 185 ms |
| `scroll` | 251 ms |
| `shot` | 355 ms |
| `list` (touches no browser) | 155 ms |
| `close` | 304 ms |

`list` shows that about 150 ms of every command is our own program starting. A check that needs 20 commands pays 3 s for that alone, and
the agent's own turn between two commands (seconds each) costs far more. Fewer, larger commands save more than a faster browser.

How long a step takes an agent in practice, from one browser command to its next (53 helpers of one chat, 1,057 steps, pauses over a
minute left out): the command itself 2.1 s, with the agent's own turn 6.8 s (median; a quarter under 3.7 s, a quarter over 13.7 s). A
round of 24 commands was therefore about 2.7 minutes. This is reckoned from the median, not timed as one round.

## Chrome's settings (Wikipedia "Bali", own Chrome with an empty profile, three rounds each, medians)

"After UI checks" = three sizes in light and dark: a text check and a picture each.

| Settings | One page | Processes | A second page | After UI checks | Idle processor |
|---|---|---|---|---|---|
| today | 344 to 352 MB | 11 | +179 to 184 MB (own context), +124 MB (same context) | 534 to 544 MB | 3.2 to 5.3 % |
| without built-in extensions | 292 MB | 8 | | | |
| **lean**: that, and no spare renderer | 276 to 282 MB (-20 %) | 7 | +166 to 176 MB | 445 to 457 MB (-16 %) | 1.5 to 2 % |
| lean + `--renderer-process-limit=1` | 264 MB | 6 | +165 MB | 428 MB | |
| lean + `--in-process-gpu` | 272 MB | 6 | +160 MB | 423 MB | 7 % (worse) |
| lean + `--enable-low-end-device-mode` | 280 MB | 7 | +169 MB | 416 MB | |
| lean + `--js-flags=--max-old-space-size=256` | 279 MB | 7 | +165 MB | 449 MB | |
| lean + `--js-flags=--optimize-for-size` | 280 MB | 7 | +163 MB | 388 MB | |
| lean + the size, low-end and one-renderer settings | 267 MB (-24 %) | 6 | +161 MB | 365 MB (-33 %) | 2 % |

- Ready after 404 to 600 ms in every row: none of them makes starting slower.
- lean = `--disable-extensions --disable-component-extensions-with-background-pages
  --disable-features=Translate,SpareRendererForSitePerProcess`. Chrome obeys only the **last** `--disable-features`; agent-browser sends
  `Translate` in its own, so ours repeats it.
- A second page in a running browser costs about half of a second browser (165 to 180 MB against 280 to 350 MB).

## A round of UI checks

Six pictures (three sizes, light and dark), each with a text check, over one connection: **2.3 to 2.8 s**. The same round by today's
separate commands is about 24 commands (size, theme, check, picture for each), so 24 starts of our program and up to 24 turns of the
agent.

## Do pages look and behave the same?

Six pages (a made one with gradients, shadow, blur, canvas and WebGL; a PDF; Wikipedia; MDN; Tailwind; Commons photos), light and dark,
each set of settings against today's. A page's own noise is what two runs of today's settings differ by.

| Settings | Pictures | A page is told | Script data a page may hold | The same script work | 60 big lists held |
|---|---|---|---|---|---|
| today | | 8 GB, 8 cores | 4,192 MB | 108 to 126 ms | yes |
| **lean** | the same | the same | 4,192 MB | 98 to 108 ms | yes |
| lean + `--optimize-for-size` | the same | the same | 4,099 MB | 126 to 146 ms | yes, 477 MB instead of 394 |
| lean + low-end mode | one brightness level inside gradients (up to 1.3 % of the pixels) | **2 GB** | **259 MB** | 126 to 144 ms | **the page crashed** |

- MDN differs from itself by 1.3 to 4.6 % between two runs (changing content), so it says nothing about settings.
- The PDF opens in Chrome's own viewer with extensions off, and WebGL works, in every row.

## Not measured

- What happens to the other pages when one renderer hangs under `--renderer-process-limit=1`.
- The live view's cost, several browsers at once, and `chrome-headless-shell` (a separate 106 MB download, see
  [browser-light-t2252.md](browser-light-t2252.md)).
