# T-565 Telegram page and widget: plan

**Goal:** a "Telegram" page in the nav showing the owner↔bot conversation in a Telegram-like UI, plus an Overview widget. It works with zero setup: recording is always on, with safe caps.

## 1. Stored today, and what is missing
- `telegram.db` (`telegram.db.ts:17-48`): `tg_outbox` rows are deleted once sent (`telegram.store.ts:46`). `tg_sent` keeps dedupe → message_id, no text, for 7 days (`:5`, `:74`). There is no message table.
- `follow.json`: 6 exchanges per manager, 200 chars each, masked, dropped after 7 days (`telegram.follow.ts:17-23`).
- Inbound: owner text goes only into the manager transcript under the Telegram label (`telegram.inbound.ts:117`). Photos are refused (`:198`). Replies and forwards aren't kept.
- Outbound media: sent directly with no record (`telegram.photo.ts:75-94`). Direct sends (test, token and pairing notices: `telegram.host.verbs.ts:156`, `telegram.token.ts:98`) are not recorded; that gap is accepted.
- Masking: queued text is masked at write and again at send (`telegram.outbox.ts:112`, `:147`), using `createRedactor` (`telegram.redact.ts`).
- Missing for a chat view: sent text, received text, media copies, reply links, delivery state, search.

## 2. Data
New file `~/.claude-manager/telegram/history.db`, folder 0700, file 0600, WAL.
- `openTelegramDb(path, migrations = MIGRATIONS)` gains a `migrations` parameter; the version check uses `migrations.length`.

Schema v1, idempotent:
```sql
CREATE TABLE IF NOT EXISTS tg_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL,
  dir TEXT NOT NULL CHECK (dir IN ('in','out')), kind TEXT NOT NULL, text TEXT NOT NULL DEFAULT '',
  tg_first INTEGER, tg_last INTEGER, reply_to INTEGER, media TEXT, buttons TEXT,
  forwarded INTEGER NOT NULL DEFAULT 0, via_dashboard INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'sent');
CREATE INDEX IF NOT EXISTS tg_messages_at ON tg_messages(at);
CREATE INDEX IF NOT EXISTS tg_messages_tg ON tg_messages(tg_first);
```
- No backfill. History starts at upgrade.
- Media copies: `telegram/media/<id>.<ext>`, file 0600, written with async `Bun.write`. The extension comes from a fixed type list: png, jpg, webp, gif, mp4, webm. Any other type gets no copy.
- Retention, checked on the host tick:
  - text: 90 days or 5,000 rows;
  - media: 30 days or 300 MB in total, oldest first;
  - text is cut at 16,000 chars.

Types in `src/telegram/telegram.verbs.types.ts`:
```ts
export interface TgHistoryMedia { type: "photo"|"video"|"animation"|"document"; name: string; bytes: number; file: string|null } // null = not kept
export interface TgHistoryItem { id: number; at: string; from: "owner"|"bot"; kind: TgKind|"message"|"command"; text: string;
  replyTo: { id: number; from: "owner"|"bot"; text: string }|null; media: TgHistoryMedia|null; buttons: string[];
  forwarded: boolean; viaDashboard: boolean; status: "received"|"sent"|"dropped" }
export interface TgQueuedItem { id: string; at: string; kind: TgKind; text: string; attempts: number }
export interface TgHistoryPage { messages: TgHistoryItem[]; more: boolean; queued: TgQueuedItem[]; linked: boolean; bot: { name: string; username: string }|null; hostDown?: true }
"telegram.history": { args: Keyed & { before?: number; after?: number; limit?: number; q?: string }; result: TgHistoryPage };
"telegram.note": { args: Keyed & { text: string }; result: { status: "queued" } | { status: "not-linked" } };
```
- `messages` are in ascending id order. `limit` defaults to 50, maximum 100.
- `q`: up to 100 chars, `LIKE` with `%` and `_` escaped, matched on the text and the media name. With `q` the result is a filtered list.
- `queued` is filled only when `before` is absent. It is read from `tg_outbox`; `last_error` is never exposed.
- `replyTo` is the row where `reply_to BETWEEN tg_first AND tg_last`, with its text cut to 120 chars.

