# Mouse & keyboard: which engine (T-2140)

28 Dec 2026. Status: **decided at 21:06 after measuring both on this Mac: our own engine, with public macOS calls only.** cua-driver is not
shipped and its trial files are taken out. **Decided at 22:50: web pages belong to the agents' own browser** (last section but one). The first part of this note is kept as it was written before the trial. Everything about permission, questions, Stop and takeover in
`desktop-build-t2081.md` stays.

## Why this note

The owner said we only patch. He is right. Ten fixes on 28 Dec treated symptoms of one decision in our own engine: a step is
refused when *anything* around the target changed between the dashboard's look and the press. A clock, a loading bar or a suggestion
list was enough. Known example: address, then Enter in Safari stopped 5 of 6 times without a pause. Since the same evening the target
alone is compared, and a changed one is judged again (`desktop-build-t2081.md`, section 14).

The first research already recommended cua-driver. We rejected it because it "opens a second road that skips our rules". That was
true of its command and its server. It is not true of its library, which we did not look at then.

## What was compared (source code read, nothing run)

| | Background work without taking the mouse | Drawing along a path | Check before a press | Can sit inside our helper | Verdict |
|---|---|---|---|---|---|
| **cua-driver** (MIT, 0.87.0 of 27 Dec, macOS 13+) | yes, most apps (not Tk, GTK3, partly LibreOffice, Chromium) | yes, held button over many points; exactness not tested in its repo | aims again at the target only, reads text back | **yes: C library, in our process, no socket** | **candidate** |
| agent-desktop (Apache-2.0) | yes | no, two points only | strictest | yes | no drawing, no stop during a drag |
| Peekaboo (MIT) | yes, for one exact window | no, two points only | reads text back | yes (Swift) | no drawing, no mark on its events |
| Freefall, DeskDive, openSkydive | Freefall only | Freefall by single moves | target only | no, whole programs | take their techniques |
| Claude Code computer use | – | – | – | not in SDK or `-p` sessions (issue 106877, open) | not usable by our agents |
| Claude API computer toolset | – | – | – | needs an API key billed per use, and still a driver | no |
| Skydive | yes | shown in videos only | closed | needs macOS 26, no API; this Mac has 15.6 | no |
| Our own | no | yes, our strongest part | whole surroundings, too strict | it is ours | fallback |

No independent speed test between these exists. So speed is **unproven until we measure it here**.

## Options

**A. cua-driver as the engine, inside our own helper (recommended).** The helper loads a pinned version of its library
(`cua_driver_create_v1`, `_invoke_v1`, `_operation_cancel_v1`). Agents still have only `claude-manager desktop`: our rules, question
card, Stop, brake and log sit in front of every call. macOS sees one program with the permissions it already has. We drop our own
find, press, type and check code step by step.

- Gain: about 88,000 lines of Mac work with fixes every day, against our 2,700; agents can work in the background while the owner
  keeps his mouse.
- Cost: 18.6 MB more to ship; it uses private macOS calls, so a macOS update can break it; near-daily releases, so we pin and test
  each upgrade; no cursor picture of its own in this form (ours stays).

**B. Our own engine, designed again.** Check only the target itself (program, role, name, place), wait and look again when it moved,
use the program's own press action before the mouse. Sound, but we would rebuild for months what A already has, and background work
would still be missing.

## After a closer look: two jobs, not one

The design review narrowed option A. Both parts below are true at the same time:

1. **The stopping is ours.** The refusal comes from our own check, which stays in front of any engine. So it is designed again first:
   compare only the target itself; on a change look and judge again, instead of giving up. An owner's yes still counts for exactly
   what he saw.
2. **cua-driver replaces little, but adds what we lack.** It takes single steps (press, right click, fill, type, key, scroll) and can
   send them to a window that is not in front, without the owner's mouse. Finding, seeing, waiting, dragging and drawing stay ours: its
   drag in the background cannot be stopped half way and holds 400 points at most (ours: 20,000).

How it is built in: linked statically from the pinned source (0.87.0, commit `58fd2cf7`) into the helper, so there is no second file and
macOS's library check stays as strict as today. Six fixed tools; no tool name ever comes from outside. If a stop is not quiet within
100 ms, the helper ends itself. In the trial a list of steps chooses the engine; the rules in front are the same.

## The trial decides

