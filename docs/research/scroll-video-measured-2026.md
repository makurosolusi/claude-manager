# Short videos in claude-manager's own browser (T-1101)

2026-12-23, base db3cc996, Apple M1 with 8 GB, Chrome 159, agent-browser 0.45.1. Dashboard copy on port 5931 with a temporary home, browser without a window, no login. All site videos were muted by a script in the page. About 10 videos opened.

## 1. Sites

| Site | Plays without login | ArrowDown / ArrowUp | Key to "playing" event (3 presses) | End of video seen from the page | Pause / resume by script |
|---|---|---|---|---|---|
| youtube.com/shorts | Yes. At 1440 wide it started by itself; at 420x750 it stayed on the play icon until the first ArrowDown (1 of 1) | Yes / yes | 169, 134, 771 ms | No `ended` (`loop` is true). `timeupdate` jumping back to 0 shows it | Yes / yes |
| tiktok.com/foryou | Yes | Yes / yes | 1645, 152, 154 ms | Yes, `ended` fires; the same video then starts again | Yes / yes |
| instagram.com/reels | No: sent to /accounts/login/ | not testable | - | not testable | not testable |
| facebook.com/reel | No: sent to /login.php | not testable | - | not testable | not testable |

- Codec: H.264 and HEVC both answer "probably"; YouTube and TikTok videos decoded with no error.
- No CAPTCHA or robot check was met.
- At 420x750 YouTube fits. TikTok does not: the video box is 404 px wide starting at x=80, so the right edge is cut off.

## 2. Live picture

Median of 3 runs of 12 s. CPU is % of one core. "Viewer" is a second windowless Chrome showing the dashboard. KB/s is the size of the messages (base64).

| Page | Size | Frames/s arriving | KB/s | Chrome CPU | Dashboard CPU | Viewer CPU |
|---|---|---|---|---|---|---|
| YouTube Short | 420x750 | 10.5 (10.3-11.3) | 514 | 11 | 1 | 8 |
| YouTube Short | 1440x813 | 10.1 (9.5-10.8) | 756 | 13 | 1 | 9 |
| TikTok | 420x750 | 15.4 (15.1-15.6) | 1171 | 27 | 1 | 16 |
| TikTok | 1440x813 | not measured | | | | |
| Clip without audio track | 420x750 | 11.6 (11.0-12.6) | 507 | 18 | 1 | 14 |
| Clip without audio track | 1440x813 | 8.0 (7.7-8.8) | 499 | 21 | 1 | 14 |
| Moving test page | 420x750 | 15.5 (15.2-15.7) | 663 | 11 | 1 | 12 |
| Moving test page | 1440x813 | 15.3 (13.4-15.4) | 3007 | 24 | 2 | 20 |

Delay, page to drawn picture, measured on the moving test page only: median 110 ms at 420x750 (highest 252), 93 ms at 1440x813 (highest 189).

The raw `drawnFps` is twice `inFps` because the tile and the big view both draw each frame. `inFps` is the real rate.

### What caps the rate
- Our own code allows 30: `src/server/browser.pacing.ts:12`, and 15 for a paired device or tunnel (`:14`, used at `:56`). At most 2 unacknowledged frames per viewer (`:8`). None of the runs reached 30.
- Chrome itself repainted only 10.7-28 times a second, also on an empty page and with nobody watching. Of the silent clip, 30 frames/s were decoded but only 7-10 shown.
- WHY Chrome repaints so slowly is NOT proven. Starting it under other macOS process policies gave 13.9 and 10.9; the unchanged start gave 10.7 and 25.2, so that test says nothing.
- 24-30 was never reached; best run 15.7. The viewer was also a slow windowless Chrome (21 repaints/s), and late acknowledgements may lower the rate. The owner's normal Chrome may receive more. Not tested.

### Muted videos run in slow motion
| Case | Speed (1 = normal) |
|---|---|
| YouTube Short, muted | 0.43-0.51 (5 readings) |
| TikTok, muted | 0.73 (1 reading) |
| Local sound file, muted, speaker closed | about 0.25 |
| Same file, not muted (inaudible level) | 1.0 |
| Clip without audio track | 1.0 |

