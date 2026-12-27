# People faces for agents (T-1931)

Approved by the owner on 2026-12-27: every agent is a small coloured person whose hat, clothes and tool tell the job, and who moves according to what the agent does. The approved drawings and movement are in the proposal file `people.ts` (the brief names its path); pictures `t1931-all.png`, `t1931-states.png` in `~/.claude-manager/screenshots`.

## What the owner sees

- 14 people: the 13 preset roles and one for agents he made himself (a badge with the agent's first letter).
- An agent he made himself gets a face by its name, always the same one: a word of a trade in the name ("internet-data-researcher", "penulis-blog") → that trade's person on another background colour; no such word → the person with the letter badge, with hair, skin, shirt and background picked from the name, so two agents never look like twins. A face he chose always wins.
- 40 px and up: head, hat, body, the tool in the hands, and an emblem in the top right corner.
- 24 to 39 px: head and hat, and one bold job sign on a white disc in the lower right corner.
- Under 24 px: head and hat only (his own agents keep the letter).
- The tile is a soft square (corner radius about 26 %), never a circle: a circle cuts off the sign and the tool.
- Idle stands still. Nothing moves for those who asked for reduced motion.

| State | 40 px and up | 24 to 39 px | under 24 px |
|---|---|---|---|
| idle, no act | tool and emblem, still | job sign, still | head only |
| working, only "thinking" or "using a tool" known | tool moves; that picture on a disc instead of the emblem, blue ring | thinking: three dots on the disc; using a tool: job sign moves, blue ring turns | activity badge |
| working, the activity is known (reading, writing, running, searching…) | tool moves; the activity's picture on a disc instead of the emblem (top right), blue ring: the tool in the hands is never covered | the activity's picture on the disc instead of the job sign, blue ring | activity badge |
| waiting for the owner | amber disc "?" instead of the emblem, head tilts | amber "?" instead of the sign | activity badge |
| done | green check instead, smile, one hop | green check | activity badge |
| failed | red "!" instead, unhappy mouth | red "!" | activity badge |
| waiting for helpers, paused, asleep | the existing picture on a disc instead of the emblem; paused and asleep stay dimmed | same, instead of the sign | activity badge |

There is one mark on a face at a time in a corner, never two on top of each other.
From 40 px every mark stands in the same corner, the top right one, so the eye always looks there.

Faces in a row (a team's stack) stand side by side with a small gap: overlapping cut them into pieces nobody could recognise.

## How it reaches the faces

`ActFace` (components/act.mark.tsx) already wraps the faces that show an activity. It passes the state down through a React context that the kit exports, so the callers stay as they are. A face outside `ActFace` is idle. Movement is driven by the state on the face's own `svg`.

## Saved faces and colours

- Every saved `bot:<id>:<colour>` keeps working; ids, colours and labels do not change.
- The colour paints the tile: the role's own colour (or none) gives the approved tile, any other colour gives a soft tint of it. An agent he made himself gets its present hue the same way.
- The 20 other faces (sprout, king, wizard…) are people too: a hat of their own and one held thing, which is also their sign; no emblem.

## The product's own logo

The robot stays the logo: sidebar, drawer, browser tab, phone icon, native app icon. It must not change by a single byte in the favicon and the app icon.

## Night

While the owner sleeps the faces close their eyes and show "Zz" as the robots do today (sleep.theme.css); working ones keep their eyes open.

## Steps

1. The kit: the 14 people, states, sizes, the logo robot on its own, activity badge, tests.
2. The 20 other faces as people, the robot drawings no longer needed are removed.
3. Screens in the real app at three widths, critic, install on the owner's machine.
