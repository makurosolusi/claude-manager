# Build plan: a person's mouse and keyboard (T-2081)

Turns the matrix of docs/plans/desktop-human-parity-t2081.md into code. Design only; what is not tried yet stands under Risks. `N/` = `native/desktop/`.

**One path stays** (find, probe, judge, act, witness). Two ideas are added: a **place**, which `Front` is built from, and a **goal**, which is "read it back and compare", as `fill` does today. Pieces run
1→2→3→4→5, because 1 to 4 share `Input`, `Eyes`, `Judge`, `Witness`, `main.swift`, `desktop.gate.ts` and `desktop.steps.ts`. Inside a piece three tracks run at the same time:

| Track | Owns |
|---|---|
| E | `N/*.swift`, `N/trial/**`, `test/desktop.{helper,judge}.test.ts` |
| S | `src/**`, `docs/desktop.md`, `changes/desktop.new.md`, all other `test/desktop.*` but sweep and everyday |
| W | `N/sweep/**`, `scripts/desktop.sweep*.ts`, `test/desktop.sweep.test.ts` |

S writes the wire of the piece in `src/desktop/desktop.types.ts` first; E and W start from it. The sweep runs once all three are in.

## Grammar

Target first, value after it, as in `fill`. A last `in …` names only a place.

| In the matrix | Clash | Used |
|---|---|---|
| `select/caret … in "Notes"`, `pick … in "List"` | `in` would mean two things | `select "Notes" "words"`, `caret "Notes" after "Regards,"`, `pick "List" "a" "c"` (no comma) |
| a new verb for press and hold; `key space for 2s` | `--for` exists | `click "Mic" --for 2s`, `key space --for 2s` |
| `draw … in "Canvas"` | exists | stays; its place is a second `in` |

## Wire

```ts
type Place = { at:"window"; title:string; starts?:true; nth?:number } | { at:"menubar"|"dock"|"desktop"|"notifications" }
type On = { at:Place["at"]; pid:number; windowId:number }          // bound place, server→helper
Hold += "ctrl"
Act: click  count 1|2|3, button += "middle", ms? ≤10000
     drag   pauseMs? ≤5000, toOn?: On
     scroll hold?, edge?:"top"|"end", until?: Named   (one of dx/dy, edge, until)
     key    times? 1..50, ms? ≤10000                  (never both)
     set    {at, value}      select {at, text, mode:"mark"|"before"|"after"}
     pick   {at, rows:string[]}   choose {path:string[]}
     window {op:"front"|"move"|"size"|"fill"|"left"|"right"|"min"|"full"|"close", x?,y?,w?,h?}
Step: place?: Place; drag also toPlace?: Place;  {do:"needs", v:2}
Probe += owner?: {pid,app,bundleId}; choice?: {name, opens?:"program"|"folder"}
AgentCall += {do:"look", what:"screen"|"all"|Place}
HelperMethod += "place" {place, front} → {on, app, bundleId, title} | {no:"ambiguous", near[]}; "screen" {}
hello += speaks: 2
Proof += "goal"
```

Every new field goes into `badInput`, `askKey`, `detailOf` and the broker's `traits`; otherwise one yes could cover a different act. No database, no migration.

**Old versions.** The command puts `needs` first in any list that uses something new.
- *Old server:* its `badSteps` refuses the whole list ("Unknown step."). The command says: "The dashboard is older than this command. Update claude-manager. Nothing was done." It would silently drop an unknown
  flag of `see`, so `see --screen` has its own call `look`, which meets the default refusal of `desktop.api.ts`.
- *Old helper:* the server compares `speaks` before the first step: "The Mouse & keyboard helper is older. Update it in Settings. Nothing was done."
- Lists without anything new carry no `needs` and run as today.

## Piece 1: controls and text of one window

1. S: wire, `needs`/`speaks` guard (`desktop.steps.ts`, `desktop.gate.ts`, `desktop.client.ts`, `src/server/desktop.step.ts`), verbs and rules.
2. E: `Judge.swift` gets `Want.goal(Goal)`, `Goal = value | marked | rows | frame | front | edge`. Equal to what was asked → `done(.goal)`; readable but different → `.other`; unreadable → `.sent`. `Witness.swift`
   reads it. S rewords `not-as-typed` to "shows something else than was asked".
3. E: new `Controls.swift` with `set`, `select`, `pick`, `choose` over `BehindCalls`. In front the same functions run, with an `Aim` built from the judged element; the pointer is only the fallback there. `Deed` in
   `Behind.swift` gets the four cases.
