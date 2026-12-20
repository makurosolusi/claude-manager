
# T-592 Phase 3: Activity "All", unified Inbox, dead-code sweep

**Goal:** Activity opens on one merged timeline. Inbox opens on one conversation list. Home's leftover code is removed.

**Constraints:** no new `/api` route and no new dependency. A fresh install looks the same as today (Inbox still hidden). Old URLs and `open` keep working. Phones at 280/390 px with 44 px touch targets.

**Assumptions:** the owner's "setuju semuanya sampai 3" covers this UI. Phases 1–2 are on main (1232224d).

## Recommendation
- **Activity All is merged in the browser.** The 4 sources already page newest-first:
  - audit: `page`/`size`/`total`, `policy.audit.query.ts:20`
  - decisions: `before`/`next`, `decisions.client.ts:24`
  - reminder history: `before`/`next`, `reminder.history.tsx:25`
  - answers: one list, `answers.log.tsx:80`

  A pure "safe floor" merge shows only items newer than the oldest loaded item of any source that still has more. So nothing older can turn up above an item already shown. This avoids a new route and its 4 tests, and it keeps each route's privacy masking (`policy.api.ts:65`).
- **Inbox is a new page `/inbox`** (tab "All"). It is built from `fetchThreads`, `fetchReview("waiting")` and `fetchPage({limit:1})`. The one server change is an extra field, `lastAt`, on `/api/peers/threads` (`peers.api.ts:141`); today the list is sorted by creation date only (`peers.thread.ts:33`).

## Data shapes
```ts
// src/web/lib/activity.feed.ts (new)
export const FEED_SOURCES = ["notices", "decisions", "answers", "reminders"] as const;
export type FeedSource = (typeof FEED_SOURCES)[number];
export type FeedItem = { key: string; at: string } & (
  | { source: "notices"; group: NoticeGroup } | { source: "decisions"; record: DecisionRecord }
  | { source: "answers"; answer: AnswerRow } | { source: "reminders"; line: HistoryLine });
export interface SourceState { items: FeedItem[]; done: boolean; error?: string }
export function mergeFeed(s: Partial<Record<FeedSource, SourceState>>, shown: readonly FeedSource[]): { items: FeedItem[]; more: FeedSource[] };
export function shownSources(p: URLSearchParams): FeedSource[];   // ?show=a,b ; missing/invalid/empty = all
export function daySections(items: readonly FeedItem[], now: number): { key: string; label: string; items: FeedItem[] }[]; // reuse dayKey/dayLabel, telegram.history.client.ts:58,61
// src/web/lib/inbox.conversations.ts (new)
export interface Conversation { id: string /* "t:<thread>" | "w:<thread>" | "telegram" */; kind: "thread" | "waiting" | "telegram";
  title: string; detail: string; lastAt: number | null; unread: number; waiting: number; paused: boolean; muted: boolean; threadId?: string }
export function buildConversations(i: { threads: readonly PeerThread[]; waiting: readonly ReviewItem[]; telegram: TgHistoryPage | null }): Conversation[];
export const conversationHref: (id?: string) => string; // hashHref("/inbox", { c: id })
// PeerThread (peers.client.ts:36) gains: lastAt?: number | null
// shell.routes.ts: export const INBOX_PATH = "/inbox"; NavTab.hideWhenEmpty?: PresenceKey | readonly PresenceKey[]; badge: "needs" | "reminders" (drop "notices")
```
`mergeFeed` rules:
- The floor is the newest "oldest loaded `at`" among shown sources that are not done.
- A source with nothing loaded yet holds the whole feed back.
- A source with an error counts as done and gets a note with "Try again".
- `more` lists the sources whose oldest item sets the floor.
- Answers without an `at` are left out of All; they still show in the Answers view.

## Group A: Activity All
**A1** `src/web/lib/activity.feed.ts` (new, about 90 lines): the types above. Adapters:
- `fromAudit` uses `groupNotices` (`notice.detail.ts`) on each page.
- `fromDecisions`, `fromReminders` and `fromAnswers` wrap the existing records.
- Keys: `n:`, `d:`, `a:<kind>:<id>`, `r:<at>-<id>-<i>`.

**A2** `src/web/components/answers.log.tsx`: move the fetch and the rows out of `AnswersLog` (lines 76-82) into `export function useAnswerRows(requests, names, tick): { rows: AnswerRow[]; error: string | null }`. `AnswersLog` then uses it, with the same output as today.

