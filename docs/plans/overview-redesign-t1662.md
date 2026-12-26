# Overview column redesign (T-1662)

Why: the owner sent the long Overview column as his main example of a passive, unattractive screen: twelve equal boxes, what needs him drowns. Designed 2026-12-26; decisions of the manager below win over the plan text.

## Decisions on the plan
- Order: blocks first, tiles after them, each group in his saved order (blocks and tiles mixed would leave holes in the grid). Moving a card moves it past the next card of its own weight.
- "Needs you" is always the first block when something waits, unless he moved it himself.
- What the user must do: nothing. No setting, no migration, nothing hidden.

## 1. Design
One headline judges in words. Below it is one grid in **his saved order**, where a card's weight follows its news.
- **Block** (full width, open): Video, Needs you, Since you left, Working now, My work, while each has `content && !still`.
- **Tile** (title + one live fact, opens in place): everything else, and a block without news. Two columns from 19rem of content, else one.
- Needs you at zero is not drawn, as today; the headline says it.

```
SOMETHING WAITS, TWO WORK
Overview                     1 new  [=]
(!) 1 thing waits for you, 2 at work
+-------------------------------------+
| Waiting for you  1               ...|
| Publish 2.4?          [Yes]  [No]   |
+-------------------------------------+
| Working now  2                   ...|
| Ana  fixing login             4 min |
| Budi tests                    1 min |
| [browser picture] shop.test         |
+-------------------------------------+
| My work                          ...|
| [My requests 2] [Team tasks 5]      |
| Login page   ####----  3 of 6       |
+-----------------+-------------------+
| Coming up       | People            |
| Tomorrow 09:00  | 2 unread          |
+-----------------+-------------------+
| Browser  2      | Results  4        |
| 2 open          | report.html       |
+-----------------+-------------------+

ALL CALM                 FIRST USE
(ok) All calm,           Nothing here yet
nothing needs you        Write a message; what
[Since    |Working ]     happens shows here.
[4 done   |7 free  ]     [Working |My work ]
[My work  |Coming  ]     [7 free  |Empty   ]
[...tiles          ]     [...tiles         ]
```

**Headline words** (`role="status"`, icon + words, fixed slot)

| State | English | Indonesian |
|---|---|---|
| Waits + work | 1 thing waits for you, 3 at work | 1 hal menunggu Anda, 3 bekerja |
| Waits | 2 things wait for you | 2 hal menunggu Anda |
| Work | 3 at work, nothing needs you | 3 bekerja, tidak ada yang perlu Anda |
| Calm | All calm, nothing needs you | Semua tenang, tidak ada yang perlu Anda |
| First use | Nothing here yet | Belum ada apa-apa |
| Loading | Checking… | Memeriksa… |
| Unknown | Couldn't check what waits for you | Tidak bisa memeriksa apa yang menunggu Anda |
| Server gone | today's `ServerGone`, in this slot | same |
| Read-only | same verdict; if something waits, add "You can look here, not answer." | "Di sini hanya bisa melihat." |

- Waits = `max(needs.count, now.waiting)`, so one question is never counted twice.
- "Nothing needs you" and "calm" need `allClear` (`src/web/lib/needs.store.ts:28`). If work runs but that is unknown, say only "3 at work".
- If he hid Needs you, the headline still counts it and links to the Needs you page.

**Controls:** one "⋯" per card with Expand (docked only, same cards as today), Move up, Move down and the card's own action. Blocks also show search and grip on hover or focus. Touch always shows them.

**Motion:** an opened tile spans the row and glides there (`flyFrom`); a new block fades in. Nothing else moves.

## 2. Per widget (`src/web/components/`)

| Widget | Becomes | Live fact | Action | File |
|---|---|---|---|---|
| Video | block | as today | as today | unchanged |
| Needs you | block, or absent | count | answer in place | `needs.list.tsx` |
| Since you left | open block while unseen (it marks itself seen only on screen), else tile | "4 finished · 1 stuck" | open | unchanged |
| Working now | block, or tile when idle | who, on what, how long; "7 free" | open worker | `workspace.dock.now.tsx` |
| Tasks + My requests | one block "My work" / "Pekerjaan saya", two tabs | "3 of 6" + bar | open, ask, search | new `workspace.dock.mine.tsx` |
| Coming up | tile | next one; empty: "Nothing planned" / "Belum ada rencana" | add reminder | `workspace.dock.coming.tsx` |
| People | tile | "1 waits for you · 2 unread" | open | unchanged |
| Browser | tile; this chat's picture also in Working now | "2 open" | watch | `workspace.dock.browser.tsx` |
| Results | tile | newest file name, else picture count | open | `workspace.dock.images.tsx` |
| Notes, Telegram | tile | today's `meta` | open | unchanged |
| Learning | tile | "12 learned"; empty: "Fills in as you work" / "Terisi saat Anda bekerja" | open | `workspace.dock.learning.tsx` |

Tabs, not one list: Tasks already leaves out his own requests (`workspace.dock.work.tsx:41`), and dropping it is recorded as his choice (`docs/plans/your-requests.md:18`).

## 3. Rejected
- Three fixed zones: they override the order he saved.
- A new merged id "mine": needs a migration and could bring back a half he hid.
- Browser wholly inside Working now: loses other chats' browsers and his hide choice.
- A detail panel below the tile row: breaks `dock-<id>` links and `focusWorkingCard`.
- An AI summary line: costs tokens, and no fact is missing.

## 4. Tasks
All three can run in parallel against these signatures. Merge B and C first, then A.

