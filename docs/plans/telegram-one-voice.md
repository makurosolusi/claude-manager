# Plan: Telegram news only through Central

Owner order: Malik, 24 Dec, "Ya, bangun seperti itu" (T-1286 neighbour, task #508). Central is the only voice for news; direct only for his decisions, emergencies and answers to him.

**Recommendation:** put one gate at the single `push` wrapper, `src/telegram/telegram.host.ts:193`. Each direct road states a `why`. An item from a project manager or the app without one goes to a new `central_news` table, and the app bundles it without a model. With no Central on the host, the gate passes everything as today.

## 1. Roads today (paths under `src/telegram/telegram.*` unless noted)

| Road | Kind | Verdict |
|---|---|---|
| Router echoes, `/apps` `inbound.ts:138`, `apps.ts:89,110` | other | direct (`ROUTER_SENDER`, file untouched) |
| Replies, `/more` `relay.ts:139,195,337` | other | direct: answer |
| Later turns of a followed manager `relay.ts:260` | done | first one direct, rest bundled |
| His message still waits `watchdog.ts:55,59`; skipped `host.ts:197`; voice failed `voice.send.ts:121` | other | direct: answer |
| Approvals, questions `notify.ts:162-187`; policy inbox `:230`; browser `:277`; profile `profile.ts:86` | approvals, questions | direct: ask |
| Peer message `notify.ts:290` | questions | request/unanswered direct; answer bundled |
| Manager stopped `notify.ts:240,246` | failed | crash-loop, startup-failed, crash-unsafe, or Central itself: direct emergency; rest bundled |
| Sleep mode `notify.ts:209,215` | summary | changed by a manager: direct; own change/expiry: held |
| Node reports `notify.ts:264,268` | by report | approval/ask direct; rest bundled |
| Milestones `milestone.ts:221` (nodes only) | done | ask direct; rest bundled |
| `telegram_send` `send.ts:112` | done | direct if he asked (point 5), else bundled |
| Photo/video `photo.ts:123,132` (**upload bypasses the outbox**) | approvals | same; bundled as name and caption |
| Voice note `host.ts:345` (own path) | – | direct: order |
| Connection, disk, memory `ownerAlert` `host.ts:342` | done | direct: emergency |
| Job and update alerts `host/host.timers.ts:102` | done | bundled |
| Job `ownerText` `host/job.tick.ts:163`; reminders `promises.ts:107,115` | done, other | direct: order |
| Promised tasks done `promises.ts:126`; profile digest `profile.ts:93` | done, summary | bundled |
| Morning, AFK summary, quiet digest `notify.ts:225,319,303` | summary | direct: he switched them on |
| Pairing, test, dashboard note `host.verbs.ts:141`, `history.ts:263` | other | direct: his action |
| Node offline fallback `nodes/nodes.telegram.ts:109` | – | unchanged emergency, outside the gate |
| `central_report` `host/central.ts:151` | – | done bundled; others held for Central |

Reason texts on the page:
- waiting: "Menunggu rangkuman berikutnya"
- central: "Central menilai dulu"
- off: "Jenis kabar ini Anda matikan"
- own: "Perubahan Anda sendiri"
- stale: "Telegram tidak terhubung selama 24 jam"
- failed: "Tidak sampai: ditolak Telegram"
- settled: "Sudah beres sebelum terkirim"

The last two are set when the outbox gives a queued message up: its `direct` row, or every row of its bundle, becomes held and never waits again.

## 2. Gate and data
- `OutItem.why?: "ask" | "emergency" | "answer" | "order"`.
- New `telegram.gate.ts`:
  - `route(item)` decides and records. Photos call it before uploading.
  - `offer(item): PushResult | "central"` is `route` plus the outbox. `push` is true for `queued` and `central`.
- Order: no Central, or sent by Central/router → direct; `why` → direct; `follow.awaits(id)` or `ownerAsked(id)` → direct; else store.
- `awaits`: he wrote to that manager within `FOLLOW_WINDOW_MS`, with at most one manager exchange since. A direct item passed this way is recorded with `follow.sent`.
- The gate prepends `senderPrefix` when the text lacks it; `ROUTER_SENDER` is exempt.
- If the store fails, send directly and log. Nothing is lost.
- `central_news` in tasks.db, `CREATE TABLE IF NOT EXISTS` like `tasks/tasks.db.ts:143`: `id, at, project_key, project, manager_id, kind, text` (masked, max 500), `state` (direct, waiting, bundled, held), `reason, dedupe UNIQUE, sent_at`. No backfill.
- Kept 30 days; waiting rows are never pruned.
- Page: `CentralOverview.news?` for the owner only, 100 newest, waiting first, in a "Kabar" section under "Diserahkan".

## 3. Bundling
- On the existing 60 s tick (`host.ts:325`): goes out 15 minutes after the first waiting row, at most every 2 hours. The last send is `MAX(sent_at)`, so a restart keeps it.
- Ten lines grouped by project, then "+N lagi di halaman Central". Sender is Central, dedupe `bundle:<last id>`.
- Quiet hours or sleep mode: waits, then goes on the first tick after.
- Unlinked for 24 hours: rows become held (stale), so linking later does not flood him.
- With a Central, news skips the notifier's in-memory hold (`notify.ts:158`), which a restart loses.

## 4. Central's copies
- Copies are rows only: no wake, no note, 0 tokens.
- Central reads them on demand in `central_overview`: the last 5 per project, replacing the in-memory map (`central.ts:82`), inside the existing 12,000-character cap.
- `central_report` still wakes it for ask, blocker and alert.
- If that wake is held or over the hourly cap, the row becomes waiting, so he still hears.

## 5. "Send this to my Telegram"
- `ownerAsked(id)` reads his captured words in `task_inbox` (`tasks/tasks.inbox.ts:50`): the newest row for that manager within 3 hours that mentions telegram and is not negated ("jangan", "don't").
- Requests Central delegates also count, because `moveInbox` re-homes the row.
- On a miss, the tool answers `to-central`, and the text goes in the next bundle.

## 6. Parts

**A. Store**
- Files: `tasks/tasks.db.ts`, new `host/central.news.ts` (`addNews, listNews, newsHeads, waitingNews, markNews, ownerAsked`), `host/central.ts`, `host/host.types.ts`.
- Tests: new `test/central.news.test.ts` (old database opens, prune, negation), `test/central.verbs.test.ts` (held wake becomes waiting).

**B. Gate and tags** (parallel with A; inert until C)
- Files: new `telegram.gate.ts` and `telegram.bundle.ts`; `telegram.{types,notify,relay,watchdog,promises,profile,voice.send,history,host.verbs,milestone,follow}.ts`.
- The gate takes the store as an injected interface. Milestone batches must not mix asks with news.
- Tests: new `test/telegram.gate.test.ts` (one case per table row, store failure, no Central), new `test/telegram.bundle.test.ts`; existing notify, notify.sleep, notify.nodes, relay, milestone, follow, promises.

**C. Wiring** (after A and B)
- Files: `telegram.{host,send,photo,verbs.types,send.answer,mcp}.ts`, `commands/telegram.command.ts`, `host/host.wiring.ts`, `host/host.timers.ts`.
- `ownerAlert` gains a third argument, `news`. Add the `to-central` status. Keep `telegram.host.ts` thin; it is already 400 lines.
- Tests: `test/telegram.{host,send,photo,video,command,apps}.test.ts`, `test/job.telegram.test.ts`.

**D. Page** (after A)
- Files: new `web/components/central.news.tsx`, `web/components/central.side.tsx`.
- Test: `test/web.central.page.test.tsx`.

**E. Prompts** (any time)
- `manager.prompt.ts:69`: news goes by `central_report`; `telegram_send` only when he asked.
- `central.prompt.ts:16`: done reports reach him bundled; do not repeat them.

Run `bun test <files>` and `bunx tsc --noEmit` per part.

**Undo:** revert C and sending is as before; the table stays unused. No setting or data changes.

## Open risks
1. **A node with its own bot but no Central still speaks for itself.** Silencing it safely needs the principal to confirm it has a Central and a linked Telegram. I suggest a follow-up; until then the rule is not complete on such nodes.
2. `host.wiring.ts` line numbers shifted between two of my searches, so someone may be editing it. Settle that before C.
3. Not verified: that `speakNote` runs only when he asked, and that a plain `crash` always restarts by itself. B checks the crash path (if not, crash is an emergency); C checks `speakNote`.
4. Messages flagged as questions are not captured (`tasks.inbox.ts:42`), so "bisa kirim ke Telegram?" may be bundled instead of sent at once.