**A3** `src/web/components/reminder.history.tsx`: move the `<li>` (lines 43-50) into `export function ReminderChangeItem({ h })`. The list uses it, with the same output as today.

**A4** `src/web/lib/policy.audit.query.ts:26`: `auditHref(s, range, path = NOTICES_PATH, extra: Record<string,string> = {})`, with `extra` going first in `hashHref`. `src/web/components/protection.notices.tsx:29,31`: a new prop `extra?` is passed to `auditHref`, so filtering What happened keeps `source=notices`.

**A5** `src/web/components/activity.all.tsx` (new, about 140 lines): `ActivityAll({ tick })`.
- **Loading:** fetch the first page of each shown source:
  - audit: `getJson<AuditResponse>("/api/policy/audit", { since: sinceFor("all"), page, size: 50 })`, done when `page*size >= total`
  - decisions: `fetchDecisions({}, before)`
  - reminder history: `getJson(REMINDER_HISTORY_PATH, { before })`
  - answers: `useAnswerRows(useInbox().requests, useDeviceNames(), tick)`
  - A change of `tick` resets everything.
- **Chips:** a `role="group"` labelled "Show" holding 4 `<button aria-pressed>` with the labels What happened / Decisions / Answers / Reminders. They are `flex-wrap`, `min-h-11 sm:min-h-8`, and write `?show=` with `location.hash`. Turning off the last chip means "show all".
- **Feed:** a `<section>` per day with an `<h3>` (Today / Yesterday / date) and a `<ul className="divide-y">`. Rows:
  - notices: `<NoticeRow>` (Open chat link inside)
  - answers: `<AnswerItem>` (Open chat and effect links)
  - decisions: a small local `DecisionItem`: worker avatar, `DECISION_BADGE` label, summary and reason. It links to "Open chat" `#/managers/<id>` when there is a `managerId`, otherwise "All decisions" `#/logs?source=decisions`.
  - reminders: `<ReminderChangeItem>` plus "Open reminders" `#/reminders?q=<id>`
  - Each row has a `ToneBadge` naming its source. Links use `max-sm:min-h-11`.
- **Paging:** `useShowMore(items)` plus `<ShowMore>` while `left > 0`. Once `left === 0` and `more.length > 0`, a Button "Show more" loads the next page of each source in `more` (in parallel), then calls `more()`.
- **Empty:** an `EmptyState` "All quiet", with the line "What agents did, managers' decisions, your answers and reminder changes show here." There is no text box, so the "Search loaded…" pattern is not needed.

**A6** `src/web/pages/logs.page.tsx`:
- `SOURCES` gets `["all","All","Everything, newest first: what happened, decisions, your answers and reminders."]` first.
- `logSource` defaults to `"all"`.
- In `LogSources`, the All link has no `source`. The others use `source=id`, and the range is carried only when the current view is notices.
- `logsHrefFromActivity`: an unknown or missing tab becomes `source=notices`, keeping the range.
- Render `<ActivityAll tick={dataVersion} />` for all, and `<WhatHappened {...props} path={LOGS_PATH} extra={{ source: "notices" }} seen />`.

**Tests:**
- new `test/activity.feed.test.ts`: floor holds back older items; done releases them; an error is excluded; `shownSources` parsing; `daySections` labels
- `test/web.logs.page.test.ts`: lines 11-21 and 25-28 change to default "all", `#/logs?source=notices…` and the All link `#/logs`; add a static render of the chips
- Command: `bun test test/activity.feed.test.ts test/web.logs.page.test.ts test/web.logs.links.test.ts test/web.policy.audit.test.ts test/web.policy.test.ts $(ls test/*remind*hist* 2>/dev/null) && bunx tsc --noEmit`

## Group B: Inbox, nav model, CLI and docs
**B1** `src/server/peers.api.ts:141`: add `lastAt` from `SELECT MAX(at) AS at FROM messages WHERE thread_id = ?` (the index `messages_thread` covers it), `null` when a thread has no messages. `src/web/lib/peers.client.ts:36`: add `lastAt?: number | null`. Test: `test/peers.api.test.ts:232` adds `lastAt: expect.any(Number)`.

**B2** `src/web/lib/inbox.conversations.ts` (new, about 80 lines):
- `buildConversations`: waiting items attach to their thread (`waiting++`, `lastAt` = the later of the two). A waiting item with no thread becomes `w:<thread>`, titled with `senderLabel`. Telegram appears only when `linked && !hostDown`, with `lastAt` from the last of `chatRows`. Sort by `lastAt` descending, nulls last, then by title.
- `loadConversations()` uses `Promise.allSettled`. A `local-only`/`unpaired` refusal from peers sets `refused` for that part; other failures go into `failed[]`.

