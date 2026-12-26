# Workspace board that answers at a glance (T-1792)

Owner, 26 Dec 2026: "upgrade untuk ui, ux, dan detailing dari workspace board tersebut, karena terlihat kaku dan membosankan, tidak ada ciri ciri aplikasi cerdas dengan fitur cerdas".

Changed after the design: the shared badge is `StateBadge` in `components/state.badge.tsx` (not `StateMark`), so it does not clash with the sidebar mark. When nothing waits, works or is ready, the sentence offers the last used project instead ("Last used: notes, 2d ago" with Open). One coder builds A and B.

## (a) Recommendation
1. Open on **Status**, computed from data the pane already holds. **Tag** is one click away and remembered.
2. A sidebar drag always opens Tag and leaves the remembered choice alone.
3. Cards say what happens now, who does it and what waits, with one action button.
4. One computed sentence on top, with the first thing to open.
5. No new endpoint, host field, poll, dependency or AI call.

Rejected:
- One merged view: too dense, and a drop would mean two things.
- Writing his tags from status: changes what he made.
- `/api/central` or a board read per project: extra polling for facts already held.

**State marks:** all state uses the coming `components/state.mark.tsx` (not in the repo yet). No edge stripes: today's top `SWATCH` strip and `tag.bg` flood go. Tag colour is a dot in the column header and a chip on the card.

## (b) Sketches
1440:
```
Workspace board  [Status|Tag]                    [Search      ] x
2 are working, 1 waits for you.   [Answer: Which colour?]
(!) Needs you 1  (~) Working 2     (v) Ready 1     Quiet 3
+--------------+ +---------------+ +-------------+ +-------------+
|(!) cobek   : | |(~) manager  : | |(v) shop   : | | notes   2d  |
| fox Parrot   | | owl Hoot      | | cat Milo    | | blog    5d  |
| Which colour?| | Fix the login | | 2 to check  | | wiki    3w  |
| [Answer]     | | 12m, 3 helpers| | [Check]     | +-------------+
| *antre       | | *dikerjakan   | | 4h ago      |
+--------------+ +---------------+ +-------------+
```
390: one scroll; sections in the same order, sticky headings, full-width cards.
```
Workspace board        x
[Status|Tag]
[Search               ]
2 are working, 1 waits…
[Answer: Which colour?]
(!) Needs you 1
 card
(~) Working 2
 card, card
Quiet 3
```
- **Empty:** "No projects yet" plus the existing add-project button.
- **One project:** one column in a small centred panel.
- **30 projects:** Ready and Quiet are paged with `useCardPager`/`Pager` (`components/pager.tsx`); Needs you and Working are never cut.

**Layout:**
- Grid `sm:grid-flow-col sm:auto-cols-[minmax(16rem,1fr)] overflow-x-auto`; rows below `sm`.
- Panel is centred, `max-h-full`, height by content. Max width = `max(2, columns before search) * 26rem`, so typing never resizes it.
- Empty status columns are left out.

## (c) Facts

| Fact | Source | When absent |
|---|---|---|
| Name, tag, pin | `ProjectNode`, `lib/workspace.sidebar.model.ts` | no chip or icon |
| Face, call name | `WhoMark`, `components/workspace.projects.mark.tsx` | hidden |
| State | `ChatLine.state` over `familyOf` (model.ts:175) | Quiet |
| Doing now | `board.step` without "T-n " (`src/board/board.types.ts:111`), else first running helper's `description` | "Working" |
| Elapsed | oldest `startedAt` of running helpers, `useLiveWorkers` (`workspace.projects.tsx:118`) | hidden: a manager's own turn has no start time |
| Last activity | `node.at`, `RelativeTime` | hidden |
| Helpers | sum of `state.workers` | hidden at 0 |
| Open tasks | sum of `board.total - board.done` | hidden at 0 |
| Waiting item | `useNeeds()` (`lib/needs.store.ts:115`), title via `sayOf` | chat's state words |

- **Cost:** no added requests. Managers list, helpers and needs are already read by the pane or the app badge.
- "Open tasks", as Central says it: I found no per-project request count on these answers.
- Never show `board.line` (raw host English) or a chat title.

## (d) Columns, first match wins
Over all chats of the project, Central excluded:
1. **Needs you:** a need of any kind but `finished` on one of its chats, or a chat `waiting` or `failed`. Failed uses the danger mark.
2. **Working:** any chat `working`, only when `fresh`.
3. **Ready to check:** a `finished` need, or an unread chat that is not working.
4. **Quiet:** the rest. Pauses are said with `chatWords`.

- **Order:** Needs you longest-waiting first; others pinned first, then newest.
- **Second facts** become a line: "2 to check" on a working card.
- **Fresh:** the list can come from before a reload (`lib/managers.list.shared.ts:21`). Until `useRecents().fresh`, nothing says working and the sentence is hidden.
- **Dragging:** Status cards are not draggable and columns show no drop look. The tag chip opens the project menu, whose "Move to group…" is also the keyboard route.

## (e) Words

