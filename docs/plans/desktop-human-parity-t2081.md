# Whatever a person can do with mouse and keyboard (T-2081)

The owner, 29 Dec 2026: "pastikan yang bisa dilakukan manusia juga bisa dilakukan mouse dan keyboard … agar hidupku semakin mudah". Release only when this holds and no bug is left.

**How we know the list is complete.** Three lists, not our own memory:
1. Apple's own list of commands for people who use a Mac without hands: `SpeechRecognitionCommandServices.framework/Resources/en.lproj/CommandStrings.strings` on this Mac (macOS 15.6.1).
   "System" (291) and "Text" (185) hold everything a hand does; what is iPhone, watch or listening only is left out below.
2. What nine agent tools offer, and 40 everyday tasks with their sources: docs/research/desktop-human-actions-t2081.md.
3. The commands of Peekaboo (MIT) and agent-desktop (Apache-2.0), read in their source.

## The one cause of most gaps

The engine knows exactly one place: the window in front of one program (`Front` in `native/desktop/Tree.swift`). Menu-bar icons, the Dock, the desktop, notifications, a second window, the Open and Save
panel (another process) and a drop on another program are all missing for this one reason. So they do not get an exception each. The engine gets one new idea, the **place**:

| Place | In a step | What it is |
|---|---|---|
| nothing said | `click "OK"` | as today: the window in front, with its open menu, sheet, popover and now also its Open/Save panel |
| a window | `click "OK" in "Budget.numbers"` | the window with this title (its beginning is enough with `…`), of any program; several of one program are told apart |
| the menu bar's right side | `click "Dropbox" in menubar` | the icons programs put there, and Control Centre |
| the Dock | `click "Mail" in dock` | its items |
| the desktop | `double "foto.png" in desktop` | the icons on it |
| notifications | `click "Later" in notifications` | banners and the Notification Centre |

`see --screen` shows the whole display the way he sees it: the picture, the windows with their titles, and what lies in the places above. `see` alone stays as it is.
A place that needs the front brings it there itself; nobody has to know which one does.

## The matrix

Rule: **goes** = without asking, **asks** = the owner says yes first, **never**. "word" = by the words on the element, as today. Every row is judged by the one rule (desktop-one-rule-t2081.md); the last
column names its strong proof and the scene that proves the row.

### Hands

| A person | Today | How | Rule | Proof · scene |
|---|---|---|---|---|
| clicks, double, right | yes | | word | · existing |
| clicks three times (a paragraph) | no | count 3 | word | the selection changed · click-three |
| middle click (new tab, close tab) | no | `middle "Link"`: other mouse button | word | new tab or window, target gone · click-middle |
| presses and holds | no | `press "Mic" for 2s`, at most 10 s | word | as press · press-hold |
| clicks with shift, alt, cmd | yes | also ctrl, which counts as a right click | word | · existing |
| drags with a pause at the end (a folder springs open) | no | `drag … --pause 1s`, at most 5 s | as drag | · drag-pause |
| scrolls in four directions | yes | | goes | · existing |
| scrolls to the top, the end, or until something shows | partly | `scroll "List" to top / end / "Name"` | goes | every asked bar · scroll-end, scroll-to |
| scrolls with cmd, ctrl or alt (zooms a map) | no | `--hold` for scroll | goes | picture · scroll-zoom |
| holds a key, repeats a key | no | `key right x5`, `key space for 2s` | as key | as key · key-repeat, key-hold |
| pinches, turns, presses hard | nobody can: macOS has no public event | cmd and + or -, the menu | | told in the help |

### Text

| A person | Today | How | Rule | Proof · scene |
|---|---|---|---|---|
| types, fills a field | yes | | word | · existing |
| marks a word, a phrase, everything | only everything | `select "some words" in "Notes"`: one write of `AXSelectedTextRange`, read back (Peekaboo); where a program ignores it, click before and shift-click after | goes | the marked text is the asked one · text-select |
| puts the caret before or after something | no | `caret after "Regards," in "Notes"` | goes | the caret · text-caret |
| replaces or formats a phrase | no | select, then type or cmd+B | word | the text · text-replace |
| moves and marks by word, line, paragraph | yes with keys | alt, cmd, shift and arrows | goes | the caret or marked text · key-caret |
| types emoji and other alphabets | yes, as Unicode | | goes | · type-unicode |
| copies, cuts, pastes | in front | stays; behind never touches the owner's clipboard | goes | number of the clipboard · existing |