So the slowness goes with a muted audio track. Whether the sites run at normal speed with sound on was not tested, because of the no-sound rule. The clip without audio track ran at normal speed and still gave only 8-12 frames/s.

## 3. Sound

- No mute flag: `src/browser/browser.launch.ts:85-93`, and none on the running Chrome's command line.
- This browser DOES play through the speakers of the computer it runs on. A near-silent test tone opened "BuiltInSpeakerDevice" in macOS; it was released when the browser closed.
- Without a key or click, a page may not start sound (local file stayed paused; an empty audio context on youtube.com and tiktok.com was suspended). After one key press it may.
- The stream to the page has pictures only: `src/server/browser.frames.ts:45-50`. Sound to another computer would have to be built.

### Was any sound played on the owner's computer?
- Two deliberate test signals of mine did go to the speaker: a tone at gain 0.00001 (about -100 dB) for about 17 s or more, and a sound file one step above silence (about -90 dB) for roughly 10-15 s. Far too quiet to hear, but not nothing.
- First YouTube open (17:26-17:27): macOS showed the speaker in use, and the script closed the browser at once. A muted video opens the speaker for a moment too (shown with the local file), so I then replaced that stop rule with a check that every playing element is muted at volume 0. That is a weaker rule and was my own decision.
- Every later check read 0 unmuted playing elements. Not covered: the seconds between opening a page and the mute script, and the YouTube page left open 17:35-17:42 during the outage (its output was lost). No key had been pressed in that browser, and the speaker was unused at 17:42.
- `loud.txt` is not a sound. It is the text result of that mute check at 17:29:15: `loud=0 lock=true` = no unmuted element playing, mute script on.

## 4. Own window steered by the widget (from code only, nothing run)

| Question | Answer |
|---|---|
| Exists | `browser open --headed` (`src/commands/browser.command.ts:73-76`) and `browser login` (`src/commands/browser.command.login.ts:46`). Same session ids; no check in `src/browser/browser.exec.ts` was seen that treats a visible window differently |
| Keeps the login | Yes when the profile is free. If it is in use the window gets a copy (`src/browser/browser.profiles.ts:141-152`), deleted on close |
| Missing: open from the dashboard | `src/server/browser.open.api.ts:8,19` opens windowless only |
| Missing: size and place | Window size is set only when windowless (`src/browser/browser.launch.ts:87`) |
| Missing: widget controls | Next, previous, pause and auto-next buttons; pause when a manager needs the owner |
| Must change: idle close | A session not held by the owner closes after 15 idle minutes (`src/browser/browser.reap.ts:12,32`) |
| Must change: labels | A visible window is called "Login window" and never shows "needs you" (`src/web/lib/browser.view.ts:99,30`) |
| Dashboard open on another computer | No. Window and sound stay on the computer that runs claude-manager |

For the live picture in a phone shape: the view's own resize stops at 500 px wide (`src/server/browser.ops.ts:20`); 420 worked only through `browser set viewport`.

## 5. Recommendation

Own window, steered by the widget. The live picture gave 8-15 frames/s with no sound, and muted videos ran slow. Before building, one 5-minute trial with the owner's yes: a visible window on a test profile, his own login, sound on. Keep the live picture only as a silent preview, also for another computer.

## 6. Not proven

- Anything about a visible window: smoothness, sound, placement, CPU.
- Instagram and Facebook: playback, keys and end of video after login, and whether they accept a login in this browser.
- Why Chrome repaints slowly, and the frame rate in the owner's normal Chrome.
- Site speed with sound on. Delay with a real video. TikTok at 1440x813.
- Each site was tried in one or two sessions, on one computer that was also doing other work (load 2.4-6.2).

## 7. State left behind

Both browsers closed by exact id, both servers stopped by pid, temporary homes and screenshots deleted. The scripts stay in /tmp/claude/scroll. No product code changed. The copy's Browser page also listed up to 4 browsers from outside it and tried to show them; no picture of them was seen.