4. W: scenes, and the new verbs in `Check.swift` (`nativeStep`, `pageStep`).

| Row | Verb → act | Engine | Gate | Proof | Scene (A appkit, S swiftui, W webkit) |
|---|---|---|---|---|---|
| Select text | `select "Notes" "w"` → select/mark | one `AXSelectedTextRange` write; exactly one match, else `ambiguous`/`not-found`; read back ≤300 ms | goes; password field refused | goal marked, text unchanged | text-select ASW; **text-select-dead** A |
| Caret | `caret` → before/after | same, length 0 | goes | goal marked | text-caret ASW |
| Replace, format | `select` then `type` / `key cmd+b` | existing | as `type`, `key` | text; replacing a marked range is a new trial case | text-replace ASW |
| Arrows with alt/cmd/shift, home, end | `key alt+left` | existing | add to `PLAIN_KEYS` only while a text element has the keys | caret or marked | key-caret ASW |
| Emoji | `type` | existing | as today | text | type-unicode ASW |
| Pop-up | `pick "Colour" "Red"` | server composes click + click menu item | word: name + value | goal value | pick AS |
| Slider, stepper | `set "Volume" 40%` | write `AXValue` = min+(max−min)·p; else `AXIncrement`/`AXDecrement` ≤100, checked each time; else drag in front | word | goal value, within one step of the control | set-slider ASW, set-stepper AS; **set-slider-dead** ASW |
| Date | `set "Date" 2026-12-31` | write as date; else each part by keys | word | goal value | set-date ASW |
| Several rows | `pick "List" "a" "c"` | the container write decided for single rows, with all rows | goes | goal rows | rows-many AS |
| Menu, any depth | `menu "File > Export > PDF…"` → choose | walk `AXMenuBar` by title unopened, `AXPress` the last; empty submenu → open level by level | word of the last item | as press | menu-deep A |
| Column sort, reorder, tabs | `click`, `drag` | existing | as today | state / moved | table-head A |
| Far things | none | `Sight.bring`: `AXScrollToVisible`, else `bar()` ≤10 times, checked each time | none | as the act | button-far (exists), a list without the action A |

**A program that ignores the write.** The read-back shows the old range. In front: click before the text, shift-click after it, points from `AXBoundsForRange`, read back again. Behind, or without bounds: readable and
unchanged → failed, "The program does not let text be marked from behind. Run it without --behind."; unreadable → unsure ("sent").

## Piece 2: hands

1. E: `Held.swift` holds one "down" thing: `{button, x, y, drag}` (old shape still read) or `{key, flags}`. Hold keys are part of it. `Hands.pressed` likewise; `release()` lifts whatever is down. Unreadable note → all
   three buttons and all modifiers up. S: after an unexpected disconnect with an act open, `desktop.broker.ts` reconnects at once, which starts the helper and so `releaseLeftover`: launchd starts it only when
   something connects.
2. E: `Input.swift` sets flags explicitly on every event, sets `mouseDelta` on every drag event, and adds middle, count 3, `ms`, `pauseMs`, `times`.
3. S: verbs, `Hold` ctrl, rules. W: scenes.

| Row | Verb | Engine | Gate | Proof | Scene |
|---|---|---|---|---|---|
| Three clicks | `triple "Text"` | `perform`, clickState 1..3 | word | marked text changed | click-three ASW |
| Middle | `middle "Link"` | `mouseEvent` other button | word | new tab/window, or target gone | click-middle W |
| Press and hold | `click "Mic" --for 2s` | `press`, `pause`, `lift` | word | as press | press-hold ASW |
| ctrl | `click … --hold ctrl` | flags | right-click rule (`namesCount`) | as right click | menu-right with ctrl AS |
| Drag, pause | `drag … --pause 1s` | pause before `lift` | as drag | as drag | drag-pause AW |
| Scroll to edge | `scroll "List" to top` | `bar()` | goes | goal edge on every asked bar | scroll-bottom ASW |
| Scroll to a name | `scroll "List" to "Name"` | `bring` | goes | the name lies in view | scroll-to ASW |
| Zoom by wheel | `scroll … --hold cmd` | flags on wheel | goes | picture | scroll-zoom W |
| Key again / held | `key right x5`, `key space --for 2s` | `key` in one loop, brake between | as that key; `times` in the question | as key | key-repeat, key-hold ASW |
| Pinch, rotate, force | none | none | help says impossible | none | none |

All are front only: `Deed.init` already throws for holds and counts; add ctrl, middle, `ms` and wheel holds.