| English | Indonesian |
|---|---|
| Status / Tag | Status / Tag |
| Needs you | Menunggu Anda |
| Working | Bekerja |
| Ready to check | Siap dicek |
| Quiet | Tenang |
| 2 are working, 1 waits for you. | 2 sedang bekerja, 1 menunggu Anda. |
| Nothing waits for you. | Tidak ada yang menunggu Anda. |
| 1 is ready to check. | 1 siap dicek. |
| Answer / Allow or deny / Check / Open | Jawab / Izinkan atau tolak / Cek / Buka |
| 3 helpers / 4 open tasks / 2 to check | 3 helper / 4 tugas terbuka / 2 perlu dicek |
| Moved to X. / Pinned. / Undo | Dipindah ke X. / Disematkan. / Urungkan |
| No projects yet | Belum ada proyek |

Zero counts are left out of the sentence. Reuse the existing Undo label in `ProjectsNotice`.

## (f) Build: two parallel tasks, one branch, merged together
**Shared contract**, in new `lib/workspace.board.status.ts` (A writes it first):
```ts
type BoardStatus = "needs"|"working"|"ready"|"quiet";
interface BoardFeed { live: readonly ManagerRow[]; workers: Readonly<Record<string, readonly WorkerView[]>>; fresh: boolean }
interface BoardAct { kind: "answer"|"allow"|"check"|"open"; chat: string; need?: NeedItem }
interface CardFacts { node: ProjectNode; status: BoardStatus; failed: boolean; lead: ChatLine|null; now: string|null; since: number|null; helpers: number; open: number; ready: number; act: BoardAct|null }
cardFacts(node, feed, needs: readonly NeedItem[]): CardFacts
statusColumns(cards, query): { id: BoardStatus; cards: CardFacts[] }[]
boardBrief(cards): { working: number; needs: number; ready: number; first: CardFacts|null }
nextCard(columns: string[][], id: string, key: string): string|null
```
New `WorkspaceBoard` props: `feed?: BoardFeed`, `view?: "status"|"tag"`, `onView?`, `onMenu?(at, node)`, `onAct?(act)`, `notice?: ReactNode`. With `dragId`, view is always tag.

**Task A, data and wiring**
1. `lib/workspace.board.status.ts` (new): the contract; no copy in it.
2. `lib/workspace.sidebar.use.ts:120-144`: pref `boardView`, default `"status"`, parsed.
3. `lib/workspace.use.ts:35`: optional `fresh` on `Recents`. `components/workspace.rail.tsx:108`: pass it on.
4. `components/workspace.projects.tsx`:
   - Take `fresh`, build `feed`, pass the new props.
   - Build the board's projects without the sidebar's search and filters; today it inherits them (:271).
   - `onAct`: go to `waitingHref(chat)`, call `jumpToNeed(need)` when there is one, close the board.
   - Tag and pin set `undo`. While the board is open, pass `ProjectsNotice` as `notice`; at :268 it sits behind it.
   - Board menu: call `remember()` first. `onClosed` (:281) also focuses the card. New chat and New group close the board.
5. `components/workspace.projects.menus.tsx:73,93-94`: pin and move report an undo through `onHidden`.
6. `components/workspace.projects.tree.tsx:183`: pass `feed`.
7. `test/web.lang.test.ts:403`: list the new card file. `CHANGELOG.md`: one line.

Tests: new `test/web.workspace.board.status.test.ts` covers each precedence rule, not fresh, worktree chats, Central excluded, zeros, brief order, `nextCard` and the pref.
Done when: `bun test test/web.workspace.board.status.test.ts test/web.workspace.board.test.ts test/web.sidebar.calm.test.tsx test/web.lang.test.ts` passes, and typecheck is clean with B.

**Task B, screen**
1. `components/workspace.board.card.tsx` (new): rich and compact card. The name is a stretched `<button data-board-open>`; action, chip and "⋯" are siblings, never nested buttons.
2. `components/workspace.board.column.tsx`: calm column, dot header, count, sticky heading; `PinnedStrip` only when something is pinned or dragged (Tag view).
3. `components/workspace.board.tsx`:
   - `Tabs variant="segment"` for the switch, then sentence, grid and notice.
   - Enter opens the first hit; Down goes from search to the first card; arrows use `nextCard`.
   - Esc clears the search first, then closes.
   - No card movement animation; motion comes only from `StateMark`, which must honour reduced motion.
4. `components/workspace.board.picker.tsx`: only if spacing needs it.

Tests: new `test/web.workspace.board.card.test.tsx` covers each state, no zero counts, no nested buttons, no stripe or flood, both languages. `test/web.ui.polish.test.tsx:35-41` checks the board's source text: keep those lines or update it on purpose.
Done when: `bun test test/web.workspace.board.card.test.tsx test/web.ui.polish.test.tsx test/web.workspace.board.add.test.ts` passes, and 390, 1440 and 2700 px are looked at in both themes.

## (g) Risks
- **`StateMark` must land before B finishes.** I know its props only from your message. `workspace.projects.mark.tsx:24` exports the same name, so import the new one by path.
- `board.step` can be the next step when none is under way, so "doing now" may run slightly ahead.
- Central says "Needs you" for finished work too; the board says "Ready to check". Its task count is project-wide, ours is per live manager, so numbers can differ.
- A card can change column just as he clicks it.
- Needs without a manager (friend, job) stay in the bell only.
- `IMPROVE/README.md:70` still asks whether to delete this board; this request answers it.
- Not verified: that the page hands `useRecents()` whole to the rail (step A3), and the typecheck command.
- **Rollback:** revert the branch. No data migration; an old build ignores `boardView`.