```ts
// B: src/web/lib/workspace.dock.verdict.ts
verdict(i: { waits: number; working: number; allClear: boolean; loading: boolean;
  empty: boolean; readOnly: boolean; note?: string }): { tone; text: string; hint?: string }
// B: useNeedsCard also returns
brief: { count: number; allClear: boolean; loading: boolean; note?: string; foot?: ReactNode }
// C
nowCard(run, team, others, picture?: ReactNode)
HerePicture({ list, chat })                    // workspace.dock.browser.tsx
mineCard(work?: CardView, requests?: CardView): CardView
```

### Task B: headline
Files: new `src/web/lib/workspace.dock.verdict.ts`, new `src/web/components/workspace.dock.headline.tsx`, `needs.list.tsx`.
1. Write `verdict` as a pure function with the words above.
2. `Headline` draws it, with an optional link to Needs you.
3. Add `brief` in `useNeedsCard` (:157). Keep `calm` and the rest, because `workspace.phone.tsx:20` uses the hook.

Tests: new `test/web.dock.headline.test.tsx`, `test/needs.list.test.tsx`.
**Done when:** every table row is tested in both languages; unknown never says calm; the phone panel is unchanged.

### Task C: story and facts
Files: `workspace.dock.now.tsx`, `.browser.tsx`, `.coming.tsx`, `.learning.tsx`, `.images.tsx`, new `workspace.dock.mine.tsx`.
1. `nowCard` draws `picture` under the workers.
2. `HerePicture` uses `splitBrowsers(list, chat).here` and `Thumb`, with no new read.
3. `mineCard` uses `ui/tabs.tsx` and both existing bodies, and mounts only the active one. The default tab is My requests if it has news, else Team tasks. With one part given it shows no tabs. Reuse the bar pattern in `tasks.card.docs.tsx:27`.
4. Change the three facts from section 2. Check the order of `files.made` first.

Tests: new `test/web.dock.mine.test.tsx`; `web.dock.browser`, `web.dock.coming`, `web.dock.count`, `web.dock.learning`, `web.dock.results`.
**Done when:** the old column still renders with these merged; the hidden tab's body is not mounted.

### Task A: column shell (merge last)
Files: `workspace.dock.tsx`, `workspace.dock.cards.tsx`, `workspace.dock.customize.tsx`, new `workspace.dock.tile.tsx`, new `workspace.dock.menu.tsx`, new `workspace.dock.data.tsx`; in `src/web/lib/`: `workspace.dock.rule.ts`, `.order.ts`, `.reorder.ts`, `workspace.layout.ts`; `docs/dashboard.md:139`.
1. Move `useCards` (:81-107) to `workspace.dock.data.tsx` unchanged, so the shell stays near 200 lines. Keep `ServerGone` exported from `workspace.dock.tsx`.
2. `rule.ts`: add `weightOf(id, facts): "block" | "tile"`, and `spans(...)`, which widens a tile left alone before a block. Leave `settle` unchanged and pass it the wanted blocks. A block that must wait stays a tile and counts in "1 new".
3. Tiles stay `<details id="dock-<id>">` inside `[data-widget]`. Line 2 is `meta`, a skeleton while loading, or "Couldn't check" / "Tidak bisa memeriksa" on failure.
4. Tiles start closed. Remember opened ones in new key `cm-workspace-dock-open`. `cm-workspace-dock-cards` keeps its meaning for blocks.
5. `pairUp(order)` keeps work and requests adjacent on read and on move. The block takes the id that comes first; the other id stays as an anchor inside it. It is collapsed only if every visible part is, and a toggle writes both. A hidden part is not passed to `mineCard`.
6. "⋯" uses `Popover` + `MenuRows` and carries `expandButtonId(id)`, so focus returns to it. Omit Expand in the drawer.
7. Mount `Headline` in place of the calm line (:163), and keep `brief.foot`. Pass `HerePicture` only while Browser is visible and its tile is closed.
8. Raise `DOCK_PX` from 280 to 340 so two columns fit. A saved width still wins, and the chat keeps its 500 px.
9. Customize hint: "Quiet ones become small tiles." / "Yang sepi menjadi kotak kecil."

Tests: `web.dock.rule`, `web.dock.widgets.state`, `web.dock.work`, `web.dock.running`, `web.workspace.dock`, `web.workspace.dock.widgets`, `web.dock.views`, `web.dock.overflow`, `web.workspace.layout`, `needs.one.number` ("All clear" becomes "All calm"), `web.card.buttons`.
**Done when:** every id not hidden resolves to `dock-<id>`, except Needs you at zero and Video as today; seeded hidden, kept, order and collapsed keys give the same choices; `focusWorkingCard` opens a tile; ↑/↓ reorder works; no new poll or socket.

Each task runs `claude-manager test --changed`.

## 5. Risks

| Risk | Caught by |
|---|---|
| Two pictures of one browser cut each other off (`Thumb` unsubscribes by session) | test: no picture in Working now while the Browser tile is open |
| "Calm" while unknown | verdict tests |
| Something moves under his pointer | `settle` tests, plus a held-promotion test |
| Since you left never gets marked seen | test: unseen is an open block |
| Old saved order splits the pair | `pairUp` tests with seeded storage |
| An opened right-hand tile drops a row | glide, then scroll to nearest; look at 340 px |
| Indonesian text overflows | overflow test; screenshots at 240, 340 and 390 px, if the owner allows a browser |

**Rollback:** revert A. The old keys keep their format, and older code ignores the new one.
**Questions for the owner:** none that change the plan.