# One rule for the result of every step (T-2081)

**Replaced on 1 Jan 2027** by step 2 of docs/plans/desktop-one-road-t2740.md: a step is done once it went out, only values are read back, and the
agent judges by the look at the end of its list. Kept as the record of what was tried.

Why: docs/plans/desktop-root-cause-t2081.md. Measured by the sweep described there. Design of 29 Dec 2026; the idea is agent-desktop's (Apache-2.0), read in its source, written anew
for our engine. `N/` = `native/desktop/`.

## The rule

A step is judged once, in one place, by what is different after it. What the program answers only tells whether the step may have gone out.

```swift
// N/Judge.swift, Foundation and CoreGraphics only: tested without macOS.
enum Want { case press, mark, menu, drag, hover, key, copy, fill(String), type(String), scroll }
enum Verdict: Equatable { case done(Proof), sent, other, failed }
func judge(_ want: Want, _ before: Witness, _ after: Witness, left: Bool, proven: (Weak) -> Bool) -> Verdict
```

- **done**: a change was seen that this kind of step explains. `Proof` names it.
- **sent**: it went out, and nothing of that kind was seen. In words: `sent; nothing changed that can be seen`. Never "failed", and never sent again.
- **other**: the field shows another text than the one that was to be written.
- **failed**: it provably never left. After the call that is only `left == false`, and `left` is false only for `.invalidUIElement` (-25202: the target was gone before). No other error number
  reaches the rule. A step from behind of which a part went out before that is not `failed`: what was asked for proves it, anything else is `sent` or `other`.
  Only a key pressed several times is refused then, with the number of presses that went out. Refusals before the call (switched off, covered, action not offered, no permission) stay as they are.
- A field of a witness that could not be read is nil, and nil is never a change. That also goes for who has the keys: "nobody" is only what the program says, not what it failed to say.
- What ends the look after a step does not undo the step: his hand on the mouse, or the end of the step's time, give `sent`. Only Stop stays a refusal, and says that the step may have happened.

## The witness

| Field | Read by | Already read in |
|---|---|---|
| window there, its size and title, ids of the program's windows | `windows()`: one macOS call, works while the program hangs (`N/Tree.swift:141`) | `Front` (`N/Tree.swift:215`) |
| target there, name, frame | `Element` | `still` (`N/Eyes.swift:343`) |
| state: on/off, selected (also of its row), open/closed | `Element.on`, AXSelected, AXExpanded | `on` in the probe (`N/Eyes.swift:308`) |
| text of the field, or its number of characters; for `key` also the caret, for `mark` only that, of the field the target is or lies in | AXValue, AXNumberOfCharacters, AXSelectedTextRange | `shown()` (`N/Eyes.swift:381`) |
| who has the keys, and whether that is a field | `keys(front)` | `still` (`N/Eyes.swift:332`) |
| place of the scroll bar | `bar`, `place` | `N/BehindEngine.swift:295,323` |
| number of the clipboard's changes, never its content; only for `copy` | `NSPasteboard.general.changeCount` | new |
| picture: the small picture (window width / 4 px wide, 160 to 400) in squares of 4×4 px, kept as pixels in memory only; for press (not on a field behind), key, hover, drag, draw and a web page scrolled in front | `glance` (`N/Capture.swift:98`) | `settle` |

Texts are compared in memory only; nothing but the name of the proof leaves the helper. The check for password fields stays where it is. The picture is taken beside the other reads, so
that the step does not wait for it.

## What proves a step

| Step | Strong: enough alone | Weak counts |
|---|---|---|
| press, menu item | window gone; target gone; new window of the program; its state changed; the keys arrived in a field | yes, but not on a check box or radio button, whose state can be read |
| mark: a click twice or more, or with Shift held | window gone; target gone; new window of the program; its state changed; another text is marked in the field; a field that opened in the target, which was none, has the keys. Keys that only come along with the click prove nothing: a dead field takes them too | as press |
| press on a field in a window behind | window gone; target gone; new window of the program; the field itself has the keys, also when it had them before | no: another field with the keys or a redraw does not tell that this one got them |
| right click, menu | new window of the program | no |
| fill | the field shows the text, and still does 250 ms later (see "What has to be reached"); another text is `other` | no |
| type | the text changed and holds what was typed once more than before, or nothing else, or its length grew by as much | no |
| key | as press; or the text or the caret of the field with the keys changed; or the keys moved to another element | yes |
| copy, cut | the clipboard's number changed | no |
| scroll | every bar that was asked to move has moved | only the picture of a web page in front |
| hover | new window of the program | yes |
| drag | the piece is gone or somewhere else | yes |
| draw | none | only the picture, and here also over the canvas itself |

