# Telegram: one voice on linked computers (#518)

Follow-up to telegram-one-voice.md, open point 1. Decision: hand over to the principal's Central.

**Recommendation: A, hand over.** The principal tells the node "Central speaks here". The node's gate then files news as quiet outbox rows, and the principal's gate bundles them. If a row is not accepted within 2 h, the node sends it itself.
- **Rejected, B (node bundles locally):** smaller, but the node's bot stays a second news voice. It would also delay news for owners without a Central.
- **User's part:** nothing in either.

**Answers**
- **Learning it:** the principal writes `{"central":true|false|null}` on the ack stdin (`nodes.supervisor.ts:115`), first on connect, then on change (≤15 s). `null` means Telegram is still starting.
- **Validity:** it stays until `false` or the principal is unlisted. Acceptance per row is the proof, not liveness.
- **Offline:** once the oldest unaccepted row is 2 h old (`BUNDLE_GAP_MS`), the node bundles all of them and sets `tgSentAt`. The principal already skips those (`telegram.notify.ts:286`).
- **Old node:** ignores the line (`nodes.follow.ts:44-48`) and speaks as today.
- **Old principal:** acks without `central`, so the node goes direct and its rows are not marked taken.
- **Central page:** the usual news rows, under "node · project".

**Receipts, not acks (replaces the ack rule in the tasks below)**
- An ack only says a row arrived. The principal files a handed row in its news list and writes `{"took":[ids]}` before the ack; only that marks the row taken (`takeNews`, `nodes.news.ts`).
- Not filed (Telegram starting, dead token, no Central, a failed store) means no receipt, so the node sends the row itself after 2 h.
- A new connection repeats the receipts of the last 3 h, which covers a lost line.
- Each row is for one principal (`outbox.tgTo`): the first in `role.json` order whose Central speaks. `took` from any other changes nothing.
- Known left-over: a principal gone for more than 2 h right after a lost receipt may cause one double message, never a loss.

**Task 1: `src/nodes/`**
1. `nodes.db.ts`: add nullable `outbox.tg TEXT` and `followers.central INTEGER`, if missing, as at `:123`. No version bump or backfill.
2. `nodes.types.ts:72`: `tg?: "node" | "central"`. `nodes.inbox.ts:34` lets `"central"` through.
3. New `nodes.news.ts`:
   - `centralAbove(db): boolean` (a listed follower has central=1)
   - `setCentral(db, principalId, on)`
   - `handOver(db, {text, project?, managerId?, dedupe?}, now)`: kind `progress`, which wakes nobody (`nodes.types.ts:39`). Title is the first 120 characters of line 1, body the rest. Id is `news:<hash of dedupe>`, `INSERT OR IGNORE`.
   - `takeNews(db, rowid)`: `central` → `taken`
   - `overdueNews(db, now, maxAge)`: all unsent `central` rows once the oldest is overdue, else none
   - `markNewsSent(db, rowids, now)`
4. `nodes.outbox.ts`: `toItem` emits `tg` only for `central`. `repeatOf` and `guardProgress` (`:74,83`) add `AND tg IS NULL`, or handed-over news would block real progress reports.
5. `nodes.follow.ts:40`, listed principals only:
   - `central` key: store a boolean, then `takeNews(o.since)` (0 after a reset), which covers a lost ack.
   - Ack after a `central` line: `takeNews(ack)`.
   - Ack without one: `setCentral(false)`.
6. `nodes.supervisor.ts`, `nodes.host.ts`: optional `centralSpeaks?: () => boolean | null`. Write before the ack and on heartbeats; reset per connect.

Tests: new `test/nodes.news.test.ts`; extend `nodes.{follow,supervisor,inbox,outbox}`. Cover old peer on each side, lost ack, reset, `null`.

**Task 2: `src/telegram/`, `host.wiring.ts`, docs** (parallel; merge after Task 1)
1. `telegram.gate.ts:88`: optional `relay {on, add}`. With no Central and `relay.on()`, use the normal verdicts, but `keep` calls `relay.add` and direct items skip `store.add` (still `follow.sent`). `held:"off"` stays dropped.
2. `telegram.gate.wiring.ts`: `relay.on` = has role, `linked()` and `centralAbove`. `tick` sends overdue rows outside quiet hours via `bundleText`, 10 per message, `why:"order"`, dedupe by last rowid, then marks them. Expose `relays()`; close the db.
3. `telegram.notify.ts:285`: treat `tg:"central"` as `done`, without the "progress:" label.
4. `telegram.host.ts`: `centralSpeaks()` is `null` until `ready` settles, then `sendable() && !!centralOf(...)`; `false` in `offHost`. `:346` `hasCentral` also accepts `gate.relays()`.
5. `host.wiring.ts:303`: pass `centralSpeaks: () => tg?.centralSpeaks() ?? null`.
6. Update `docs/nodes.md:30,34` and open point 1 of the plan.

Tests: extend `telegram.{gate,gate.wiring,notify.nodes,milestone}`. Cover ask/emergency/answer direct, news handed over once, 2 h fallback, store failure direct.

Both: `bun test <files>`, `bunx tsc --noEmit`.

**Risks**
- A reconnect at the exact moment of the 2 h fallback can repeat one bundle.
- A handed-over milestone also shows as a second, already-read progress row in node reports.
- A second principal without Central no longer relays that news.
- Downgrading a node: rows not yet accepted reach node reports, not Telegram.
- Undo: revert both; the extra columns are harmless.

**Evidence:** read the gate, wiring, bundle, milestone, notify, follow, supervisor, inbox, outbox and db code. Not verified: live ssh behaviour.

**Owner questions:** none.