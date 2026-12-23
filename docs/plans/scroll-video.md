# Short videos while the team works (T-1101): proposal

**Withdrawn, 2026-12-23: the Chrome extension.** The button described in `docs/plans/scroll-video-window.md` replaced it and is built ([docs/break.md](../break.md)). The text below is history.

**Decided by the owner, 2026-12-23: a split screen beside the dashboard.** It can be hidden and resized, and a button turns it into a small window. The design for that is in `docs/plans/scroll-video-split.md`; it replaces the "small window" proposal below. It waits for his word on the one-time install of a small Chrome extension.

Status of the older proposal: nothing is built. Sources: `docs/research/scroll-video-2026.md` (how others do it), `docs/research/scroll-video-measured-2026.md` (our own browser, measured).

## What the owner asked for

Scroll TikTok, Instagram, Facebook and YouTube beside the chat while agents work, so he does not pick up his phone and miss his manager. All four, with his own login. Up and Down move between videos, and there is auto-scroll. Light and practical.

## What we know

| Fact | From |
|---|---|
| None of the four feeds can be framed inside our page | checked on 2026-12-23 |
| No light way was found to put all four personal feeds inside a widget; nearly every similar tool opens a real browser window | research |
| Our windowless browser sent to the page: 8-15 pictures a second, no sound, muted videos run slow | measured |
| YouTube and TikTok play without login; Up, Down, pause, resume and the end of a video all work by script | measured |
| Instagram and Facebook need a login first | measured |

Not known: anything about a visible window (smoothness, sound, placement), Instagram and Facebook after login, and whether any of the four refuses a login in a controlled browser.

## Proposal: a small window beside the app, steered by a widget

- Widget "Break", off by default, switched on in "Customize widgets".
- It opens one phone-shaped Chrome window with its own saved profile. He signs in once per site, by himself; claude-manager never sees or types a password.
- In the widget: the four sites, previous, next, pause, auto-scroll on/off. Up and Down work in the window itself, and in the widget while it has the focus, never in the message box.
- **The reason to have it here:** the video pauses by itself when a manager needs him or the work is done, with one line, "Your team is done. See the result?". After his answer it goes on where it was.
- The sound gets lower while a manager speaks.
- Auto-scroll moves on only at the end of a video, like a person would. No likes, follows, comments or reading of what he watches; nothing about it is stored or sent to a model.

## Limits to tell him

- It is a separate window, not a picture inside the page.
- It works on the computer that runs claude-manager, not when the dashboard is open on another one.
- The sites' terms forbid automated collection of data. We found no report of an account banned for auto-scroll, and no promise that it is safe. So auto-scroll is his choice, with that said once.

## Steps

1. **Trial, about 5 minutes, needs him:** open a visible window on a fresh profile; he signs in to the sites he wants; sound on; we look at smoothness, keys, pause and the end of a video. A site that refuses the login is said here, not after building.
2. If good: opening from the dashboard with size and place, no idle close while it is in use, its own label, the widget, pause on "Needs you", auto-scroll. Tests with made-up pages; no real site in tests.
3. Later, only if wanted: Chrome Split View through a small extension (lighter, his normal login, but not in the installed app window, as far as we know).

## Found on the way

Our windowless browser has no mute flag, so a page an agent opens may use the computer's speakers after a click. Agents' browsers should be muted by default; the owner's own not. Small, separate fix.
