# Mouse & keyboard: why we keep patching, and the way out (T-2081)

29 Dec 2026. Status: **causes found, decision taken, the sweep is being built.** Nothing in the engine is changed until the sweep has run on it.

The owner, four times in two days: we patch symptom after symptom instead of looking for the root and for what others already solved. He is right.

## What our own history says

The 24 changes to the engine and its rules after the first working version, read one by one and grouped by what made them necessary:

| Group | Changes | Examples |
|---|---|---|
| **1. We believe an answer instead of looking at the result** | 5: e4beea80d 26363583c 180347d29 eee642794 b02048623 | "close tab" told as failed though the tab was closed; macOS named the wrong program in front; "Not done" after a press that may have happened; a window called silent while it shrank into the Dock; a wait that reported the opposite |
| **2. The thing aimed at moves or changes between look and press** | 5: c6d1a4e08 fc52e29eb f21e2baea 2641fcff7 f15251dcf | a page title or clock ended the step; an OK of another dialog; a control inside a field |
| **3. Which step asks the owner** | 5: 34de1f7cd 72b165dde d9e88f404 b6728d2a0 b70704090 | address bar, Calculator, held keys, scrolling near the word "send" |
| **4. Who is in charge: Stop, his hand, proof of our own helper** | 4: 75b8ce57e fe6c26213 533ce3748 2a50b719b | found by the two security reviews, planned work |
| **5. Pace, picture and words** | 5: b5e70a72e 9bd3c4dd8 d2be20ee8 888c54ccb 2b83c8f51 | a drawing that catches up; black over passwords |

Groups 3 and 4 are ours whatever engine runs below: no product knows this owner's rules. Group 2 was cured at the root on 28 Dec (one definition
of "still the same target", section 14 of the build plan) and has not come back since. **Group 1 was never cured as a group.** Each of its five
got its own exception.

## The root of group 1, in the code of today

"Done" means something else for every kind of step:

| Step | What "done" rests on today | Looks at the result? |
|---|---|---|
| fill | the field is read back | yes |
| scroll behind | the scroll bar's place, before and after | yes |
| wait | the text on the screen | yes |
| press behind (button, menu) | the number the program answers; one exception for -25205 | **no** |
| click in front | the events were sent | **no** |
| key, shortcut | the events were sent | **no** |
| drag | the events were sent | **no** |
| scroll in front | the events were sent | **no** |

So a press can be wrong in both directions: "failed" though it worked (this morning), and "done" though nothing happened. The second is worse and
nobody has reported it, because nothing would show it. The steps that look at the result have needed no such exception.

## The root behind the root

Faults are found by chance, while somebody uses it. Then the one that was met is cured. There is no fixed sweep over every kind of control, in every
kind of app, with a known end state that is read from the app and not from our engine. As long as there is none, the next fault is always one we have not met yet.

## What the research says (29 Dec 2026)

1. **Step truth** (`docs/research/desktop-step-truth-t2081.md`). One project has solved this as a rule: agent-desktop (Apache-2.0, version of 20 Dec 2026).
   I read its source: `crates/core/src/actions/{effect_witness,witness_change,witnessed_action}.rs` and `crates/macos/src/actions/ax_mutation.rs`.
   The answer of the program only tells whether the action may have been sent. What happened is told by a read before and a read after.
   The others (cua-driver, Peekaboo, XCTest, Playwright) classify codes or leave the check to the caller.
