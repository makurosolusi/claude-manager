# Filled stays filled (T-1774)

**Goal:** what was filled never turns empty again (page change, reload, reconnect, host restart). Only the part whose data changed is redrawn.
**Constraints:** no new dependency, no service worker, nothing for the owner to do, approvals and "running" never shown as current when they are not.

## Recommendation
Keep one rule in one place, the existing shared store (`src/web/lib/api.store.ts`).
- **Page change:** every reader keeps its last answer in the store. The chat page also stays alive, hidden, in React's own [`<Activity>`](https://react.dev/reference/react/Activity).
- **Reload:** the store is written to `sessionStorage` when the page is left, and read back **before the first React draw**. `sessionStorage` is synchronous, belongs to one tab and survives an app update.
- IndexedDB (`cm-view`) stays as it is, for new tabs.

Rejected:
- **Host puts the data into the HTML:** the page is named in the `#` part of the address, which the server never receives.
- **IndexedDB only:** it is async. `main.tsx:14` waits up to 100 ms, then draws empty.

## The rule
1. A skeleton or "Loading…" may show only when the store holds nothing for that resource.
2. A failed read, a lost link or a restarting host never removes content.
3. The same answer means no redraw (`keepRef`, `api.client.ts:135`).
4. A quiet "as of 14:02" shows only when offline, or when the shown data is over 60 s old and its read has not landed after 3 s. The "Updating…" pill after every reload goes (`app.tsx:126-133`).
5. Never kept across a reload: the `NEVER_OLD` list (`api.store.ts:22`), `/api/config`, private people messages, unfinished answers, tool output, image bytes. These are the only allowed skeletons.
6. "Running", "working" and Stop come only from an answer read on this page load.

## Inventory: what still empties, and why it slips through
fast-dashboard covered only `useApi` readers, and 12 paths across a reload.

| Hole | Where | Page change | Reload |
|---|---|---|---|
| Chat rebuilt, "loading" state | `manager.session.state.tsx:46,127`, `workspace.active.tsx:58` | empty | empty |
| `useDockRead` keeps data in the component | `workspace.dock.read.ts:28` | empty | empty |
| – cards: since, requests, notes, people, telegram, images, saver, rules, suggestion, elsewhere, now hints | `workspace.dock.since.tsx:213`, `.requests.tsx:147`, `.notes.tsx:80`, `.people.tsx:120`, `.telegram.tsx:92`, `.images.tsx:89`, `.saver.tsx:75`, `.rules.tsx:39`, `.suggestion.tsx:78`, `.elsewhere.tsx:62`, `workspace.now.hints.ts:18` | empty | empty |
| – outside the dock: Central today, timeline, request list and details, answer evidence | `central.today.tsx:69`, `journey.timeline.projects.tsx:36`, `journey.timeline.client.ts:84`, `requests.screen.tsx:62`, `requests.details.tsx:72`, `answer.evidence.ts:60` | empty | empty |
| Requests card says loading although its rows are held | `workspace.dock.requests.tsx:150` | "loading" | empty |
| Coming and Learning cards, sidebar history (path not in the kept list) | `workspace.dock.coming.tsx:201`, `.learning.tsx:128`, `workspace.use.ts:66` | ok | empty |
| Own `useState` readers: Tasks | `tasks.client.ts:70,116` | empty | empty |
| – Inbox, thread, contacts | `inbox.page.tsx:134-135`, `inbox.thread.tsx:288`, `inbox.people.tsx:203` | empty | empty |
| – Remotes, Work, Central overview | `remotes.page.tsx:38`, `work.overview.page.tsx:41`, `central.overview.ts:38` | empty | empty |
| – Notes, Telegram, Budget, global memory | `notes.list.use.ts:39`, `notes.open.use.ts:97`, `telegram.history.client.ts:156`, `smart.client.ts:45`, `brain.global.use.ts:29` | empty | empty |
| – Changes panel, archived chats, team picture, home workers | `workspace.changes.ts:171`, `workspace.recents.ts:70`, `workspace.hero.use.ts:48`, `home.workers.ts:37` | empty | empty |
| Anything unused for 10 minutes is dropped | `api.store.ts:19,53` | empty | – |
| `useApi` pages whose path is not kept: Sessions, Session, Agent, Divisions, Jobs, Reminders, Live, Machine, Market, Memory, Logs, Tools, Analytics (part), Browser history | for example `sessions.page.tsx:119`, `divisions.page.tsx:40`, `jobs.page.tsx:54`, `machine.page.tsx:68`, `tools.page.tsx:53` | ok | empty |
| Every page but Workspace downloads its code after the first draw: "Loading…" | `app.routes.tsx:16-50`, `lazy.page.tsx:53`, `workspace.page.tsx:55-57` | first visit | empty |
| An app update drops the kept view | `view.store.ts:120` | – | empty |
| **Host restart empties the managers list** | `managers.list.store.ts:38` publishes `[]` on a failed read | empty | empty |