**B3** `src/web/components/inbox.list.tsx` (new): a `<ul>` of `<a href={conversationHref(id)} aria-current>` rows, `min-h-11`.
- Each row: an initial in a circle, the title (bold when unread), `RelativeTime`, an unread pill (`aria-label "N unread"`), a `ToneBadge warning` "Waits for review", and "Muted" / "Paused" text.
- **No message text in the list (privacy).** Titles are plain React text.

**B4** `src/web/pages/inbox.page.tsx` (new, about 120 lines): `InboxPage({ dataVersion, params })`.
- **Layout:** header "Inbox", described as "Every conversation in one place, newest first. Friends' messages wait for your review." `md:grid-cols-[minmax(16rem,22rem)_1fr]`. Below `md`, it shows either the list or the pane, and the pane has a "Back to all" link (`min-h-11`).
- **Polling:** `startVisiblePoll(load, MESSAGES_POLL_MS)`.
- **Pane by `?c=`:**
  - thread: `<ThreadView id onClose=… />` (`peers.chat.tsx:105`). When `waiting > 0`, a banner above it says "N messages wait for your review" with a link `#/messages`.
  - waiting: a text pane plus an "Open Review" link to `#/messages`, so nothing is delivered from here.
  - telegram: `<TelegramView/>` (`telegram.page.tsx:81`) in `h-[min(70dvh,40rem)] min-h-80`.
- **Nothing opens on its own** (opening a thread can mark it read). The desktop placeholder says "Pick a conversation".
- **States:** refused everywhere gives `<RemoteOnly what="Inbox"/>`. No conversations gives an `EmptyState` with a link to `#/contacts`.

**B5** `src/web/lib/shell.routes.ts`:
- Inbox item `path: INBOX_PATH`. Tabs: `{ path: INBOX_PATH, label: "All", hideWhenEmpty: ["peers","telegram"] }`, then Messages, Contacts and Telegram as they are.
- `shownTabs` hides a tab only when every listed key is `false`.
- Drop `"notices"` from the badge union (line 10).
- `showRange` (line 115) becomes `path === "/logs" && params?.get("source") === "notices"`.

`src/web/app.routes.tsx`: add `path === "/inbox"` → `InboxPage`. `src/web/lib/nav.live.ts:22`: the key becomes `INBOX_PATH`. `src/web/components/shell.sidebar.tsx:56` and `shell.section.tabs.tsx:13`: use `INBOX_PATH` from `shell.routes`.

**B6** `src/web/lib/palette.sources.ts`: `OLD_NAMES["/inbox"] = "conversations chats percakapan pesan"`.

`src/control/open.links.ts`:
- new `PAGE_INFO["/inbox"]` (what: "Inbox, All: every conversation, friends' messages, manager threads and Telegram, newest first"; command `peers list`)
- `/logs` tabs become `["all","notices","decisions","answers","reminders"]`
- remove `inbox` from `ALIASES` (it is a page now)

`src/features/features.registry.ts:46`: the peers pages gain `"/inbox"`. Docs: `docs/dashboard.md` lines 12 (All, `?source=notices`, `?show=`) and 23/28 (Inbox All), plus a `CHANGELOG.md` entry.

**Tests:**
- new `test/web.inbox.test.tsx`: `buildConversations` cases; list markup (unread, Waits for review, `min-h-11`, no message text); `renderPage("/inbox")`; All hidden only when peers and telegram are both false
- update:
  - `shell.routes.test.ts` lines 31, 51, 83-85, 139
  - `messages.page.test.tsx` lines 120-122
  - `tab.status.messages.test.ts` lines 30-32
  - `web.telegram.page.test.tsx` line 30
  - `open.command.test.ts` lines 73 and 81
  - `web.nav.sections.test.tsx`
  - `palette.nav.test.ts`
- Command (after rebasing on A): `bun test test/web.inbox.test.tsx test/peers.api.test.ts test/peers.mute.test.ts test/shell.routes.test.ts test/messages.page.test.tsx test/tab.status.messages.test.ts test/web.telegram.page.test.tsx test/web.nav.sections.test.tsx test/palette.nav.test.ts test/open.command.test.ts test/features.map.test.ts test/control.parity.test.ts test/guide.examples.test.ts && bunx tsc --noEmit`