HTTP, in new `src/server/telegram.history.api.ts`:
- `GET /api/telegram/messages?before|after|limit|q` returns `TgHistoryPage`, with `Cache-Control: no-store`. When the host is down it answers 200 with `{ hostDown: true, messages: [], queued: [], linked: false, bot: null, more: false }`.
- `POST /api/telegram/messages {text}` (up to 3500 chars, `SEND_TEXT_MAX`) calls `telegram.note`. That pushes `{ kind: "other", urgent: true, dedupe: "note:<uuid>" }`, and the recorder marks `via_dashboard`.
- `GET /api/telegram/media/:file`, where `file` must match `^\d{1,12}\.(png|jpg|webp|gif|mp4|webm)$`. The path is `join(telegramDir(), "media", file)`; nothing else from the client is used. It is served with `fileResponse` and `rangeAsk` (`files.download.range.ts:18,24`). Headers: `Content-Type` from the extension list, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'`, `Cache-Control: private, max-age=86400`. A missing file returns 404 and the UI shows "not kept".
- Live updates: the page polls `after=<lastId>` every 5 s and the widget polls every 30 s (`startVisiblePoll`, `poll.visible.ts:22`), as `peers.chat.tsx:11` does. No SSE or WebSocket.

## 3. Privacy and safety
- Text is masked before storage. Sent text comes from the outbox, which already masks it; received text and captions go through `redact` in the recorder.
- Access rule:
  - agents get 403;
  - this computer and the ssh tunnel are allowed (`ownerPlace`, `telegram.api.guard.ts:33`);
  - paired phones are allowed via `deviceOf` (`devices.store.ts:203`), the same rule as `refusePeers` (`peers.api.ts:64-69`);
  - anything else gets the `localOnly()` answer.
- Both host verbs require the dashboard key (`requireDashboardKey`, `telegram.host.verbs.ts:90`).
- The policy hook already blocks agents from `/api/telegram*` (`policy.telegram.ts:29`) and from the folder (`:44`). Add `history.db`, `history.db-wal`, `history.db-shm` and `media` to `STATE_FILES` (`:59`) so globs are caught too.
- No token, chat id or `last_error` is ever returned. Media is only what was already sent to Telegram.

## 4. UI spec
Page `#/telegram`, nav item in the System group after Messages, lucide `Send` icon.
- **Header:** sticky bar with a `bg-primary` circle holding the bot's initial, the bot name and @username, and a status line: "Linked · listening", "Not linked" or "Host stopped". Use LiveDot if T-563 has shipped, else a tone-colored dot. Then a Search icon button and a Settings link to `#/settings/telegram` (size-11 below sm).
- **List:** `role="log"`, `aria-label="Telegram conversation"`, `bg-muted/30` background, column `CHAT_COLUMN` (`workspace.layout.ts:5`).
  - Each day is a wrapper; its date pill (`sticky top-2 z-10 rounded-full bg-background/90 px-2.5 text-xs shadow-sm`) gives the sticky date header with pure CSS. Labels: Today, Yesterday, then the local date.
- **Bubbles:**
  - Owner, right: `bg-primary text-primary-foreground rounded-2xl rounded-br-md`.
  - Bot, left: `bg-card border rounded-2xl rounded-bl-md`.
  - Width: `max-w-[88%]` below sm, `sm:max-w-[70%]`. Text wraps with `[overflow-wrap:anywhere]`.
  - Runs from the same sender within 5 min sit closer together; only the last one has the tail.
  - Corner meta (`text-[11px] opacity-70 tabular-nums`): time, then a state. Owner messages show ✓✓ (received here). Bot messages show a clock while queued, ✓ once sent, and a red "Not sent" when dropped. Dashboard notes add "from dashboard".
- **Media:**
  - photo or gif: `<img loading="lazy">`, `max-h-80 rounded-xl`; a click opens it in a new tab.
  - video: `<video controls preload="metadata" playsInline>`; an mp4 animation is `muted loop autoPlay`.
  - document: a chip with the name and size.
  - not kept, or a received photo: a `bg-muted` box saying "Photo not kept".