Allowed by the rule: Needs you, approvals, live browsers (`workspace.dock.browser.tsx:270`), shells, sign-in state.

## Step 1: page change, chat page
Sized to your 1 h. Two coders side by side, released together.

**1A Keep alive.** Owns: `components/keep.tsx` (new), `app.tsx`, `lib/stick.bottom.use.ts`, `workspace.composer.tsx`, `lib/workspace.attach.ts`, `lib/move.ts`, `selection.toolbar.tsx`, `companion.layer.tsx`, `companion.balloon.tsx`, `toaster.tsx`, `lib/notes.float.use.ts`.
1. `Keep({ id: string | null, max, children })` holds the last children in `<Activity>`; `id: null` hides them.
   - The element is frozen while hidden.
   - It records scroll positions (`onScrollCapture`) and restores boxes that stand at 0.
   - On hide it closes open dialogs and popovers and pauses media.
   - On show, if the address changed, it sends `hashchange`, so `?locate=` and `?board=1` still work.
2. `app.tsx:143`: chat pages go through `<Keep max={1}>`, all others render as today.
3. Effects now run again on return, so fix the three that assume they run once:
   - `stick.bottom.use.ts:149`: clear `watched.current`.
   - `workspace.composer.tsx:229`: remember the last `fill.n`.
   - `workspace.attach.ts:176`: use `thumb` when a blob preview was revoked.
4. Lookups of the message box treat a box without size as absent (`shownRect`, `move.ts:154`).

**1B Catch up quietly.** Owns: `manager.session.{state,model,actions}.tsx`, `workspace.active.tsx`, `workspace.active.data.tsx`, `workspace.active.foot.tsx`.
1. `useManagerSession` returns `fresh` as well. `reload()` (`:127`) sets loading only when no manager is held.
2. Coming back must not blink. While not fresh, what stood there stays in place: open approval cards and Stop are drawn but cannot be pressed, the working line and team strip stay. Only when the read has not landed after 1 s do they stop reading as current (working line and strip go, cards stay unpressable and say they are being checked). A reload (step 2) starts without them. The REST answer **replaces** approvals; today it only adds (`:64`).
3. The host replays only the current turn. The pure function `hasGap(view, snapshot)` finds missed messages, and `catchUp()` reads transcript pages (50 each, at most 10). It then swaps once, holding the reading place.
4. If the host is down, the chat stays with a strip above it. The card at `workspace.active.tsx:58-61` shows only when nothing is held.

Tests: `test/web.keep.test.tsx`, `test/web.chat.catchup.test.ts` (gap, no gap, more than 10 pages, approval resolved while away).

## Step 2: reload for the chat and the Workspace cards