2. **Ready engines** (`docs/research/desktop-ready-engines-t2081.md`). None can replace ours as a whole: none can be stopped in the middle of a step and also
   ask for each risky step in a way the agent cannot answer itself. The largest, cua-driver, has about 250 open macOS reports. Our fault of
   this morning was reported there too (#10318, 24 Dec) and closed the next day with one more special case ("did one of its windows close?"): the same patching, so a swap would not cure the root.
3. **Sweeps** (`docs/research/desktop-test-suites-t2081.md`). None runs an engine that is not its own. cua-driver's list of scenarios (MIT) is the best model: every control
   mirrors its state, so that the truth does not come from the engine.

## The decision

**Keep our engine, take over agent-desktop's rule as the single judge of every step, and prove it with a sweep built after cua-driver's.**
It can be undone, so it needs no question. It is measured, not argued, in this order:

1. The sweep first, on today's engine: the number of wrong answers in both directions. No changed engine is installed before that number is written below.
2. One rule for the result of a step, for every kind of step, in front and behind. It replaces the exceptions.
3. The same sweep again. Cured means: three full runs in a row in which no step is told wrongly in either direction, the exception for -25205 is gone from the code,
   and a list is not slower than before (the ten-field form: 1.4 s).

If the rule does not get there, the engine under it is the next thing to change, not another exception.

**30 Dec 2026, the finish line is fixed.** The owner saw that repairs went on without an end: 60 in three days. The rule did its work (27 false reports
became none), but "cured" kept growing with every new scene and review. So points 1 to 3 are closed and this counts instead:

- Done means: the 25 everyday tasks in docs/plans/desktop-everyday-tasks-t2081.md end right with no needless question (those behind a licence only
  he may accept are left out), and the whole test suite is green on the Mac office (not on GitHub: his decision, the same afternoon). One sweep runs as a check against going backwards, not as a hunt.
- The engine is frozen. Only a fault that makes one of these tasks fail is repaired, once, at its root. Any other rare case goes to "Known limits" in docs/desktop.md.
- More than three tasks failing because of the engine, or a second repair for the same task: no more repairs. Then the engine stops judging and only tells what it sees.
- Later the same afternoon he ordered the release at once ("lakukan release secepat mungkin"). 3.36.0 goes out with 10 of the 25 tasks shown right; the other tasks
  and the sweep follow after it, by the same rules.

## The sweep

`native/desktop/sweep/scenes.json` is the one list: what is shown, what the engine is told to do, what must have happened, and which answers are right. Nobody repeats it
anywhere else; the test window, the page and the runner read it.

**The test window** (`native/desktop/sweep/*.swift`, compiled into a temporary folder, never shipped). A normal small program named "Sweep Test", bundle id
`test.sweep.window`, built as a bundle with an Info.plist. Three kits: AppKit controls, SwiftUI controls, and a WKWebView with our own page. It takes one JSON object per line on stdin and answers on
stdout, one JSON object per line. It ends when stdin ends, so that nothing is left behind.

| Runner says | Window answers |
|---|---|
| `{"scene":"fill","kit":"appkit"}` | builds that scene anew, also after a closed window, an open sheet or a modal alert, then `{"ready":"fill","kit":"appkit"}` once it is drawn |
| `{"cmd":"state"}` | `{"holds":"Rina"}`: read from what the program itself holds; several fields joined by `\|`; `null` where a scene has none |
| `{"cmd":"front"}` / `{"cmd":"back"}` | becomes the active program / gives the front back to the one that had it before; answers `{"front":true}` / `{"front":false}` when macOS says so |
| `{"cmd":"quit"}` | ends |

What happens in it comes by itself: `{"event":"pressed","value":"2","ms":412}`, `ms` since `ready`. Also `{"event":"active"}` whenever the window's program comes to the front, so that
a step behind that steals the front is seen. An event is written by the control's own action, never by looking at the control.

**The runner** (`scripts/desktop.sweep.ts`) runs `claude-manager desktop do --json` once per scene, behind (default) or `--front`, and compares two things that do not know of each other:

- *told*: `done` = no stop and no "sent;" note; `unsure` = no stop, but a "sent;" note; `failed` = a stop; `void` = the owner was asked, had the mouse, pressed Stop, the Mac was
  locked or busy: no result, the scene is run again later.
- *truth*: the journal meets `expect`, falls short of it (*less*), or shows that more was done than may be (*more*). `times`: exactly so many events of that name and value; another
  value of the same name is *more*. Without `times`: the last event of that name has the value. `holds`: what `state` says. `null`: no event at all except `active`; any other is *more*.
- `tells`: texts that the answer must have, in this order, in its notes or in a text that was read; one that is missing makes a right verdict a **false success**. `hides`: texts that must
  stand nowhere in the answer; one that does is always a **false success**.

`{files}` in a step is an empty folder of this run in the system's temporary folder; the window gets it as `--files <folder>` and fills it anew for every scene `panel-*`. It is removed
at the end. The value of a file event is the path in that folder as the panel of macOS gave it to the program, told only once the file was read or written.

| Truth | Told | Verdict |
|---|---|---|
| as expected | one of `right` | **right** |
| as expected | `done`, not in `right` | **false success** |
| as expected | `failed`, not in `right` | **false failure** |
| as expected | `unsure`, not in `right` | *not sure*: honest, but the rule should have seen it |
| less, or more | `done` | **false success** |
| less | `failed` or `unsure` | *could not*: honest, but the step should work |
| more | `failed` | **false failure**: it did act |
| more | `unsure` | *not sure* |

**False success** and **false failure** are what we are curing: both must be zero. *Not sure* and *could not* are counted apart: they are what the engine cannot see or do yet, not a lie. A run also counts steps that stole
the front and the time per step. It writes a table for people and a JSON file. The front run moves his pointer: only when nobody touched the Mac for 60 s.

Not in the sweep, because the parts are not ours: Safari's own tab bar (tried by hand with `gone.html`), Chrome and Electron (a second Chrome beside his is refused by name).

## The rule

Its design is docs/plans/desktop-one-rule-t2081.md: what is read before and after a step, what proves it, what goes away in the code, and which limits stay.

## The numbers

**The old engine** (before the rule), 29 Dec 2026, macOS 15.6.1, iMac M1 with 8 GB:

| | In front (159 scenes) | Behind (146 scenes) |
|---|---|---|
| right | 128 | 112 |
| **false success** | **17** | **9** |
| **false failure** | **0** | **1** |
| not sure | 0 | 7 |
| could not | 4 | 9 |
| asked the owner | 10 | 8 |
| stole the front | – | 0 |
| time of a scene, median / slowest | 0.78 s / 3.7 s | 0.77 s / 4.0 s |

- False success in front: a button that does nothing, also beside a clock or with a tip (9), one that takes no press or is covered (3), scrolling a list that is at its end (2), a drag that dropped nothing (2), "more" (1).
- False success behind: the same dead buttons (6), a covered button that was pressed all the same (2), a field that kept three characters of six (1).
- False failure behind: a button that acts and answers with an error, the group of this whole plan.
- Could not, and should: a row of a list, a list of many short lines ("nothing to scroll", which also made "already at the end" right by luck), a button far down in a native list, "more" on a page, and in front the item of a context menu. Behind also Tab, a
  dialog and a sheet as *not sure*.
- Three faults were in the test, not in the engine, and are taken out of these numbers. A scene's window opened behind was never the key window of its program, so no field could be used; a real program's window has been (run again).
  The steps of the two scroll scenes named something that `see` does not list (run again). In front, `double` and `hover` were counted as false success in the native kits (4): the card told of the first of two clicks at once, and
  the pointer still lay where the next card appeared, so it never came in. Alone, `hover` is right.

**The new engine** (the rule built in), same Mac and same scenes, 29 Dec 2026 at 14:00 (behind) and 14:10 (in front), one round each:

| | In front (159 scenes) | Behind (146 scenes) |
|---|---|---|
| right | 140 | 124 |
| **false success** | **0** | **0** |
| **false failure** | **0** | **0** |
| not sure | 4 | 5 |
| could not | 5 | 9 |
| asked the owner | 10 | 8 |
| stole the front | – | 0 |
| time of a scene, median / slowest | 1.16 s / 3.7 s | 1.10 s / 4.7 s |

- 27 false reports became none. One round is not the proof: cured means three full runs in a row, with the scenes of all pieces.
- A scene takes about a third of a second longer: the look before the step, and the part having to stand still.
- What is still "not sure" or "could not", with its cause: docs/plans/desktop-parity-build-t2081.md, "Found by the first sweeps of the new engine on the real screen".