## Group C: Dead-code sweep
**C1 Delete:**
- `src/web/pages/home.page.tsx` (no importer; `app.routes.tsx` has none)
- `src/web/components/home.view.tsx`, `home.feed.tsx`, `home.teams.tsx`, `home.card.tsx`
- `src/web/lib/home.draft.ts`
- `test/web.home.test.ts`, `test/web.home.draft.test.ts`

Keep `home.workers.ts` (`managers.page.tsx:8`).

**C2** Move `openHref` (`home.card.tsx:49`) into `src/web/components/managers.peek.tsx`, its only importer (line 4), with its `managerHash`/`workspaceHref` imports.

**C3** `src/web/lib/notices.unread.ts`: remove `useUnreadNotices` and its imports (no caller is left). Keep `seenAt`/`markSeen`. `src/web/lib/icon.map.ts:34`: remove `home: House` (only `home.view.tsx:92` used it) and the `House` import if it is then unused.

**C4 Tests:**
- new `test/web.managers.activity.test.ts`: move the tests that still matter from `web.home.test.ts` (activityOf/firstLine lines 32-51, createThrottle 53-65, openHref 75/77 imported from `managers.peek`, "only Logs marks notices as seen" 154-159, MemoryProjectList 161-168)
- cut the Home parts: `web.wp2.review.test.tsx` lines 6 and 139-145; `web.wp2.managers.test.tsx` 7-8 and 107-122; `web.qc.live.working.test.tsx` 9 and 52-57; `web.live.working.test.tsx` 6 and 102-110
- Command: `bun test test/web.managers.activity.test.ts test/web.wp2.review.test.tsx test/web.wp2.managers.test.tsx test/web.qc.live.working.test.tsx test/web.live.working.test.tsx test/web.policy.test.ts && bunx tsc --noEmit`, then a Grep for `home\.(page|view|feed|card|teams|draft)` in src and test, which must find nothing.

## Parallel split (no file in two groups)
- **A:** `activity.feed.ts` (new), `activity.all.tsx` (new), `answers.log.tsx`, `reminder.history.tsx`, `policy.audit.query.ts`, `protection.notices.tsx`, `logs.page.tsx`; tests `activity.feed` (new), `web.logs.page`.
- **B:** `peers.api.ts`, `peers.client.ts`, `inbox.conversations.ts` (new), `inbox.list.tsx` (new), `inbox.page.tsx` (new), `shell.routes.ts`, `app.routes.tsx`, `nav.live.ts`, `shell.sidebar.tsx`, `shell.section.tabs.tsx`, `palette.sources.ts`, `open.links.ts`, `features.registry.ts`, `docs/dashboard.md`, `CHANGELOG.md`; the B tests listed above.
- **C:** the deleted files, `managers.peek.tsx`, `notices.unread.ts`, `icon.map.ts`; the C tests listed above.
- **Merge order:** A, then C, then B. B's `open.command` test line 81 needs A's `logSource("all")`.

## Risks and rollback
- `#/logs` now opens All. Old `#/activity` and `?tab=` links go to `?source=notices`. `policy.page.tsx:21` "View in Logs" lands on All, which includes notices.
- Merged paging: page drift on audit offsets when new rows arrive is handled by de-duplicating keys. A slow source holds the feed in "Loading" until it answers; an error releases it.
- Inbox: on a fresh install it stays hidden (All hides when both peers and telegram are false). Unknown means shown. The waiting count moves to the `/inbox` key.
- Privacy: no new text surface. Telegram is masked server-side (`telegram.history.api.ts:81`). Peers responses are not masked today (existing gap, out of scope).
- Rollback: each group is one revert. For Inbox alone, drop the All tab from `shell.routes.ts`, which brings back the Messages-first Inbox.

## Questions for the owner
1. Should the Inbox tab be called "All" or "Conversations"? The plan uses "All".
2. Should friends' waiting messages be approved or rejected inside the Inbox pane? The plan links to Messages › Review instead.
3. Should All follow the time-range picker? The plan says no; only What happened does.

Backlog (side finding): `/api/peers` thread titles and messages are not masked in privacy mode.
## Manager decisions (2026-12-20)
1. The Inbox tab is called "All" (matches Activity "All"; short on phones).
2. Waiting friends' messages link to Messages › Review from the Inbox pane; no inline approve/reject yet (keeps the review flow in one audited place; reversible later).
3. The All feed does not follow the time-range picker.
4. Inbox shows `/api/peers` thread titles and messages, so group B masks them in privacy mode (same rule as Telegram history), instead of leaving it to the backlog.