**2A Store and first draw (goes first).** Owns: `lib/api.store.ts`, `lib/held.use.ts` (new), `lib/view.tab.ts` (new), `lib/view.tab.allow.ts` (new), `lib/view.store.ts`, `main.tsx`, `app.tsx`, `app.routes.tsx`, `lib/build.watch.ts`, `lib/managers.list.{shared,store}.ts`, `src/server/gate.pages.ts`.
1. `api.store.ts`: remove the 10-minute expiry (the 200-entry and 24 MB limits stay). Add `hold(name, data)` for answers not read through `useApi`, stored under `cm:<name>` with the same `keepRef` check.
2. `useHeld<T>(name)` returns `{ data, okAt, restored, hold }`.
3. `view.tab.ts`: `writeTab()` on `pagehide` and when the tab is hidden. It takes entries on screen first, then the most recent, up to 2 MB, 300 KB each. `readTab(boot)` is synchronous. It drops everything for another viewer, another `TAB_VERSION`, privacy mode, or over 24 h. The app version is **not** checked, so an update reload stays filled. A full store loses only the oldest entries.
4. `view.tab.allow.ts` is an explicit list: each path is `keep`, `still(data)` or `never`. `still` maps running states to neutral ones (managers, live, jobs, tasks, requests). An unlisted path is not kept. A paired device follows the same list (owner's yes, 26 Dec): its copy lives only in the open tab, at most 24 h, and is wiped when the device is unpaired or removed. The IndexedDB copy keeps today's names-and-numbers rules (`view.allow.ts`).
5. `main.tsx`: read the tab copy and seed the store, then load the code of the page in the address (`pageAt`, `app.routes.tsx:121`, plus the Workspace's Tasks and Requests views). Wait at most 1.5 s, then draw. IndexedDB is waited for only when the tab copy is empty. The first thing drawn is the full page; before it there is only the plain background, no grey blocks.
6. Scroll: save it on every `pagehide`, not only on automatic reloads (`build.watch.ts:153`). Restore it in a layout effect before the first paint. The same content gives the same heights, so nothing jumps.
7. `managers.list.store.ts:38`: a failed read keeps the rows and marks them not current, never `[]`.
8. `clearView()` also clears the tab copy in every tab; so do the pair and removed-device pages (`gate.pages.ts:54`).
9. Forms that start work from a division list disable Start while that list is `restored`. An old list may be shown but not used.

**2B Cards (after 2A).** Owns: `lib/workspace.dock.read.ts`, `workspace.dock*.tsx`, `lib/workspace.now.hints.ts`, `lib/workspace.recents.ts`, `lib/workspace.changes.ts`, `lib/workspace.hero.use.ts`, and the other `useDockRead` callers except the requests files.
1. `useDockRead(read, { on, ms, key, name })`: `name` is required and the state comes from `useHeld(name + key)`. This one change fixes every card in the second and third table rows.
2. `loading` means "nothing held". Fix `.requests.tsx:150`, after T-1770/T-1772 merge.
3. Open cards, chosen tabs and filters go through `useHeld("ui:…")` (`workspace.dock.tsx:74`, `.work.tsx:102`, `.mine.tsx:41`).

**2C Chat (parallel with 2B).** Owns: `manager.session.*.tsx`, `workspace.active*.tsx`, `chat.tool.group.tsx`, `lib/chat.place.ts`.
1. On leaving, hold `chat:<id>`: the last 40 finished rows without the parts rule 5 excludes. `useManagerSession` starts from it with `fresh: false`; 1B then catches up.
2. The reading place is already in `localStorage` (`chat.place.ts:27`); apply it to the held rows before paint.
3. Switching between chats uses the same held rows. A second kept-alive chat is not needed.

Tests: `test/view.tab.test.ts` (limits, viewer, version, privacy, nothing running, nothing on the never list), `test/web.chat.reload.test.tsx`, `test/web.held.test.tsx`.

## Step 3: the rest of the inventory
After 2A. In every group, replace the reader's `useState` with `useHeld` and add its paths to the list. Skeleton looks stay as they are.
- **3A:** `lib/tasks.client.ts`, `requests.screen.tsx`, `requests.details.tsx` (after T-1770/T-1772). Filters are part of the name.
- **3B:** `pages/inbox.page.tsx`, `inbox.thread.tsx`, `inbox.people.tsx`, `lib/telegram.history.client.ts`, `lib/notes.*.use.ts`.
- **3C:** `pages/remotes.page.tsx`, `work.overview.page.tsx`, `lib/central.overview.ts`, `lib/home.workers.ts`, `lib/smart.client.ts`, `lib/brain.global.use.ts`, `pages/central.page.tsx`.
- **3D:** `lib/view.tab.allow.ts` and the guard. It alone edits the list; the other groups hand it their paths.

## The guard
`test/web.filled.test.tsx` with `test/web.filled.fixtures.ts` (both new; 2A creates them for the cards, 3D widens them to all pages):
1. Draw every page of `renderPage` and every card of `DOCK_CARD_IDS` (`workspace.layout.ts:40`) with answered reads.
2. **Return:** unmount, move the clock 30 minutes, draw again with every read held open. **Reload:** the same through `writeTab` → `resetStore` → `readTab`. **Host down:** every read fails.
3. Fail if the page shows a waiting sign that was not there when filled: grey pulsing blocks (`animate-pulse` with `bg-muted`), `aria-busy`, or loading words in either language.
4. Fail if an unchanged answer redraws a card, counted with React's `Profiler`.
5. Fail if a path read during the test is missing from `view.tab.allow.ts`, so each new endpoint needs a decision.
6. A source check fails if a page or card is missing from the test, or if a new file starts its own `startVisiblePoll` with `useState` data. Known offenders sit in a list that may only shrink; it is empty after step 3 except for rule 5.

The current guard missed this because `test/web.replay.test.tsx:48` tests a made-up part, not real pages.

## Commands
Per step: `bun test <the files above>`, `claude-manager test --changed`, `bunx tsc --noEmit`. After steps 1 and 2 also `bun run build && bun test test/web.budget.test.ts`. The tiny test DOM has no layout, so "no jump" needs one look by a person on the real app.

## Risks and rollback
- **Chat text in the browser's storage.** `sessionStorage` ends with the tab, but a browser may write it to disk to restore tabs. An SSH tunnel on the same port looks like this computer; the viewer key separates machines, and the text was already on that screen.
- **An old answer taken for new:** rules 4 to 6, `still()` and the guard.
- **Hidden chat keeps using memory:** one page only, with its effects and socket subscription stopped.
- **Rollback:** each step is its own merge. Step 1: remove `<Keep>` in `app.tsx`. Step 2: make `readTab` return `[]`; an old copy ends with its tab. No server data or schema changes.

## Stays out
Offline writing, new skeleton designs, redesign of the request and task windows, a full copy of long chats.

## Docs to update
`docs/plans/fast-dashboard.md:19` and `:200` (the chat is now kept, per tab); save this plan as `docs/plans/chat-keeps.md`.

## Decided by the owner
26 Dec 2026: a paired phone may keep the last chat text in its own open tab (gone when the tab closes, at most 24 h, wiped when the phone is unpaired). This replaces the 25 Dec "names and numbers only" rule for the tab copy only. Tests in 2A cover it: a paired viewer gets its rows back after a reload, and nothing after unpairing or 24 h.