Same tasks, same Mac, each number read from the page or the picture and not from the engine. Measured on 28 Dec, 20:10 to 21:06, macOS 15.6.1,
M1. "Behind" means: Safari lies behind TextEdit, and TextEdit stays the program in front.

| Test | Pass | Ours | cua-driver |
|---|---|---|---|
| Nine-step form, in front | at most 3 s | 2.1 to 2.3 s, 0 wrong, 3 of 3 (in the morning 17.1 s) | not its job |
| Nine-step form, behind | done, his pointer does not move | **1.4, 1.5, 1.4 s**, 0 wrong; whole call 2.2 s | 1.7 s, 0 wrong; whole call 2.4 to 2.9 s |
| 100 targets of 8 to 40 points, in front | 100 hit, 0 missed | 100, 0; about 0.2 s each | not its job |
| 100 targets, behind | same | **100, 0; 16.4 s** | 100, 0; 22.9 s |
| Address, then Enter in Safari, no pause | 6 of 6 | 6 of 6 (at first 1 of 6) | not its job |
| Boat drawing (30 lines) on a page in Safari | all lines, 99 % within 1 px, none over 2 px | 30 of 30 in 21.3 s, middle 0.32 px, 99 % within 1.08 px | not its job |
| Stop in the middle of a long text, in front | nothing sent after it | 6 of 6 nothing | not its job |
| Stop in the middle of a long text, behind | nothing sent after it | nothing, 3 of 3; two of the texts were already complete, 1,900 letters go too fast to be cut | nothing, 3 of 3, ended after about 750 letters |
| **Bring Safari to the front right after a step behind** | comes at once | **3 of 3** | **0 of 3: it does not come within 5 s** |
| Memory of the helper after the runs | at most 150 MB | 36 MB | 55 MB, growing |
| Network, other processes, files in his home folder | none | none | none |

The row in bold decides. cua-driver tells a program that it is active while it is not, with private macOS calls. macOS then does not bring that
program forward when it is asked to. That would hit the owner himself, in the middle of his own work, long after the agent's step.

The boat misses 99 % within 1 px by the page, not by the hand: Safari hands a page whole pixels only, so a perfect hand scores 96.3 to 100 %
there, and with that half pixel taken out ours scores 99.6 %.

A passes → build it, ours stays as fallback for one release. A fails on Stop, takeover or network → B, at once. A fails on one app
kind only → A, with that kind through ours.

## What the library really does (its pinned source read, 28 Dec evening)

An independent review of our wiring found these, and I confirmed each in the source we build. They count when the trial is decided.

| What | Consequence | What we do in the trial |
|---|---|---|
| Its cancel ends only the answer. The part that types goes on, up to 500 ms for each character | its own Stop is not a Stop | a cancelled or unanswered step ends the whole helper within 50 ms; macOS starts it again in about a second |
| "Set the value" presses Tab, Return or Confirm by itself in an ordinary program's field, and renames a Finder file through a script. In every window with a document address (a web page in Safari may count too) it adds a space and a backspace | more happens than the owner said yes to | its "set the value" is not used at all: `fill` writes the value with our own code, on web pages only, and presses nothing |
| Typing looks at the focus once, at the start, when a program does not take the text in one go | a long text could end in another field | text goes out in pieces of 50 characters, our own check before each |
| After typing in a document window (TextEdit) it adds a space and takes it away, so that the document counts as changed; where macOS already allows it, it may ask the program by script | a cancel in between can leave one space | accepted for the trial, written down here |
| Between our last look and its key it checks the window's focus itself | a gap of some milliseconds that we do not control | accepted for the trial |

Good news from the same reading: its own cursor picture is off in the form we use; its usage reporting lives in a separate program that we
do not build in; the only network code left talks to a browser on this Mac, and none of our six steps uses it.

**If A wins**, the library goes into its own small process that our helper starts and kills. Then a Stop is the kill, and the helper keeps
its memory of the owner's hand, its open question and its brake. Ending the helper itself is good enough to measure, not to ship. What is
lost today when the helper ends itself:

| Lost | When | Accepted for the trial because |
|---|---|---|
| An Esc | only when the dashboard hangs in that moment and is then started again: the new helper says "not stopped" | the step itself has ended, and in the trial only the manager sends steps |
| Which window of a program had its keyboard | a Stop in the middle of a scroll, in a program with two windows | only test pages are used |
| The helper's pause after the owner's hand | always | the dashboard keeps its own |
| An open question card | always | it is drawn again when the helper is back |

