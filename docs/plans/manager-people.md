# Managers are people (T-1951)

The owner's order, 2026-12-27: managers no longer look and sound like animals. Each is a neatly dressed, faceless person in a round disc with a common Indonesian name; many of the women wear a hijab; and the face moves to show that it works, waits, is done and so on. The drawings are his approved reference turned into 100 people: `managers.ts` (drawing, states, CSS) and `names.ts` (100 names, each with one look); the brief names the folder. Pictures: `t1951-names.png`, `t1951-states.png`, `t1951-motion.mp4` in `~/.claude-manager/screenshots`.

## What the owner sees

- 50 men and 50 women in turn, 35 women with a hijab. One name, one look, everywhere in the app and on every linked device.
- A manager is a circle, an agent is a soft square (people-faces.md), so the two are told apart at any size.
- A new manager gets a name of the list that no other manager on the device has.
- Managers with an automatic animal name become people once, by themselves. The old name keeps working for calling and in `@` mentions. The manager's details say "Formerly Parrot".
- A name the owner chose stays. Its face becomes a person: the one of that name when the list has it, else a fixed one chosen from its id.

| State | 40 px and up | under 40 px |
|---|---|---|
| ready | still, full disc | same |
| working | the head looks about, laptop with a blinking light, blue ring turns | head, blue ring |
| waiting for the owner | the head tilts, a raised hand waves, amber ring breathes | head, amber ring |
| done | nods twice, green ring | same |
| failed | head down, red ring | same |
| asleep, paused | head down, slow breath, dimmed | same |

With a ring the disc is drawn at 84 %, so there is a gap between the two. Nothing moves for those who asked for reduced motion; the ring and the pose stay, so the state can still be read. The state is never colour alone: the pose differs and the accessible name says it in words ("Lena, working").

## The state comes from what the app knows

`ActFace` hands the activity down through `FaceStateContext` (T-1931). The manager's face reads the same context. Outside it a face is still. A place that already shows the state in another way (a badge, a coloured dot, words with a mark) shows it once: the ring replaces the dot, it does not stand beside it.

## Data

- `src/host/manager.people.ts`: `PEOPLE: readonly string[]`, the 100 names in the fixed order; `personOf(id)`. No drawing here: the host does not need it.
- The looks are in the web part, keyed by the same names; a test holds the two lists equal.
- The record keeps its field `animal` (it is on disk and goes to linked devices); its value is now also a person's name. An animal id still draws its animal: a linked computer with an older version, or a device set to animal names.
- `nameStyle` gets the value `people`, the new default. `en` and `id` (animals) stay: that is the way back. Terminal names stay English fruit with `people`.
- An older linked device that gets an unknown id draws no face, only the name, as it does today for unknown ids.

## The one-time move

At host start, with `nameStyle` `people`, after the English move: every record whose call name is automatic and from an animal pool gets a person's name (first free one from its id), the old name goes to `aliases`, `animal` becomes the new name. Records with the owner's own name get only a new `animal`. Oldest first; a second run changes nothing. A failure is logged and the host starts anyway.

If someone chose `en` or `id` himself, nothing moves until he changes the setting.

## The faces in the app

**One place draws.** `src/web/components/manager.avatar.tsx` stays the only component that turns the record's `animal` id into a face; its callers do not learn what the id is. A person id draws the person, an animal id the animal, an unknown id nothing (the callers have their fallback). `animalOf` becomes `hasFace(id)` for the callers that only ask whether there is a face. The drawing lives in `src/web/managers/`: `manager.looks.ts` (100 looks), `manager.drawing.ts` (parts, props, ring; pure, constants only), `manager.face.tsx` (the component) and `manager.face.css`.

**The component** draws a round svg marked `data-m="<state>"`. Clip ids come from `useId`, so two of the same person on a page never share one. Its accessible name is the call name, and with a state "Lena, working" (Indonesian "Lena, bekerja"); inside a parent that already says the state it stays the call name.

**From the activity to the face** (inside `ActFace`): the context gets an optional `rest`, true for paused and asleep.

| Activity | Pose and ring | Disc at the lower right |
|---|---|---|
| think | working | three dots, from 28 px up |
| tool | working | none |
| write, run, read, look, web, plan, send, brain, speak, hear, save | working | the activity's picture, from 28 px up |
| you | waiting | none |
| done, failed | done, failed | none |
| helpers | still: the helpers work, not the manager; amber is only for the owner | the hourglass, from 28 px up |
| paused, asleep | head down and dimmed to 0.75, once (the 0.55 of act.css does not come on top) | none |

A manager whose own face is not known (the top bar, an empty page, Central before it first ran) is drawn as the house person, `HOUSE_LOOK`; no name has that look.

Under 28 px a manager shows the ring and the moving head only: a second sign would cover the face.

**Said once.** Where a manager's face stands in a row with its state, the face carries it and the small mark right beside the words goes; the words keep their colour. A mark that is a column of its own (the lead of a sidebar row) stays.

| Place | Size | State |
|---|---|---|
| sidebar and board rows (`WhoMark`, `RowMeta`, `StateWords`) | 20 px | the row's mark: working, waiting, failed, done; none when at rest |
| Needs you: the question's head, the row's face | 20 px | waiting |
| speaker of a reply, team rows, dock | as now | `ActFace` |
| rows that show a manager by its call name with the role's agent face (`BotIdentity … manager`: Managers page and profile, Machine processes) | as now | the manager's own face, through `ActFace`; the role's agent face only when it has none |
| inbox, message popup, chat bubbles, browser history, linked computers, presence menu | as now; 14 and 16 px become 20 | the state when the page has it, else still |

**System notifications** draw the emoji on a canvas today. A person is drawn from the same svg, still, as a 128 px PNG; when that fails the notification comes without a picture, never late or not at all.

**Details.** Where the manager's details are shown: "Formerly Parrot", from the newest former name, when there is one.

**Cost.** The first load stays under its limit (test/web.budget.test.ts) without raising it.

## Steps

1. Names and the move (host, settings, docs).
2. Faces and movement (web), after the agent faces are merged.
3. Screens in the real app at three widths, critic, install on the owner's machine.
