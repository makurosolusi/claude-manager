# Chat keeps (T-1774)

**Goal:** the chat is there at once after a page change, a chat switch or a reload, and only catches up. **Limits:** no new dependency, no service worker, nothing for the owner to do. T-1770/T-1772 windows are not redesigned.

## Findings

- `renderPage` mounts one page (`src/web/app.tsx:143`), so leaving destroys the chat. On return, `useManagerSession` starts at `loading` with an empty view (`src/web/components/manager.session.state.tsx:46-50`), and `src/web/components/workspace.active.tsx:58` draws the skeleton.
- `<ActiveChat key={chat}>` (`src/web/pages/workspace.page.tsx:229`) loses everything on A→B→A. `view=tasks` and `view=requests` also replace it (:223-225).
- The host ring holds only the current turn (`src/host/chat.ring.ts:16,30`). After several missed turns, `mergeSnapshot` leaves a silent hole. A lost link has the same bug today.
- Approvals are only added, never replaced (`manager.session.state.tsx:64`), and the host sends only pending ones (`src/host/manager.registry.ts:442`). A kept page would still show one answered elsewhere.
- `<Activity>` keeps state and DOM, and stops effects while hidden ([docs](https://react.dev/reference/react/Activity)). The installed React runs layout cleanups before it hides, and hides portals too (`react-dom-client.development.js:16225-16239`, `:15362`).
- Already survives a reload: draft and images, reading place (`src/web/lib/chat.place.ts`), dock open/closed (`src/web/lib/workspace.layout.ts`).

## Recommendation

Hide the chat page instead of removing it, and let the existing REST read and socket snapshot catch it up. Add one repair for missed turns. For a reload, paint a small tail from `sessionStorage`, then replace it with the host's answer.

| Question | Choice | Rejected |
|---|---|---|
| 1. Page change | One hidden chat page. Pollers, shortcuts and subscriptions stop | Chat store outside React: a large rewrite that still loses dock, cards and scroll |
| 2. Chat switch | 3 warm chats, least recently used goes | Unlimited: memory. Each chat holds up to 500 live messages plus loaded pages |
| 3. Reload | Tail in `sessionStorage`, read before first paint | IndexedDB: asynchronous, outlives the tab. Host cursor: a protocol change to save one local read |
| 4. State | Page and chat change: all of it. Reload: what survives today, plus step 4 | Saving every `useState` |
| 5. Honesty | "Catching up…" after 1 s. Approvals, Stop and "working" wait for a fresh answer | Showing old ones greyed out |
| 6. Security | This computer only, 24 h, gone with the tab | Paired devices keeping text |
| 7. Budgets | Count requests and skeletons | Wall-clock tests: flaky |

## Step 1: page change (ship 1A and 1B together)

### 1A. Keep the page

1. **New `src/web/components/keep.tsx`:** `Keep({ id, max, children })`.
   - It holds the last `max` children by `id`, each in `<Activity>` around `<div className="contents">`. The visible one comes first, then the rest by recency, so `getElementById` finds the visible chat and React never moves the one being shown.
   - `id: null` hides all. A hidden child keeps its last element. Derive the list from state, not from a ref changed in render.
   - Record scroll positions with `onScrollCapture`. On show, restore only boxes that stand at 0.
   - In the layout cleanup, close `dialog[open]` and `:popover-open`, and pause `video, audio`. Otherwise a hidden modal can block the page.
   - On show, if `location.hash` changed since hiding, dispatch `hashchange` from a passive effect. `?locate=` (`src/web/lib/chat.locate.ts:175`) and `?board=1` (`workspace.layout.ts:125`) listen for it.
2. **`src/web/app.tsx:143`:** `<Keep id={full ? path : null} max={1}>{full ? page : null}</Keep>{!full && page}`. Keep comes first because `tallClasses` styles the last child. `renderPage` stays unchanged.
3. **Effects that break when they run a second time:**
   - `src/web/lib/stick.bottom.use.ts:149`: also set `watched.current = null`, or the view stops following new text.
   - `src/web/components/workspace.composer.tsx:229`: remember the last applied `fill.n` in a ref, or an old fill overwrites his draft.
   - `src/web/lib/workspace.attach.ts:176`: previews are revoked on hide. On show, replace dead `blob:` previews with `thumb`.
4. **Lookups that would find the hidden composer:** treat an element without size as absent. Reuse `shownRect` (`src/web/lib/move.ts:154`) where a rectangle is needed.
   - `src/web/components/selection.toolbar.tsx:35,92`
   - `src/web/components/companion.layer.tsx`, `src/web/components/companion.balloon.tsx`
   - `src/web/components/toaster.tsx:31`
   - `src/web/lib/notes.float.use.ts:13`

### 1B. Catch up truthfully

1. **`manager.session.state.tsx`**
   - Add `fresh: boolean`: false from the effect's cleanup until `getManager` answers. While false, return `approvals: []`.
   - The REST answer replaces the approvals. Then re-apply `approval` and `resolved` frames that came after the request started.
   - Add `gap: number`, raised when a later snapshot arrives, the held view has messages, and no snapshot message id is among them. An empty snapshot counts.
   - Add `rebase()`, which applies `sinceSnapshot`.
2. **`src/web/components/manager.session.model.tsx`:** pure `hasGap(view, events)` and `sinceSnapshot(view, events)`. The second drops messages before the snapshot's first one, or all if it has none.
3. **`src/web/components/manager.session.actions.tsx`:** `catchUp(until)` reads transcript pages from the newest, 50 rows each, until `until(ids)` is true, at most 10 pages. It then replaces `earlier` and its cursor. `olderThanLive` already removes repeats.
4. **`src/web/components/workspace.active.data.tsx`**
   - On `gap`, call `catchUp` until a page has a held id and, if he is scrolled up, the row he is reading. Then set `earlier` and call `rebase()` in one commit.
   - If he is scrolled up, take `placeOf` before the swap and `scroll.hold(placeTop(...))` after it.
   - If the read fails, keep the old rows and show the reason with Retry.
   - Guard :174, or approvals going to 0 on hide steals the focus.
5. **`workspace.active.tsx`, `src/web/components/workspace.active.foot.tsx`:** hide Stop and the working line while `!fresh`. Show "Catching up…" / "Mengejar yang baru…" after 1 s. While the link is down, the existing reconnecting strip shows instead.

This also covers sleep and wake, `/clear`, compaction and a host restart: the host's transcript replaces the old rows.

**Tests**
- New `test/web.keep.test.tsx`, with the fixture style of `test/web.chat.details.test.tsx:347`:
  - Chat → Tasks → Back: 0 skeletons, content in the first render before any request is answered, same composer node.
  - While hidden: no polls and no subscription.
  - An open dialog is closed on hide, a fill is not applied twice, and a changed `?locate=` runs.
- New `test/web.chat.catchup.test.ts`:
  - Overlap: no transcript read. Three missed turns: no hole and no repeat.
  - An approval answered elsewhere is gone, and Stop is absent until fresh.
- `bun test test/web.keep.test.tsx test/web.chat.catchup.test.ts test/web.chat.details.test.tsx`, then `bunx tsc --noEmit`

## Step 2: chat switch and Tasks/Requests views (about 1 h, after T-1770/T-1772 merge)

1. **`workspace.page.tsx:211-247`:** draw `ActiveChat` through `<Keep id={activeChatId} max={3}>`. Give null when Tasks, Requests, a terminal chat or a new chat shows, and draw those after it.
2. **`workspace.page.tsx`, `src/web/lib/chat.page.use.ts:11`:** store the chat id with each `insert`, and pass it only to that chat. Otherwise a quote made in B is inserted into A on return.
3. **`chat.place.ts:11,88`:** look for rows inside `scroll.ref.current`, not the whole document.
4. **`app.tsx`:** `max={2}`, so Workspace and Central both stay.

**Tests:** new `test/web.keep.chats.test.tsx`: A→B→A has 0 skeletons and at most one status read before catch-up; a fourth chat evicts the oldest; a quote made in B stays out of A; `view=tasks` and back keeps the node.

## Step 3: reload (about 2 h)

1. **New `src/web/lib/chat.tail.ts`:** `readTail(id)`, `saveTail(id, tail)`, `clearTails()`.
   - Keys are `cm-tail:<chatId>`. Limits: last 40 rows, 300 KB per chat, 3 chats, 24 h.
   - It checks the viewer key and its own `TAIL_VERSION`, not the app version, so a reload after an update still paints.
   - Stored: message rows, the tool lines they name, the chat's title and folder.
   - Never stored: approvals, streaming text, turn state, workers, errors, tool output, image bytes.
2. **`src/web/lib/view.store.ts`:** export `tailOwner()`, null in privacy mode, on a paired device or after a clear. `forget()` (:184) also calls `clearTails()`, so revoke and the other tabs are covered.
3. **`manager.session.state.tsx`, `manager.session.actions.tsx`, `workspace.active.data.tsx`:** start from the tail as `ready`, `fresh: false`, idle. Save one second after a turn ends and on `pagehide`. A restored tail always runs `catchUp` and `rebase()` once.
4. **`src/server/gate.pages.ts:54`:** the pair page also removes the `cm-tail:` keys.
5. **`docs/plans/fast-dashboard.md`:** note the change to D2 and D6.

**What changes in the safety rules.** D2 keeps no chat text, because an ssh tunnel looks like this computer (`src/web/lib/view.allow.ts:16`). That still holds for IndexedDB. The tail is weaker storage by design: one tab, gone when it closes, though a browser may restore it with a reopened tab, hence the 24 h limit. Paired devices keep nothing and load as today. A turned-on privacy mode clears at the next load, as now.

**Tests:** new `test/chat.tail.test.ts` (caps, age, viewer, version, privacy, paired, clear) and `test/web.chat.reload.test.tsx` (rows in the first render before any answer; no approval or Stop; swap without repeats; a corrupt tail is ignored). Also run `bun test test/view.store.test.ts test/web.budget.test.ts` after `bun run build`.

## Step 4: small open/closed state on reload (about 1 h)

New `src/web/lib/tab.state.ts`: `useTabState(key, initial)` on `sessionStorage`, storing ids and flags only, keyed by chat. Use it in:
- `src/web/components/workspace.dock.tsx:74` (expanded card)
- `src/web/components/workspace.dock.work.tsx:102` (filter)
- `src/web/components/workspace.dock.mine.tsx:41` (tab)
- `src/web/components/chat.tool.group.tsx:27` (open steps; key by the group's first tool id)

**Tests:** new `test/tab.state.test.tsx`: value back after a remount, junk ignored, blocked storage works.

## Parallel split

| Group | Owns | When |
|---|---|---|
| 1A | `keep.tsx`, `app.tsx`, `stick.bottom.use.ts`, `workspace.composer.tsx`, `workspace.attach.ts`, the five lookup files, `test/web.keep.test.tsx` | now |
| 1B | three `manager.session.*` files, `workspace.active{,.data,.foot}.tsx`, `test/web.chat.catchup.test.ts` | now |
| 2 | `workspace.page.tsx`, `chat.page.use.ts`, `chat.place.ts`, `app.tsx`, its test | after 1 |
| 3 | `chat.tail.ts`, `view.store.ts`, `gate.pages.ts`, session state and actions, `workspace.active.data.tsx`, the doc, its tests | after 1, beside 2 |
| 4 | `tab.state.ts`, the four card files, its test | after 1, beside 2 and 3 |

No server API, config or database change.

## Budgets

- Back to the chat: 0 skeletons and 0 requests before content (target under 100 ms).
- Reload: rows in the first chat render (target under 500 ms).
- Tests check the counts. Milliseconds need one real-browser measurement, along with scroll, a playing video and an open dialog.

## Risks and rollback

- **An effect that acts once per mount now runs on every show.** Known cases are in 1A.3. Coders check each `useEffect` in the files they own.
- **Recording, a side question or a voice talk** ends on leaving, as today.
- **Memory:** compare the heap with three long chats. If it is too high, lower `max` to 2.
- **The extra `hashchange`** repeats the same address, so page routing does not change.
- **Rollback:** `max={0}` must mean "keep nothing", which gives today's behaviour. Removing the `readTail` call turns off step 3. Nothing needs migration.

## Stays out

Service worker, query library, host cursor, chat text on paired devices, warm terminal chats, the `/managers/:id` page, request and task windows, and keeping Tasks or other pages mounted.

## Questions for the owner

None that change the plan.