A held mouse button is let go before the helper ends.

**If B wins**, the background work is not lost. For four of the six steps the library first uses the public accessibility calls of macOS
(press, show the menu, write a value, insert text at the cursor), which our helper already has the permission for. Scrolling does so where
a scroll bar has buttons, and else sends a wheel event to the program. Keys to a window behind may need a private macOS call.

## The second contender: our own engine for windows behind

Added in the evening of 28 Dec, after two reviews of the wiring. Each review found one more thing the library does beyond its step. To
patch those one by one is what the owner told us to stop. So the trial compares two whole answers instead of one answer with patches:

- It takes the same six steps through the same door (`Background`), behind the same judgement, questions and Stop.
- Public macOS calls only: the program's own press and menu actions, writing a field's value, inserting text at the cursor, and key and
  wheel events sent to that one program.
- Nothing works on by itself: after a Stop not one more key goes out, and the helper need not end.
- What we do not know before the real screen: whether Safari, Chrome and Electron programs take keys and scrolling while they are not in
  front. If they do not, that single part needs what cua-driver does, not all of it.

| Behind other windows | cua-driver | Our own |
|---|---|---|
| Press a button, open a menu | yes | yes |
| Fill a field on a web page | our own code in both | yes, with é and emoji |
| Type in a document (TextEdit), Enter, arrows, Cmd+A | yes | yes |
| Buttons of a program (Calculator) | yes | yes |
| Type or press keys in a web page | refused by our own rule: the window has no keyboard | same |
| Scroll, Safari and Finder | yes | **no: it said done and nothing moved** → goes through the scroll bar instead |
| Time from call to effect | 420 to 660 ms | about 400 to 420 ms |
| Owner's pointer and front program untouched | yes, always | yes, always |

What the library's own source says about windows behind (read on 28 Dec, nothing run). It tells beforehand where plain events fail:

| Step | What it found | What ours does about it |
|---|---|---|
| Cmd+S and other menu keys, native program | Keys sent to a program that is not in front never reach its menus; it presses the menu item instead | The same, with public calls. The item is found once, while the step is judged: what the owner's rules saw by name is the very item that gets pressed. Switched off, or a command of macOS itself → refused, nothing sent |
| Any key with Command | Some programs (Catalyst) keep the key held when the key-up carries Command | The key-up goes out without it |
| Text in Chrome | Drops several letters in one event, takes them one by one | One letter per event on every web page |
| Scroll | Needs the window's number in the event and a move of the pointer before it, sent to that program only | The same, through public event fields |
| Scroll and most keys in Chrome and Electron | "Often dropped", without any sign; the library refuses to scroll there | Will probably fail in both. For web pages agents have their own browser |
| Keys to a window that is not the program's own key window | Makes it the key window with private macOS calls | We refuse: nothing in this window has the keyboard. Private calls only if the measurement shows that this row matters |

**Decision.** Ours. The one row where it fails gets built with a public call: macOS lets a program's scroll bar be set to a place, which can also
be read back, so a scroll that did not happen can no longer be reported as done. The same goes for fields in ordinary programs. What stays out:
typing letter by letter into a web page behind other windows. `fill` covers it, and for web work agents have their own browser.

## Web pages: the agents' own browser (decided 28 Dec, 22:50)

The owner stopped us a second time: we were patching again, now one browser after the other. He was right. This note already said that
agents have their own browser for web pages, and I still had Safari and Chrome behind his windows built and repaired several times. Three
searches on the state of December 2026: `docs/research/browser-behind-official-t2140.md`, `products-web-pages-behind-t2140.md` and
`claude-in-chrome-sdk-t2140.md`.

- At least six products split the work: programs through macOS, the inside of a web page through the browser's own channel (Claude, Codex
  and UCU with an extension; cua-driver, Peekaboo and agent-desktop with the DevTools protocol). Claude's computer use only looks at browsers.
- Nobody was found who makes Safari behind other windows work well. Codex and cua-driver have open bugs there.
- No new macOS call was found for acting in another program's window that is not in front.

Our agents already have that channel: `claude-manager browser`, a real Chrome of their own without a window. Same test pages, same Mac:

| Test | Agents' own browser | Our engine, Safari behind | Our engine, in front |
|---|---|---|---|
| Form: five texts, three choices, one button | **0.9 to 1.2 s, 10 of 10 without a mistake** | 1.4 to 1.5 s | 2.1 to 2.3 s |
| 100 targets of 8 to 40 points | **100 hit, 0 missed; 10.2 s** | 100, 0; 16.4 s | 100, 0; about 20 s |
| Scroll the page, and the list inside it | **both, exactly as asked** (one run) | not dependable | works |
| His screen, pointer and keyboard | not used | pointer and front window stay | used |

**So:**

1. A web page → the agents' own browser. The guide, the help and every refusal on a page say so, with the command.
2. A program of the Mac, a drawing, or something that only his own browser has → our engine; in a browser window it works in front.
3. Behind his windows a web page can still be pressed, and it gets text and keys when the program itself says that they go to that very field.
   Typing letter by letter was to go out too; it stays, because it was right in every run that evening, also when the address bar had the
   keyboard last. Anything else on a page is refused with the way that works. No more code for one single browser.
4. The part that scrolls web pages by showing hidden elements went out again. It passed its own tests and failed on the real Chrome.

**Measured with that version** (28 Dec, 23:15, Safari behind TextEdit): form 1.8 to 2.5 s, 7 runs, 0 wrong; 100 targets 100 hit, 19.9 s;
press, fill, type, keys and the context menu right in both rounds. The form was slower than in the afternoon, and so was the older version
52c654e33f07 when it was put back for a moment (in front 2.6 to 2.9 s, before 2.1 to 2.3 s): the Mac, not the engine.

**Chrome behind** (23:50, an own Chrome with an empty profile, 2 rounds): press, the context menu and typing after a click right in both;
filling a field was refused in most tries ("This field cannot be used from behind"), and nothing ever landed in another place. That stays:
the refusal names the way that works, and a page belongs in the agents' own browser anyway.

**Stopped half way, behind** (23:58, 25 numbered lines into TextEdit): ended on line 3 in both rounds, nothing added in the 4 s after it.

**Ten minutes without a break** (29 Dec, 00:15, Safari behind, 337 rounds): the helper stayed between 29 and 35 MB. One round ended by itself
("The screen changed") and typed nothing in a wrong place.

**From the order to done, thinking included** (29 Dec, 01:00 to 01:21, a fresh Sonnet agent for every run, which first reads the guide):

| Order | Done after the order | Of which the hands | Last word of the agent |
|---|---|---|---|
| Form with nine parts, Safari behind (3 runs) | 8.4 to 9.2 s | 2.7 to 3.3 s | 13 to 19 s |
| A sum with 13 or 14 presses, Calculator behind (3 runs) | 11.6 to 13.5 s | 5 to 6 s | 15 to 17 s |
| The same form in the agents' own browser (1 run) | 27.8 s, of which 17.4 s the wait for the model's first word | page's own time 1.6 s | 35 s |

All right answers, read back from the window. Before that, the first Calculator run stood still for four minutes: its button "Delete" asked
the owner. That question is gone for Calculator's own clearing buttons, and stays for an entry of its history.

Accepted: when the helper itself crashes while a Chrome-like program was asked for its whole page, that program stays asked until it is
started anew, which makes it a little slower.

**His own Chrome, with his logins, while he uses it** is a step of its own, not a repair of this one:

| Way | Verdict |
|---|---|
| Claude in Chrome (Anthropic's extension) | No. By its documentation it does not take a long-lived token, which our connection list holds; users report that a resumed chat loses the browser (issue 116657) and that Chrome takes the focus |
| Chrome's own "allow remote debugging" | Possible, but Chrome asks him on every new connection |
| A small extension of our own | The clean one: one install, and Chrome shows a bar while it is in use. Needs the owner's yes, and first a test on a covered window |
| Until then | He signs in once in the agents' browser (`claude-manager browser login <profile>`), or the agent works in his window in front |

**Ahead:** macOS 27.3 puts control of other programs under a new permission with a live sign, which can be limited to chosen programs.
Permissions given before stay. This Mac has 15.6. To be tested before a Mac of his gets that version.

## Trial rules

- Only after the owner's yes: it is other people's code with hands on his mouse and eyes on his screen.
- Pinned version, checksum written down, usage reporting off, no start at login, on this Mac only, not in a release.
- Runs only inside our helper and only behind the same questions and Stop.
- Remove = put back the current helper; no macOS permission changes.