### Controls

| A person | Today | How | Rule | Proof · scene |
|---|---|---|---|---|
| ticks, chooses, opens, closes | yes | | word | · existing |
| picks from a pop-up or combo box | two steps | `pick "Red" from "Colour"` | word | the value is the asked one · pick |
| moves a slider, a stepper, a split bar | no | `set "Volume" to 40%`: AXValue inside its range, else AXIncrement/AXDecrement, else a drag | word | the value · set-slider, set-stepper |
| sets a date, a time, a colour | no | `set "Date" to 2026-12-31`: AXValue, else typing its parts | word | the value · set-date |
| chooses several rows or files | cmd-click only | `pick "a", "c" in "List"`: the container's selected rows first, the row's own `AXSelected` second (agent-desktop) | goes | the rows are selected · rows-many |
| goes through menus and submenus | one level | `menu "File > Export > PDF…"`, any depth | word of the last item | as press · menu-deep |
| sorts by a column, reorders, opens a tab | yes by click and drag | | word | · table-head |
| reaches what is scrolled away | web only | `AXScrollToVisible`, else the area around it moves until it is in view (at most 10 times, checked each time) | | · button-far |

### Windows and programs

| A person | Today | How | Rule | Proof · scene |
|---|---|---|---|---|
| opens a program, goes to it | yes | | goes; never-list | · existing |
| goes to another window of the same program | no | `window "Budget" front` | goes | that window has the keys · win-two |
| moves, sizes, fills the screen, half left or right | no | `window "Budget" move 0,40 / size 900x700 / fill / left half`: AXPosition and AXSize, read back | goes | its frame · win-frame |
| minimises, brings back, full screen, hides | only minimises | `AXMinimized`, `AXFullScreen`, hide | goes | · win-small |
| closes a window | yes | its close button | goes; a question of the program about unsaved work is read out, not answered | window gone · win-close |
| quits a program | by the menu | cmd+Q | asks, as today | program gone |
| goes to another space, Mission Control, shows the desktop | no | macOS's own keys: ctrl+arrows, ctrl+up, fn+F11 | goes | other windows · by hand only |
| works on a second display | reads it | the same places, on any display | | · by hand only |

### Around the windows

| A person | Today | How | Rule | Proof · scene |
|---|---|---|---|---|
| clicks a program's icon at the top right | no | `AXExtrasMenuBar` of the program | word | new window of it · status-menu |
| opens Control Centre; sound, light, play and pause | no | the same | goes | value · by hand only |
| switches Wi-Fi, Bluetooth, AirDrop, focus, sharing there | no | the same | asks | value |
| uses the Dock: opens, right click, drops a file on a program | no | the Dock's own elements | opens: goes; "Quit", Trash: asks; a file on a program: as "opens a file" | program in front · by hand only |
| uses icons on the desktop | no | Finder's desktop elements | as in Finder | · by hand only |
| reads and answers a notification | no | its banner's elements and their own actions | word; macOS's permission questions: never | banner gone · by hand only |
| looks for something with Spotlight | no | cmd+space, its field is a place while it is open | typing goes, Enter asks unless it opens a program or shows a folder | program in front · by hand only |

### Between programs

| A person | Today | How | Rule | Proof · scene |
|---|---|---|---|---|
| drags text, a picture or a file to another window or program | no | both ends may name a place; both windows are laid free first | inside Finder: goes; onto the Trash: asks; into a browser, a mail or chat program or one we don't know: asks, because it can send | piece there or gone · drag-across |
| opens a file by the Open panel | no | `file "/path/to/foto.png"`: cmd+shift+G, the full path, look that it is chosen, then the panel's own button (Peekaboo) | local program: goes; browser, mail, chat: asks | panel gone · panel-open |
| saves under a name in a folder | no | the same with the name's field | goes; replacing an existing file asks | the file is there · panel-save |
| reads a long text to its end | first 160 elements | `see --all` goes through the scrolled parts; `read "Article"` gives the text of one element whole | goes; password fields never | |

