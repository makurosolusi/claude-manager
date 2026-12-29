# Icons that move (T-2346)

The owner, 30 Dec 2026: "https://lucide-animated.com/ aku ingin mengganti icon di project ini dngan library itu, agar icon lebih interaktif dan tidak pasif, coba cek apakah bisa diterapkan dan aman?"

## What was checked

Source: github.com/pqoqubbw/icons (MIT, 8,465 stars, last push 14 Dec 2026, not archived). Read whole, 469 icons.

| Question | Answer |
| --- | --- |
| Safe? | Yes. No network call, no `eval`, no storage, no access to `document` or `window`, no outside address but the SVG namespace. Needs `react` and `motion` (MIT, no install script). |
| Same look? | Yes, the drawings are Lucide's, which the dashboard already uses. |
| Covers us? | About half: 126 of our 350 icons, 1,307 of 2,358 places. Missing among others: TriangleAlert (120 places), CircleAlert, Ellipsis, Pencil, Info, Globe. |
| Moves when? | Only while the pointer is on the picture itself, not on its button. |
| "Reduce motion"? | Ignored by every icon. |
| Weight? | 58 KB (gzip) for the animation package, plus script work per icon; four icons are 2.6 KB today. |
| Layout? | Each icon sits in an extra `<div>`: wrong inside a sentence, and it breaks sizes set on the `svg`. |

## The way

Keep `lucide-react` and every one of the 668 import places. Give the drawings the library's movements in **one stylesheet**, `src/web/icons.motion.css`. `lucide-react` puts the icon's name on the `svg` (`lucide lucide-trash`, aliases too) and its parts always come in the same order, so a rule can move one part: the lid of the bin, the arrow of the download, the hands of the clock. `src/web/act.css` already moves the state pictures this way.

Nothing is imported, nothing runs in script, no icon place changes, and an icon added later moves without anyone thinking of it.

### When an icon moves

- The pointer comes onto the **control** that holds it (button, link, menu row, tab, switch, option), the control gets keyboard focus, or it is pressed (touch).
- An icon that stands alone moves when the pointer is on the icon itself.
- Once per visit, at most 0.6 s. Never by itself, never in a loop. Work that is going on keeps its own turning pictures.
- A control inside a hovered row moves only its own icons when it is the one touched; the row's icons don't make the buttons in it move.
- A disabled control keeps still. "Reduce motion" keeps everything still.

### How

One inherited custom property says whether the nearest control is touched. It holds `none` at rest and nothing when touched, so the fallback in `var()` is the movement:

```css
@media (prefers-reduced-motion: no-preference) {
  :root, <controls> { --icon-still: none; }
  <controls>:is(:hover, :focus-visible, :active):not(:disabled, [aria-disabled="true"]) { --icon-still: initial; }

  svg.lucide > * { transform-box: view-box; transform-origin: center; }
  /* a pose: goes there and comes back */
  .lucide-copy > rect { transform: var(--icon-still, translate(-2px, -2px)); transition: transform 200ms ease-out; }
  /* a gesture: plays once and ends where it began */
  .lucide-bell > * { transform-origin: 12px 3px; animation: var(--icon-still, icon-ring 500ms ease-in-out); }
}
```

- Hover rules stand inside `@media (hover: hover)`, so a tap on a phone doesn't leave an icon posed.
- Only parts of the `svg` are moved, never the `svg` itself: `animate-spin`, `rotate-90` and sizes on it stay as they are, and a turned chevron still nudges the way it points.
- Only `transform`, `opacity` and `stroke-dashoffset`. No `filter`, no `will-change`.
- Leaving in the middle of a gesture must not jump visibly.

### The movements

| Family | Icons | Movement (24-unit drawing) |
| --- | --- | --- |
| nudge | arrows, chevrons, Send, ExternalLink, Undo2, LogOut | 2 units the way they point, and back; Send flies up right |
| turn | RefreshCw, RotateCcw, RotateCw, Settings, Plus, History | RefreshCw 60°, Settings 60°, Plus 90°, the History hand turns |
| draw | Check, CircleCheck, ShieldCheck, ClipboardCheck, ListChecks, X, CheckCheck | the tick or cross draws itself; the frame keeps still |
| ring | Bell, BellRing, AlarmClock, TriangleAlert, CircleAlert, ShieldAlert, OctagonX | bell swings from its top; the exclamation mark hops once, the frame keeps still |
| lift | Trash2 (lid tips), Archive, Lock (shackle), Unlock, Inbox, Pin, FolderOpen, Gift | one part lifts 1.5 units |
| drop | Download, Upload, ArrowDownToLine, Save | the arrow moves 2 units, the tray keeps still |
| part | Copy, Maximize2, Minimize2, Columns3, PanelLeft… | the parts move apart or together 1.5 units |
| blink | Eye, EyeOff, Bot, Glasses | eyes close and open once |
| clock | Clock, Timer, Hourglass, CalendarClock | the hand goes round; the glass turns over |
| wave | Mic, Volume2, Radio, Wifi, WifiOff, AudioLines, Activity | waves come one after the other; Activity draws its line |
| write | Pencil, PenLine, NotebookPen, SquarePen | the pen wiggles as in writing |
| tick over | List, ListTodo, FileText, ScrollText, MessageSquare, Ellipsis | lines or dots come one after the other |
| shine | Sparkles, Star, Sun, Zap, Coins, Crown | the big one swells 8 %, the small ones twinkle |
| pop | **everything not named** | the whole drawing swells 10 % and settles |

Where the library has the icon, its own movement leads; the endless and the strong ones (Brain, Settings 180°, Send with a trail) are made one short gesture.

## Steps

1. The technique and the families above, `pop` for the rest, a page of all our icons for looking at (scratch, not in the product), a recording; look at it, `critic`.
2. Install, show Malik, take his word on more or less movement.
3. Icons that still look dull under `pop` get their own movement.

## Tests

- Every `.lucide-<name>` in the sheet is an icon of the installed `lucide-react` (name or alias), and every part it points at exists in that icon's drawing: an update of the package can't silently break a movement.
- Every movement stands inside "no preference for reduced motion"; none repeats for ever; none is longer than 600 ms; none touches the `svg` itself.
- The sheet stays under 32 KB, unpacked.

## Credit

The movements follow lucide-animated, MIT, © pqoqubbw: named in the header of the sheet, with its licence text, and in the README's licence line.

## Risks

- Safari: parts must turn around the drawing's middle (`transform-box: view-box`); look at it in Safari's engine, not only in Chrome.
- A row with many icons moves many at once: look at the busiest rows (task rows, manager rows, the side bar) before calling it done.
- `transition` on parts could slow long lists: measure hover and scroll on the longest list before and after.
