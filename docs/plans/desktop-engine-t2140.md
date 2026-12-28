# Mouse & keyboard: which engine (T-2140)

28 Dec 2026. Status: **the owner said yes to the trial on this Mac (28 Dec, 17:34). Both engines are built; the comparison waits until
this Mac is unlocked.** Replaces the "Not cua-driver" decision in `desktop-control-t2037.md` if the trial passes. Everything about permission, questions, Stop and takeover in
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

Same tasks, same Mac, both engines, each number read from the page or the picture and not from the engine. "Ours" was measured on 28 Dec
with helper `8ea48bd35894`; the stricter check that came after it (`52c654e33f07`) is not measured on a real screen yet.

| Test | Pass | Ours | cua-driver |
|---|---|---|---|
| Nine-step form, clock on the page | at most 3 s | 2.2 to 2.6 s | – |
| 100 targets of 8 to 40 points | 100 hit, 0 missed | 100, 0 | – |
| Address, then Enter in Safari, no pause | 6 of 6 | 12 of 12 (before: 1 of 6) | – |
| Same form while the owner's program stays in front | done, his pointer does not move | cannot | – |
| Boat drawing (30 lines) on a page in Safari, three times | all lines, 99 % within 1 px, none over 2 px | 30 of 30, about 21 s, 98.0 % within 1 px, 99 % within 1.08, farthest 1.46 | not its job |
| Stop in the middle of a drag | nothing sent after 100 ms, button released | – | – |
| Owner moves the mouse or presses Esc | same | – | – |
| Risky step without a question | 0 | – | – |
| Memory of the helper, 10 minutes of work | at most 150 MB more, CPU back to 0 when idle | – | – |
| Network | nothing leaves this Mac | has no network code | – |

A dash is not measured yet. The boat misses 99 % by the page, not by the hand: Safari hands a page whole pixels only, so a perfect hand
scores 96.3 to 100 % there, and with that half pixel taken out ours scores 99.6 %.

A passes → build it, ours stays as fallback for one release. A fails on Stop, takeover or network → B, at once. A fails on one app
kind only → A, with that kind through ours.

## Trial rules

- Only after the owner's yes: it is other people's code with hands on his mouse and eyes on his screen.
- Pinned version, checksum written down, usage reporting off, no start at login, on this Mac only, not in a release.
- Runs only inside our helper and only behind the same questions and Stop.
- Remove = put back the current helper; no macOS permission changes.