- **Reply quote:** at the top of the bubble, `border-l-2 border-current/60 pl-2 text-xs`, with the sender and one clamped line. A click scrolls to the quoted message and flashes a ring around it.
- **Other markers:** a "Forwarded" label; buttons shown as disabled chips titled "Answer in Telegram"; `failed` messages get a `border-l-tone-danger`.
- **Jump to newest:** a round ChevronDown button at the bottom right, shown when more than 300 px from the bottom, with a count of new messages. The view auto-sticks when already at the bottom. Older messages load through a sentinel near the top that fetches `before=<firstId>` and keeps the scroll position; a "Load older" button is the fallback.
- **Search:** the bar filters the list and shows "N matches", with the match marked by `<mark>`. Esc or Clear goes back to the latest messages.
- **Composer:** a sticky auto-growing textarea (1–6 rows) with the placeholder "Note to your phone (sent by the bot)" and a Send icon button (size-11).
  - Enter sends on a fine pointer. On a coarse pointer Enter is a newline.
  - A counter appears from 3,000 chars.
  - It is disabled, with the reason shown, when Telegram is not linked or the host is down.
- **States:** existing `EmptyState` (`empty.state.tsx:27`) for not linked (action "Set up Telegram" → `#/settings/telegram`), empty ("No messages yet. Send /status to your bot."), host down (Retry) and no search results (Clear search). Loading shows 3 skeleton bubbles; errors use `couldnt()` with Try again.
- **Widths:** at 280 and 390 the page uses `px-2`, header text is truncated, nothing scrolls sideways, and touch targets are at least 44 px. On desktop the column is 760 px, centered.
- **Theming:** only existing tokens, so light and dark both work; check contrast of the link color in owner bubbles. Animations use `motion-safe:` only.
- **Widget:** dock card `telegram`, title "Telegram", placed after `threads` (`DOCK_CARD_IDS`, `workspace.layout.ts:28`).
  - Collapsed meta: "14:05 · <40-char snippet>", or "Not linked".
  - Body: the last 3 messages as compact bubbles (2-line clamp, media shown as an icon and label), then a link "Open Telegram" → `#/telegram`. When not linked, a compact EmptyState with "Set up". Poll every 30 s, `limit=3`.
  - Expanded view (`dock.expanded.body.tsx`): the full `TelegramChat`.

## 5. Steps and parallel split
**Group A: storage and host.** Lands its types first; B and C start once they are in.
- A1. `src/telegram/telegram.verbs.types.ts`: the types and verbs above, added to `TELEGRAM_VERBS`. `src/host/host.types.ts:243`: add `telegram.history` to `SHUTDOWN_SAFE_VERBS`.
- A2. `src/telegram/telegram.db.ts`: the `migrations` parameter. New `src/telegram/telegram.history.ts`:
  - schema, `createHistory({ db, redact, now, log, mediaDir })`;
  - `record(...)`, `list(args)`, `prune(now)`;
  - the handlers for both verbs (`requireDashboardKey`).
  - If it passes 300 lines, split the media copy and prune into `telegram.history.media.ts` (new).
- A3. Hook points:
  - `telegram.types.ts`, `TgMessage`: add optional `reply_to_message?: { message_id: number }` and `photo?`/`video?`/`animation?`/`document?: unknown`.
  - `telegram.inbound.ts`: new dependency `record?`, called first in the owner branch of `onMessage` (`:196`), commands included. A received photo is recorded as media with no file.
  - `telegram.photo.ts:75`: call `d.record?` after a successful `deliver`, with `f.bytes`, `f.mime` and the message id.
  - `telegram.contracts.ts` `OutboxDeps`: add `onDropped?(row)`. Call it in `telegram.outbox.ts:100`.
  - `telegram.host.ts`: open history.db, and record in `onSent` (`:172`). Pass the new dependencies to inbound and photos, add `history.prune` to the tick (`:276`), and add the handlers (`:284`). Keep the additions under 10 lines.
- A4. `src/policy/policy.telegram.ts:59`: the new state files.
- Tests:
  - `test/telegram.history.test.ts` (new): record and mask, paging `before`/`after`, `q` escaping, reply lookup, retention caps, media only for allowed types, key required.
  - Extend `test/telegram.db.test.ts`, `telegram.inbound.test.ts`, `telegram.outbox.test.ts`, `telegram.host.photo.test.ts`, `policy.telegram.test.ts`.