Typed text that holds a Tab or a line break ends as a key does, so it is judged as `key`.

**Weak** = the picture, the title, the size, the target's own name. They count only where that part of the window was *proven still*, because a clock beside a button is no proof:

- A small ledger per window keeps the looks that happen anyway (`see`, `front`, `settle`, before and after a step): tiles, title, size, name.
- What no eye sees is no change: a square differs only when a pixel in it is off by more than 4 of 255 in a colour, since macOS tints whole windows by 1 by itself. It is compared with the first look since
  which it stands, not with the look before, so a slow fade adds up. `settle` and the looking on compare the same way.
- Proven still = watched for 1.1 s without a change: the looks are at most 0.45 s apart. Two equal looks with a longer gap between them say nothing, since a dot that blinks once a second is caught twice
  in the same state every other time (found in the review of 29 Dec). A longer gap takes nothing back: the 1.1 s begin again with the look after it. Steps in between do not matter. Once proven it stays so, however long nobody looks, until a change comes by itself.
- So that nobody waits for that, the helper goes on looking by itself after every `see` and after every step: the small picture and the window list every 150 ms, beside its work, until nothing has changed
  for 1.2 s or 3 s are over, and at once no more when the next work comes, on Stop, and when it is switched off. A model thinks for seconds in between, so the proof is nearly always there already.
- A step does not take the proof away. The first change of a part after a step, seen while that step is being looked at (0.4 s), is taken as its effect, and the part stays proven. Every other change came
  by itself and takes the proof away. So a list that writes into the same place with each step (a calculator) does not wait 1.1 s each time.
- Not proven yet (a list that starts without a look): only then, and only when a weak change is all there is, the step goes on looking. A part that changed within the 0.4 s, however often (a fade), and then stands for 1.1 s is done.
- Squares over the target and over the field with the keys never count: press flash, focus ring, caret. For `mark` neither do those over whatever else lost or got the keys, unless it holds the target. The target's own name uses the proof of the tiles under it.
- If the pointer of the owner moved inside that window, or the active program changed, the picture counts as unread.

**The look after**: at once, then every 40 ms for at most 400 ms, and it ends with the first proof. After the first late answer of the program it reads only what macOS itself answers. A press, a
key or a choice that has changed nothing at all by then is looked at until 1.1 s after the step, every 40 ms, but only for a window that comes or closes. A press that hangs the program is answered
after about 2.1 s at most, as `sent`. On a slow Mac, where one look takes longer than that time, there are three looks; what the third shows first came too late to be told from what happens by itself, and
only a window that comes or closes, or a state or the text of a fill that the step names, still counts there.

A window of the step counts as closed only when macOS lists it nowhere any more, or has no desktop for it and its program names it no more, or lists it on a desktop that is shown now while it is not drawn, its program names it no more and macOS knows its element no more (AppKit takes an
Open window off the screen and may hold on to it: such a window keeps its desktop), or when what was pressed is gone with it. From behind it is also closed when neither it
nor what was pressed answers any more, though macOS lists it still: that can be the owner's doing. What goes away inside a window that lives proves the step, also beside his moving hand. One that is only away,
since the owner went to another desktop or hid or minimised the program, says nothing, and neither do the windows that are on the screen instead. No answer of macOS says nothing either. A help tag is no new
window: it comes up under a pointer that only rests.

## What has to be reached

Some steps wait for a state instead of a change: a window moved to its place, a choice shown, a list at its end. `Reach` in `Judge.swift` is their one rule.
A program can show the wanted state for a moment and put the old one back, or take it late. So the wanted state counts once it is seen on two looks 250 ms
apart (`reachNs`) with nothing else between them. Another state that stands as long is `other`. The old state never counts as another, however long it
stands: after 2 s (`reachMostNs`) it is `sent`.

The text of a fill is such a state too: a program can take six characters and cut them to three one moment later. What the field held before is not read, so
another text is `other` once the 0.4 s are over. A field that is gone or gives no text at the second look is `sent`.