### His alone, and why

Passwords and Touch ID, the login screen, macOS's questions about permissions, turning this feature on or its Stop off. A tool that can do these can also do them against him.

## What the new things may not change

- The rule for results, the brake (his hand always wins), the never-list and the protected programs stay exactly as they are.
- macOS's own keys: cmd+space, cmd+tab, cmd+\`, ctrl+arrows, ctrl+up and fn+F11 go. Lock screen, log out, force quit and screenshots to a file ask.
- What cannot be judged, asks. A place that cannot be read is said to be unreadable, never empty.
- Every press of a button or a key that stays down is written down before it goes out and is let go on Stop, on a crash and at the longest time (`held.json` does this for the mouse button today).

## Proof, in two layers

1. **Sweep.** Every row with a scene name gets that scene in `native/desktop/sweep/scenes.json`, in all kits where the control exists, and a **dead twin** where a false "done" is thinkable: a slider that springs
   back, a field that ignores the marked text, a window that cannot be sized. Three full runs without one false report.
2. **Everyday tasks.** 25 tasks of the kind of macOSWorld and MacAgentBench (docs/research/desktop-human-actions-t2081.md, table c) on the real programs of this Mac, in a folder of their own, without his data,
   each with a check that does not ask the engine (a file on disk, the document's own content). They are done by the model he would use (Sonnet), which has only this tool. Every failure is either a gap in
   this list or a bug. The best tools of today reach 39 % with a plain loop; the point of our number is to find what is still missing, and it is told to him as measured.

| | Everyday task | Shows |
|---|---|---|
| 1–5 | write a letter in TextEdit, mark one phrase and make it bold, replace a name, put a line in the middle, save as PDF under a name | text, menus, save panel |
| 6–10 | make a folder, rename files, choose three and move them, sort by date, compress and open the archive | Finder, several rows, drag |
| 11–14 | open a picture, turn and crop it, export it smaller, drag it into a letter | Preview, drag across |
| 15–18 | fill a form on a web page, choose a date, upload a file (asks), find a word on a long page | browser, panel, long content |
| 19–21 | two windows side by side, copy figures from one to the other, bring back a minimised one | windows |
| 22–23 | an alarm and a timer in Clock, add up a list in Calculator | small programs |
| 24–25 | open a program from the Dock, read a menu-bar icon's menu | around the windows |

## Order of the work

Each piece is built, swept and committed on its own; nothing is released in between.

| | Piece | Why in this place |
|---|---|---|
| 1 | Controls and text of one window: rows and several rows, far buttons, slider, stepper, date, pick, menu path, select, caret; with the open decisions below | most tasks fail here |
| 2 | Hands: three clicks, middle, hold, repeat, ctrl, modifiers for scroll, pause of a drag | small, self-contained |
| 3 | The place: windows by title, moving and sizing them; then menu bar, Dock, desktop, notifications, Spotlight; `see --screen` | the one structural change |
| 4 | Between programs: drag, Open and Save panels, long text | needs 3 |
| 5 | Everyday tasks, and what they find | needs all |

### Decided for piece 1 (from the sweep of 29 Dec)

- A row behind without AXPress: the container's AXSelectedRows, AXSelectedChildren or AXSelectedCells first (up to 6 levels up), else `AXSelected` on the row. One write; the judge says what came of it.
- `bar()` in `BehindEngine.swift` compares with the longest single child, which is wrong for many short lines: the full extent of the children counts.
- A closed `<details>` or a group whose only pressable part is inside: press that part, or set `AXExpanded`.
- A native control wholly covered, in a window behind: macOS does not say that it is covered. It may be pressed; this stays a known limit, and the scene expects done or not sure there, failed in a web page and in front.