**Group B: server.**
- B1. New `src/server/telegram.history.api.ts` with the 3 routes, the access rule, and an injectable host caller, following `makeTelegramModule` (`telegram.api.ts:58`).
- B2. Register it in `src/server/api.routes.ts:156`. The existing prefix handling already extends the request timeout (`telegram.api.guard.ts:26`).
- B3. `src/control/ops.catalog.ts`: add `EXEMPT { POST /api/telegram/messages, "owner only, dashboard only: a note to the owner's own phone; a manager uses telegram send" }`.
- B4. `test/fs.guard.test.ts`: needs an `ALLOWED` entry only if `statSync` is used. Prefer `Bun.file().size` and `lastModified`.
- Tests: `test/telegram.history.api.test.ts` (new): agent 403; local, tunnel and paired device allowed, others refused; host down answers 200; bad media name 404; `../` refused; Range answers 206; headers present.

**Group C: web.**
- New files:
  - `src/web/lib/telegram.history.client.ts`: fetch and send, plus pure helpers `dayLabel`, `groupRuns`, `mediaUrl`, `nearBottom`;
  - `src/web/components/telegram.bubble.tsx`;
  - `src/web/components/telegram.chat.tsx`: list, separators, jump button, load older, search;
  - `src/web/components/telegram.composer.tsx`;
  - `src/web/pages/telegram.page.tsx`;
  - `src/web/components/workspace.dock.telegram.tsx`.
  - Components stay at or under about 150 lines each.
- Edits:
  - `app.routes.tsx:94`: the route;
  - `shell.routes.ts:38`: the nav item;
  - `icon.map.ts:34`: `telegram: Send`;
  - `workspace.layout.ts:28,31`: id and title;
  - `workspace.dock.tsx:73`: the card;
  - `dock.expanded.body.tsx:33`: the expanded case;
  - `src/features/features.registry.ts:39`: `pages: ["/telegram"]`, plus the word "riwayat telegram";
  - `docs/dashboard.md` and `CHANGELOG.md`.
- Tests:
  - `test/telegram.history.client.test.ts` (new);
  - `test/web.telegram.page.test.tsx` (new): sides, ticks, separators, quote, media, empty states, composer disabled;
  - `test/web.dock.telegram.test.tsx` (new);
  - update `test/shell.routes.test.ts` and `test/web.workspace.dock.widgets.test.tsx` if they pin the lists.

No file appears in two groups.

## 6. Commands
- A: `bun test test/telegram.history.test.ts test/telegram.db.test.ts test/telegram.inbound.test.ts test/telegram.outbox.test.ts test/telegram.host.photo.test.ts test/policy.telegram.test.ts`
- B: `bun test test/telegram.history.api.test.ts test/control.parity.test.ts test/fs.guard.test.ts`
- C: `bun test test/web.telegram.page.test.tsx test/web.dock.telegram.test.tsx test/telegram.history.client.test.ts test/features.map.test.ts test/guide.examples.test.ts test/web.layers.test.tsx test/shell.routes.test.ts`
- All groups: `bunx tsc --noEmit`, or `claude-manager test --changed`.

**QC:**
- 280, 390 and 1440 px, light and dark: no horizontal scroll, the composer stays visible with the phone keyboard open, the date header sticks.
- Send a note and see it go clock → ✓.
- Media shows inline and a video can seek.
- An agent `curl` to the API is denied.
- A phone can read the history.

## 7. Risks and rollback
- History is now stored on disk. It is masked, kept in the 0700 folder agents can't reach, and capped.
- Storage growth is bounded by the caps.
- Inbound photos are not downloaded (no `getFile`).
- T-563 T4 also edits `workspace.dock.tsx`, so Group C rebases after it.
- Rollback: revert the code. An older binary ignores `history.db`. Delete `history.db` and `media/` to wipe the history.


## 8. Owner questions: manager decisions (2026-12-19)
- Composer sends a note to the owner's phone (recommended).
- Retention: text 90 days; media 30 days / 300 MB.
- Paired phones may read the history (they are the owner's own devices).