A form waits once, not once per field. In a list, a fill that is followed by another fill is told `text-once` after its first look, and the helper keeps it. Before
the first step that is no fill, and before the list is answered, whatever ends it, the server asks for the second look at all of them. A field that shows another
text by then stops the list at its own line, so the click that would send the form does not go out; the fields after it are told as they are. When the same field
is filled again in one row, the helper takes its second look before the new text goes in. A field that another field of the same form changes is told as cut too.

## In front

Events have no answer, so `left` is always true. Before: right after the pointer arrived (`N/main.swift:314`); for key and type at the first `still`; for hover before the pointer moves. After: when
`perform` returns. Target: the judged element; for drag the piece; for type and key the element with the keys.

## What goes away

- the exception for -25205 with `goneNs` and `look` (`N/BehindEngine.swift:8-9,141-147`)
- `stays`, `unknown` and the wait for the bar after sending (`:271-272,287-290`)
- the own comparison of `type` (`:333,336-337`)
- the read-backs of a filled field: behind `N/main.swift:224,231-234`, in front `N/Input.swift:200-202`
- the server's own judgement (`src/server/desktop.broker.ts:803`), except for a helper that is older than this rule

`confirmed` stays only for preparing parts (focus, selection), where nothing of the step itself has gone out yet. If it turns out during the work that a program or an error number needs a
line of its own, the work stops and the rule is thought over; no exception is added.

## On the wire

The helper's answer to `act` gains `outcome` ("done", "sent", "other") and `proof` (a name such as "target-gone"). `confirmed`, `same` and `typed` stay for an older server. A server that gets no `outcome` reads
them as today, since a remote machine may lag. `failed` is a refusal without `began`. Steps in front can carry the note "sent; …" too.

A fill with `later` (how many fields wait already) may be answered with the proof `text-once`; `settle` with `fills: true` then answers `fills`, one of "done",
"other" and "sent" for each of them in order, and never a text. An older helper knows no `later` and an older server sends none: then each fill waits by itself, or has one look as before.

## Known limits, told and not hidden

- A clock that ticks slower than every 1.1 s, and was not seen to tick before, can pass for an effect. So can what happens by itself while the target is looked at once more right before the step. The same goes for a late effect of the step before, a list that renews itself in that moment, and
  a card that lights up under the pointer beside a dead button. Nor can the rule tell a watch that the step before has just started from the effect of a dead button pressed within the next second.
- A page of a Chrome-like program that is wholly covered may not repaint: `sent`.
- A press that only shows its effect after more than 0.4 s is `sent` (button-late), unless the effect is a window that comes or closes within 1.1 s.
- A window of the same program that comes by itself within 1.1 s after a dead press is told as done: nothing says which of the two brought it. While the owner's
  own hand moves beside a step from behind, no window that comes or closes is a proof, so such a step is `sent`.
- On a slow Mac a part that changes by itself between the step and the end of the second look (up to about 1 s) can pass for its effect.
- A second or third click that marks what was marked already, or marks text that lies in no field, is `sent`: nothing else is marked after it, and the squares over the target tell nothing.
- A scroll of a web page to an edge is told by the last thing at that edge, in front as from behind: in view is done, in view before the step is "already there". The bar of the page tells it only when there is no such thing.
- A press that itself hides or minimises the window is `sent`: the owner could have done the same in that moment.

## The work

| | What | Files | Check |
|---|---|---|---|
| 1 | The judge and the ledger, pure | `N/Judge.swift`, `N/trial/JudgeTrial.swift`, `test/desktop.judge.test.ts` (new) | `bun test test/desktop.judge.test.ts` |
| 2 | Reading the witnesses, using the judge in front and behind, removing the exceptions; after 1 | `N/Witness.swift` (new), `N/{BehindEngine,Behind,Eyes,Input,Capture,main}.swift`, `N/trial/{EngineTrial,Trial}.swift`, `test/desktop.helper.test.ts` | `bun run build:desktop && bun test test/desktop.helper.test.ts` |
| 3 | The server reads `outcome` | `src/server/desktop.broker.ts`, `src/server/desktop.step.ts`, `test/desktop.runs.test.ts` | `bun test test/desktop.runs.test.ts` |

Nothing of it is installed before the sweep has run on the engine that is installed now. Undo: put back the change of 2 and build; the server falls back by itself.