| Something is held when | Who lets go |
|---|---|
| the helper is killed | note written before the press; server reconnects; `releaseLeftover` |
| Stop | `halt()` → `hands.release` |
| the owner's hand comes | brake → `release`; a drag goes back to its start first |
| time limit, run ends, server gone | `defer release` in `perform`; the connection's end calls `release` |

Trial: `EngineTrial.swift`, each row × (left, middle, key, ctrl).

## Piece 3: the place, windows, the screen

1. E: new `Place.swift` with `resolve(Place)`, `raise(On)` (`AXRaise` + activate, read back) and `window(op)`. `Front` gets an init from `On`; `Eyes.reach`, `probe` and `find` use it unchanged. `Eyes.top` compares with
   the place's window id instead of `front.pid`, since macOS 26/27 may host icons in another process.
2. S: `desktop.step.ts` calls `place` before the step, sets `Turn.place`, rebinds `job.bound` as `app()` does, and `pinned(turn)` sends `on`. If another window is in front at the act → existing `other-app`.
3. E: `Camera.allowed()`. S: `look`, `see --screen`, `see in dock`. W: scenes, second window.

| Place | Root |
|---|---|
| `"Title"`, `"Budget…"`, `#2` | `windows()`, after never-list; in front it is raised, then everything is as today; under `--behind` only that step's `Pin` changes |
| menubar | `AXExtrasMenuBar` of every running program; bound to the pid hit, plus its new window |
| dock | the Dock's list; icon by `AXURL` |
| desktop | the desktop's icon area; needs `listed()` without `.excludeDesktopElements` |
| notifications | that process's windows; unreadable → "cannot be read", never "empty" |

All but windows are front only (`BEHIND_ONLY`). A window that was put away → `away`; only `window "X" front` brings it back. Never-windows are not candidates: the answer is `not-found`, not their name.

**Two windows with one title** → `ambiguous`, nothing raised: `1. "Letter", TextEdit, left top, 700x500; 2. …. Say in "Letter" #2, or move one with window "Letter" #2 right.` The order is `readingOrder`.

**Nothing said, a panel in front.** One rule: if the keyboard's element (system-wide) lies in a window of another process than the frontmost program, `Front()` takes that window. Host = frontmost program, sent as
`app`/`bundleId`; the true one goes in `owner`. Never-list, protected and password rules apply to **both**; the stricter wins. `click "OK"` thus finds the panel's button and asks in the host's name. The same rule
covers Spotlight.

| Row | Verb | Engine | Gate | Proof | Scene |
|---|---|---|---|---|---|
| Window front | `window "B" front`, any `in "B"` | `raise` | goes | goal front | win-two AS (also same title → failed) |
| Move, size, fill, half | `window "B" move 0,40` / `size 900x700` / `fill` / `left` / `right` | `AXPosition`, `AXSize`, `AXPosition`; read until still | goes | goal frame, ±2 pt | win-frame AS; **win-frame-dead** A |
| Small, full | `min`, `full` | `AXMinimized`, `AXFullScreen`; not settable → refusal | goes | goal state | win-small AS |
| Hide | `key cmd+h` | existing | goes | windows gone | by hand |
| Close | `close` | press `AXCloseButton` | goes; an unsaved question is read out, not answered | window gone, or new sheet | win-close A |
| Quit | `key cmd+q` | existing | asks | existing | none |
| Spaces, Mission Control, desktop | `key ctrl+left`, `ctrl+up`, `fn+f11` | existing | goes | front window or picture, else unsure | by hand |
| Second display | any place | global points | as the act | as the act | by hand |
| Menu-bar icon | `click "X" in menubar` | as press | word | new window of the bound pid | status-menu A |
| Control Centre | `set "Sound" 40% in menubar` | `set` | sound, light, play go; Wi-Fi, Bluetooth, AirDrop, focus, sharing ask; unknown asks | goal value | by hand |
| Dock | `click "X" in dock` | press | goes; "Quit" and Trash ask; a file onto a program = "opens a file" | new or front window | by hand |
| Desktop icons | `double "a.png" in desktop` | pointer | as Finder | as Finder | by hand |
| Notifications | `click "Reply" in notifications` | press | word; macOS permission questions refused | gone | by hand |
| Spotlight | `key cmd+space`, `type` | the panel's rule | typing goes; Enter goes only if the chosen row's `AXURL` is a program or folder, else asks | window gone | by hand |

**`see --screen`.** One `SCContentFilter(display:including:)` per display, holding only allowed windows, so a never-window is absent, not blackened. Password fields are black. A program whose `SecureFields.search`
did not finish is left out too. Answer: picture, windows (app, title, frame, display), `leftOut: n`. The text says "2 windows were left out because agents may not see them", never which; it counts at 0 as well.

### Decided for piece 3 (29 Dec)

Where this differs from the text above, this counts.

**Grammar.** `in <place>` may end every step but `app`, a plain pause and `menu`: `"Title"`, `"Budget…"`, `"Letter" #2`, `menubar`, `dock`, `desktop`, `notifications`. `draw … in "Canvas" in "Title"`: the second `in` is the place.
`type "x" in "B"` and `key cmd+s in "B"` bring B to the front first. `window ["Title"] front|move 0,40|size 900x700|fill|left|right|min|full|close`; without a title it is the window at work. `see --in <place>`, `see --screen`.

**A window that was named stays the one at work**, as after `app`, in front and behind alike. Behind, when it has closed, the list goes back to the window it worked in before. The other four places count for that one step only.

**What a name means.** The title first (whole, or its beginning with `…`), a window of the program at work before others; else the name of a running program with exactly one window. Several → `ambiguous` with `near`: number, title, program,
place, size. Minimised, hidden or on another desktop → `away`, with the hint `window "B" front`. A never-window is `not-found`.

**Wire, server → helper.**

```ts
place  { place: Place; raise: boolean; behind?: { pid } } → { on: On; front: Front }  // raise: to the front, read back; never with behind
front, find, probe, act, see, settle:  on?: On      // only for menubar, dock, desktop, notifications; a window needs none: it is in front, or pinned by `behind`
screen {} → { displays: { id; frame; image }[]; windows: { app; bundleId; title; frame; display; away? }[]; leftOut: number }
Front += owner?: { pid; app; bundleId }              // a panel of another program has the keys (Spotlight); pid, app, bundleId stay those of the program in front
Probe += owner? (same); opens?: { kind: "program" | "folder" | "file" | "other"; app?; bundleId? }   // a Dock icon, or the chosen row of Spotlight
Target += id?: string                                // AXIdentifier, only in macOS's own places: names there are in the language of the Mac
Act += { verb: "window"; snap; op: "move" | "size" | "fill" | "left" | "right" | "min" | "full" | "close"; x?; y?; w?; h? }   // no `at`: the window at work; `front` is `place`
act answer += asks?: { text: string; buttons: string[] }  // after `close`: what it asks now; to the agent only, never logged
AgentCall += { do: "look"; what: "screen" } | { do: "look"; what: Place; image; behind? }
```

`speaks` stays 2: pieces 1 to 4 come out in one release. Numbers: move −20000 to 20000 (points of the whole screen, the main display's corner is 0,0), size 100 to 10000. `fill` is the display without the menu bar and the Dock, `left` and `right` half of it.

**Gate.**

| What | Verdict |
|---|---|
| owner and host both known | never, protected and password for **both**, the stricter wins |
| window ops | go; in a protected program too, for they press nothing in it; never-program → never |
| `close` | goes; the question it brings is read out and not answered |
| Dock icon, plain click | goes; `opens` a never-program → never; Trash and `kind: "file"` ask. Its menu: by the word, quitting asks |
| `right` on a Dock icon | goes, it opens a menu |
| menu-bar icon | by the word; it is named after its program when it has no name |
| inside Control Centre | by `id`: sound, brightness, playing go; everything else, also without an `id`, asks |
| desktop icons | as Finder today |
| notifications | by the word |
| cmd+space, cmd+tab, cmd+`, ctrl+arrows, fn+f11 | go |
| Spotlight | typing and arrows go; Enter goes only when `opens` is a program or folder, else it asks; a never-program → never |

**After something that may bring another program to the front.** `opens` a program (or a folder: Finder) → wait for it up to 5 s, as `app` does, then the list is bound to it. A key that switches, a menu-bar icon, a notification, an icon
of the desktop → the binding is taken away; the next step settles and binds to what is in front then. Every step is judged on what is really there, so nothing is let through by it.

**Behind** the four places, `window … front` and `window … full` are refused with `BEHIND_ONLY`; the other window ops work there.

**Never written down:** titles of windows, the question after `close`, what stands in a notification. The audit has the verb, the place's kind and the program.

## Piece 4: between programs

**Wire:** `file {path}` (step), `read {at}` → text, `look what:"all"`.
**Files:** E `Place.swift`, `Input.swift`, `Witness.swift`, `Tree.swift` (whole text by `AXStringForRange` in parts); S new `src/server/desktop.file.ts` (composes ordinary steps), plus gate and steps; W two-window scenes
and a plain Open/Save panel.

`drag "foto.png" in desktop to "Letter" in "Letter.rtf"`:
1. *Front:* resolve both. Raise the end window, then the start window (the desktop is never raised).
2. *Probe:* each end with its own `Front` and `reach` (7 press points). End covered → raise in the other order, probe again. Still covered → `covered`, with the hint `window "Letter.rtf" right`. We never move a window
   unasked.
3. *Judge before:* never and password at both ends; Trash asks; Finder → Finder goes; into `TEXT_APPS` goes; everything else asks. The question names both ends.
4. *Held:* left button plus asked keys; the note holds the start point. Every fifth move: brake, never/password under the pointer, end window still there with the same frame. Before letting go: ≥150 ms or `--pause`, and
   the topmost normal window at the point is the end window. Otherwise back to the start, then let go.
5. *Proof:* piece gone or moved at the start, or a new element, text or count at the end (second `Subject` in `Watched`). Only the picture changed → unsure.

**Panels.** `file "/path"`: needs an Open or Save panel in front. cmd+shift+g, wait ≤3 s for exactly one new field, fill, enter, check the chosen name, press the panel's default button. Local program goes; browser, mail,
chat ask. "Replace?" always asks. Proof when saving: the file exists with a new time. A panel shown as a list without a readable name → unsure.
**Scenes:** drag-across A, **drag-across-dead** A, panel-open A, panel-save A, read-long ASW.

### Decided for piece 4 (29 Dec)

Where this differs from the text above, this counts.

**Grammar.**

| Step | Meaning |
|---|---|
| `drag "foto.png" in desktop to "Notes" in "Letter.rtf"` | each end with its own place; both are said or neither. `drag "a" to "b" in "X"` stays: both in X. A place after the start only → refused: "Say where the drag ends too: … to "b" in "Letter"." |
| `drag "foto.png" in desktop to window "Letter.rtf"`, `… to desktop` | into the middle of that window's content, as a person drops a file "into the window" |
| `file "/Users/x/foto.png"` | answers the Open or Save window in front: chooses this file, or saves under this name in this folder. Absolute, or from `~/` |
| `read`, `read "Notes"`, `read 12`, with `--from 20000` and `in "Title"` | the whole text of the document, page, table or list at work, or of that element, also what is not in view. In front and behind |

`see --all` is dropped: `read` tells what a list or a page holds, and a step finds a button out of view by its name anyway.

**Wire, server → helper.**

```ts
find   += toOn?: On; to?: Named | { middle: true }     // the second node lies in that window; a window too, not only a zone
Probe  += end?: Front                                    // the program and window the drag ends in; missing: the same window
Act    += { verb: "file"; snap; path: string }           // done whole by the helper, as `pick` on a pop-up is
Probe  += panel?: { kind: "open" | "save"; button: string }   // only for `file`; missing: there is no such window
Probe  += category?: string                              // LSApplicationCategoryType, for `file` (the program at work) and a drag across (the end)
read   { named?: Named; at?: { ref }; snap?; from?: number; on?; behind? } → { text: string; more?: number }   // more: characters left
act answer of `file` += asks? as after `close`           // "already exists, replace it?": read out, not answered
```

**The end is raised first, then the start**, so that both can be seen; the desktop and the Dock are never raised. A drag across is front only. Another end window under the point than the one that was judged, or one that moved → back to the
start, then let go: `changed`.

**One rule for what leaves a program** (`file` with an Open window, and a drag into another program):

| Where it goes | Verdict |
|---|---|
| never-program, password field | refused, at both ends |
| protected program | asks, at either end |
| Trash | asks |
| browser, mail, chat: known ids, or category `social-networking` | asks `send`: "foto.png" to Google Chrome |
| no category, and not from Apple | asks the same |
| everything else: Finder, text programs, pictures, tables … | goes |
| `file` with a Save window | goes; what it asks afterwards is not answered |

The question names both ends, or the whole path of the file. Each of these is part of the yes key.

**How `file` is done:** the panel is found by its identifier (`open-panel`, `save-panel`), as macOS's own tests find it. cmd+shift+g, wait ≤ 3 s for the one new field, write the path, read it back, Enter, wait until that sheet is gone. Open: its default
button must be enabled, else "This file cannot be chosen here."; Save: the name goes into the name field and is read back. Then the default button. Proof: the panel is gone (`windowGone`); a new question instead → `asks`. No check of the file on the
disk by the helper: reading his folders could bring up a question of macOS.

**How `read` is done:** a text field by `AXStringForRange` in parts; a page by its text markers, the way a screen reader does it, and only without them element by element; a table or list row by row, cells with a tab between them; anything else the texts
in reading order. Without a name: the document or page of the window, else the text or list that has the keyboard, else everything in the window. At most 20,000 characters in one answer and 5 s. Password fields are left out and said so. The text goes to
the agent only: never to a log, the audit, the page or a note.

## Piece 5: everyday tasks

docs/plans/desktop-everyday-tasks-t2081.md; being built beside piece 1, since it shares no file with it.

## Tests

| What | Command |
|---|---|
| S | `bun test` with the named files `test/desktop.{steps,gate,broker,api,client,command,words}.test.ts`; `bun x tsc --noEmit` |
| E | `bun test test/desktop.helper.test.ts test/desktop.judge.test.ts`; `bun run build:desktop` |
| W | `bun test test/desktop.sweep.test.ts`; `bun scripts/desktop.sweep.ts --list` |
| End of a piece | `bun scripts/desktop.sweep.ts --only <new ids>`, then with `--front`; before the release three whole rounds without a false report |
| Must exist | `needs` against today's `badSteps`; `speaks` missing → no `act` sent; `askKey` differs for every new field; a never-owner behind a harmless host is refused |

In every piece also: `docs/desktop.md`, `src/guide/guide.desktop.ts`, USAGE in `src/commands/desktop.command.ts`, `changes/desktop.new.md`.

## Risks, worst first

| # | What could fail | Cheap trial, before its piece |
|---|---|---|
| 1 | The system-wide keyboard element does not name the panel's or Spotlight's process | sweep window opens a panel; print the owner of focus and the window at the button. Fallback: topmost window over the host at the point, still both owners judged |
| 2 | A real drag across programs is not taken, or its own image is the "topmost window" | two sweep windows, one drag, with/without `mouseDelta`, pause 0/150/500 ms |
| 3 | `AXExtrasMenuBar` empty, or icons hosted by `MenuBarAgent` (26/27) | read-only list on 15; on 26/27 "cannot be read" until tried |
| 4 | Raising is refused or slow | 20 raises between two sweep windows, read back |
| 5 | Range or rows written and ignored | the dead twins |
| 6 | Desktop icons not hit | one read-only hit test on an icon |
| 7 | `see --screen` slow with many programs | time it with 20 windows; the cap leaves out, never lets through |
| 8 | Date pickers | set-date first; a failing kind is an honest refusal |
| 9 | Frame read during an animation | win-frame in ten rounds |

### Tried on 29 Dec (macOS 15.6.1, read only)

- **Risk 1, panels: gone on macOS 15.** With TextEdit's Open panel up, its window, its list and its focus all belong to TextEdit itself. No second owner is needed there.
- **New, and the most common wall so far: a crowded window.** In that panel `click "Cancel"` was refused after 6 s with "More than one thing has that name", though there is one, and `see` showed none of the files. Cause,
  measured: a folder with 948 files stood in one column. The engine reads every child to learn whether it is in view: 3,675 elements at about 4 ms each are 14.8 s, and it stops after 1.2 s. It then cannot know that there
  is no second "Cancel". A person sees 21 rows. macOS says which: `AXVisibleChildren` of that list answers with 21 in under 1 ms, `AXVisibleRows` does the same for tables and outlines. **Rule (piece 1, E):** in a list,
  table, outline or browser with more than 40 children, a look at what is in view reads the visible ones only; a list that says "none" though it lies in view is read as today. Asking for something far away (`pick`,
  `scroll to`) reads the names of the rows, not what is inside them. "Not all could be read" becomes its own sentence instead of "more than one". Scenes crowd-button, crowd-row, crowd-far.
- **The system-wide focus is no use.** `AXFocusedApplication` and `AXFocusedUIElement` of the system-wide element answer nothing, also with TextEdit in front; the program's own `AXFocusedUIElement` answers. The rule for
  Spotlight must therefore start from the windows: the topmost on-screen window of another program that itself names a focused element.
- **Risk 3: works on macOS 15.** `AXExtrasMenuBar` answers for Control Center (clock, control centre and Wi-Fi, each with an identifier), Spotlight, Screen Sharing and two foreign programs. Icons of foreign programs
  often have no name at all: they are named by their program, and by `#n` when there are several.
- **New: a Chrome page tells its states two seconds late.** `check` on a checkbox of a page was refused as "This is no checkbox". Measured: right after we ask Chrome for its whole tree (`AXEnhancedUserInterface`) a
  checkbox has an empty value and no `AXPress`, a date part has the range 0 to 0; two seconds later the same elements say 0, `AXPress` and 1 to 31. Chrome waits those two seconds itself, on purpose, before it switches.
  Today only `act` from behind waits for that. **Rule (piece 1, E), in one place:** a refusal or "not found" about a page of such a program, given before anything was pressed or typed, is not final while its tree is still
  coming (`asked` + 2.6 s): wait until it is there and judge the step anew. A look (`see`) that finds a checkbox, radio, switch, slider or date part of a page without a state waits the same way, so the agent never reads a
  list without "on" and "off". It costs two seconds once for each program and work, and nothing afterwards; the old loop in `act` goes. Cases: the first step after `release` is `check` → done, not refused; the second step →
  no wait; a page with a name that is not there → "not found" after the wait, once.
- **New: a long web page, and the way macOS's own screen reader finds things in it.** A page with a table of 3,000 rows (45,010 elements): `see` ended with "the helper did not answer" after 9.8 s and `click "Pilih 5"`, in plain
  view, was refused after 5 s. Reading that tree the way we do takes 11.5 s in Chrome and 18.3 s in WebKit. VoiceOver does not read the tree: it asks the page itself, with `AXUIElementsForSearchPredicate`, which both engines offer on
  every element of a page (`AXSearchKey` = kinds, `AXSearchText`, `AXVisibleOnly`, `AXResultsLimit`). Measured on the same page:

  | Asked | Chrome | WebKit |
  |---|---|---|
  | everything in view (333 / 180 elements) | 27 ms | 160 ms |
  | a button by its text among all 3,000 | 18 ms | 95 ms |
  | anything by its text at the very end | 26 ms | 299 ms |

  It goes through frames of the same and of another site and through closed shadow parts, with the parents before their children. One gap: with `AXVisibleOnly` WebKit leaves out what is inside a frame; it then names the frame as an
  `AXScrollArea`, or nothing. **Rule (piece 1, E):** inside an `AXWebArea` the list of what is in view comes from that question and no longer from reading child after child; each element found is read, named, judged and compared exactly as
  today, so only the *listing* is new. A frame in that list is read child after child as today. Something far away is asked for by its text in the whole page. `inside` (a link and the button in it) comes from the parents of the hits. A
  program that does not offer the question, or answers with an error, is read as today. The search for password fields uses the same question with the kind "text field": today it stops after 2,500 elements and leaves later ones unblackened.
  Check: on pages of ordinary size the old and the new listing name the same elements in view.
- **Two words of the everyday form ask the owner, rightly:** "Bayar …" (paying) and "Saya setuju" (agreeing). The rules stay; the test page gets other words.
- **Risk 6: the desktop** is a child of Finder's application element, an `AXScrollArea` described as "desktop" with one `AXGroup` that holds the icons.

### Found by the first sweeps of the new engine on the real screen (29 Dec, 14:00)

The 146 earlier scenes from behind: right 124, false success 0, false failure 0, not sure 5, could not 9, asked 8. No report was false; these are what an assistant would still be stuck on:

| Scene | What it said | Cause, as far as known | Where |
|---|---|---|---|
| scroll, native | "all of it is in view", with 100 lines | `bar()` takes the *longest child* of the scroll area as the size of what is in it. Where the content view has no role of its own, its children are the single lines, so the "whole" is one line high. Take the union of the children's frames (last edge minus first edge); when that is not more than the area and the bar can be set, trust the bar | piece 2, E |
| shortcut, native | "sent; nothing changed that can be seen", though "Count 0" became "Count 1" within the look | found by reading: the flash of the target itself is hidden before two pictures are compared (`tilesChanged`), and for a key the "target" is what has the keyboard. In a window without a field that is the window: all of it was hidden, so nothing could ever be seen. For a key only a control or a field may be hidden | piece 1, E |
| shortcut, page | "Nothing in this window has the keyboard" | from behind a chord needs a focused element. A person's shortcut goes to the window. A chord with cmd or ctrl, or a function key, may go to the program when its window is the key window of that program | piece 2, E |
| button-clock swiftui, button swiftui (1 of 2) | "sent; …" now and then | not known; seen while the Mac was busy (load 8 to 16). The effect may come later than the 0.4 s in which a change is taken as the step's | after piece 1, own cause first |
| button-under, native | pressed what lies wholly under a panel, "sent" | in a page the same is refused ("Something else lies over it"). A press through Accessibility goes through anything. Ask what lies at the middle and the corners of the target; when all of them belong to something that is neither the target, nor in it, nor around it → refused `covered` | after piece 1 |
| more, page | "The element cannot be pressed" | `summary` of a page offers no `AXPress`; it is opened with `AXExpanded` or by a click event into the page | after piece 1 |
| fill, page (once) | "The helper did not answer" after 12 s, nothing done; another look in the same seconds was answered | not known. At load 16. A question that only reads may be asked once more by the command side before it gives up | after piece 1, own cause first |
| menu-right swiftui, in front (3 of 3, the old engine too) | the right click opened the menu ("a new window"), then "Nothing with that name is in the window" for its item | measured with the menu open. `openMenu` looks among the parents of the keyboard's element, and that is the window itself, in AppKit too. AppKit's menu also hangs in the tree under its button; SwiftUI's hangs nowhere. Both programs have a window on layer 101 (`kCGPopUpMenuWindow`), and `AXUIElementCopyElementAtPosition` in the middle of it answers `AXMenuItem "Mark"` < `AXMenu`, also when the program itself is asked. That is the one way for all: every window of the program on that layer, front to back → what lies in its middle → up to the `AXMenu`; the focus is asked no more | after piece 1 |
| found while looking: a small list in a big window (scroll-right appkit) | `see` names "Column 3" and "Column 4" with places outside the table, one outside the picture; nobody can see them | two rules for the same question: `gather` (steps) narrows the view at every scroll area, `walk` (`see`) only knows the window. `walk` carries the narrowed view along as `gather` does | after piece 1 |
| more swiftui, in front (3 of 3) | "sent; nothing changed": honest, it did not open | the element is as wide as its text, but only the triangle at its left takes a click, for a person too. For a disclosure triangle aim at the triangle, not at the middle | after piece 1 |
| row, menu-bar, button-far | as expected | `pick`, `menu` and the listing of piece 1 | piece 1 |

`click` on a row that can be selected and not pressed should do what a person's click does there: select it (`pick` of one), proven by the selection. "The element cannot be pressed" is no answer to somebody who sees a row.

**The new steps of piece 1 on the real screen (29 Dec, 14:40):** 74 pairs of scene and kit from behind: right 46, could not 22, not sure 3, false success 3. In front: right 50 of 75. The false ones and `pick-dead` were faults of the test window (cured the same day: its pop-up now takes the choice and puts the old one back, as a program that refuses does)
(its page writes a selection down only on events that a selection through Accessibility does not send; its dead pop-up is not dead for a real press). The engine told nothing wrongly. What an assistant would be stuck on:

| Scene | Cause | Cure |
|---|---|---|
| set-date, set-time, rows-many, rows-far, crowd-far, all kits | the name belongs to the text beside or above; the date field and the list have none, so the step got the text. A date field was no candidate at all, nor in `see` | a control without a name of its own takes the name of the label beside it, as people read a form (Chrome's autofill does the same): the program's own link first (`AXTitleUIElement`, `AXServesAsTitleForUIElements`), else by place. And the step says what it needs (`for`), so that `pick` means the list and not the text of the same name |
| set-stepper | the arrows lie over their own stepper: "something else lies over it" | for a step that sets, the parts of a control are the control |
| set-number, page | the value of the page's field is a text, a number was written into it | a number into a text field is `fill` with that text |
| crowd-row | the row was called "Document Row 7": the picture's description is part of the name | a row also answers to its first text, and to its texts without the pictures |
| menu-bar | the menu bar was searched only when the kind `menu` was asked | nothing of that name in the window → the menu bar of the program counts too |
| pick, page; popup now and then; menu-right swiftui | an open menu hangs neither under its button nor at the focus | the window on layer 101, as in the table above |
| button-far swiftui | the rows are made only when they come near | view by view, as in scrolling to a name (piece 2) |
| shortcut, page, in front: asks | an unknown shortcut with cmd asks the owner by rule | stays |
| button-clock (3 of 36), button-far, popup, crowd-button (1 of 6 each): "sent; nothing changed that can be seen", though it was pressed | not known. Honest, but the assistant has to look again | first the judge tells in numbers why it was not sure (`--json`), then the cause |

## Undo

Each track is its own commit; put back the three of a piece. No stored data changes. An older helper that finds the new note of a held **key** lifts only the mouse buttons, so before piece 2 is put back, look that no such
note is left.
