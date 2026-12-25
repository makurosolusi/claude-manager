# Warn before a connection's quota runs out (T-1411)

Designed by the architect, checked by the manager on 2026-12-25. Nothing was run against the proxy. Start once T-1409 (pause a connection) is on main.

## Decided by the manager
- **Polling replaces the older rule.** `connections.types.ts` said proxy quota is not polled (owner order, 2026-12-12). On 2026-12-25 the owner asked to be told before the quota runs out and passed on `GET /v1/usage` for it. Change that comment and the "quota shows unknown" row in `docs/troubleshooting.md`.
- **Both warnings go out at once**, 80% too: a warning that waits in a news bundle comes too late. Existing quiet hours still apply.
- **The proxy's reset time is never shown as a promise** (in its default mode only an admin reset brings quota back).
- **Field names:** take them from the proxy's own answer or code, never guess. Until they are known, everything but `parseUsage` can be built.
- **Central account (5 h / 7 d):** the owner said yes on 2026-12-25; see below.

## Recommendation
Poll `/v1/usage` from the existing 60 s host tick, keep readings in the existing state file, and warn through the existing notice and Telegram paths.

Not chosen:
- **Header `x-ratelimit-remaining-tokens`**: only OpenAI-type or model-mapped connections pass our gateway (`gateway.server.ts:32`, `gateway.env.ts:34`). It also carries no limit, so no share.
- **Counting our own turns**: misses other users of the key and has no limit.

## Data
In `claude-connection.state.json`, extend `quotas[id]`. The new fields are optional, so no migration:
`ConnQuota & { fp; readings?: {at: number; used: number}[]; warned?: 80 | 95 }`
- Readings: at most one per 5 min, kept 3 h, dropped when `used` falls.
- `ConnEntryView.quota`: `"unknown" | { usedPct; left; limit; at }`. Existing fixtures stay valid. Fill it only when `readings` exist, so 429-only connections look as today.

## Flow (each minute)
1. **Candidates:** token entries, not paused, not `api: "openai"`, with a running chat or a live quota mark. One request per token + base URL.
2. **When to ask:** every 5 min; every 1 min from 70% used; a marked one every 5 min, first at the next tick.
3. **Unsupported** (3xx, 4xx or unreadable 200): silent, asked again after 6 h or on a new token. Network error or 5xx: next normal turn.
4. **Mark:**
   - At least 10% left: end it, then call the wiring's `onOk` (`connection.wiring.ts:193`), which resumes chats.
   - Under 5% left: `until = max(until, now + 15 min)`. The claimed reset cannot end it. If the address goes silent, it ends as in T-1409.
   - 5-10% left: unchanged, which avoids flapping.
5. **Warn:** when the level (80/95) is above `warned`. Save `warned` only if Telegram did not answer `"refused"`; retry after 10 min. A marked entry sets `warned` silently, because the switch notice already told him.
6. **Clear:** share more than 5 points under `warned` lowers it silently and withdraws the notice. Pause, removal or a new token also withdraws it.

## Files (one task; a split would share the types)
1. `src/claude/connections.types.ts`: the types above. Replace the comment at :155.
2. `src/claude/connections.state.ts`:
   - `noteQuota` (:122) must keep `readings` and `warned` for the same fp; today it overwrites the record.
   - Add `quotaRead(e, q, now): "back" | "held" | null`. It ends marks through `clearMarks(…, owner = true)`, not `recordResult`, which would fake a "last real call".
   - Add `quotaKept(e)` and `setQuotaWarned(e, level)`.
3. `src/host/connections.port.ts` and `test/connection.port.fixture.ts`: expose those three.
4. New `src/claude/connection.quota.ts`:
   - `parseUsage(body: unknown, now)`: the only place that knows field names. Finite numbers, limit > 0, used ≥ 0; ignores the reset time.
   - `fetchUsage(e, fetch)`: strip `/v1` as `gateway.detect.ts:8` does; only `x-api-key`; `redirect: "manual"`; 5 s timeout; `readJsonCapped(res, 64_000)` (`speech.http.ts:62`). Never log the body, headers or error text.
   - `runsOutAt(readings, limit, now)`: at least 3 readings over 30 min, at most 24 h ahead. `usage.speed.ts` does not fit: it imports React and depends on the reset time (:41).
5. New `src/host/connection.quota.watch.ts`: `QuotaWatch { tick(); dispose() }` with the flow and texts. No overlapping ticks.
6. `src/host/connection.wiring.ts`: build it, call `tick` in `expiryTick`, dispose it. Add `withdraw?` and `telegram(title, body, news?)`. Use `fileOnNode` on nodes. Notice code `quota:<id>`, action `CONNECTIONS_PAGE_VERB`. Raise it again once after a host restart, because notices live in memory.
7. `src/host/host.wiring.ts:293`: pass `withdraw` and `news`. 80% goes as news, 95% as an emergency.
8. `src/claude/connections.view.ts:57`: fill `quota`.
9. `src/web/lib/claude.connection.ts:139` and `claude.connections.row.tsx`: row line "Quota: 82% used, 720k left (14:05)". With a reading, the chip says "Quota used up" instead of the untrusted time.
10. Docs: `docs/configuration.md:154`, `docs/troubleshooting.md:70`, CHANGELOG.

Telegram (Indonesian, as in `outage.alert.ts`): "Kuota <name> sudah 80% terpakai, sisa 800 rb token. Perkiraan habis sekitar jam 14:20. Reset atau tambah kuotanya supaya chat tidak berhenti." Without a speed, the middle sentence is left out.

## Tests
- New `test/connection.quota.test.ts`: parser (valid, hostile, huge, zero limit), key only in the header, redirect not followed, no key in logs, forecast with and without enough readings.
- New `test/connection.quota.watch.test.ts`: 80 and 95 once each, also after a restart; jump to 95 gives one; refused Telegram retried; reset, raise and pause withdraw; intervals; idle means no request; 404 silent; one request for duplicates.
- Extend `connections.state`, `connection.ratelimit`, `connection.wiring`, `connections.view` and `web.claude.connections`: early end, held past the reset, lease lapse, 429 keeps `warned`.
- Run `bun test` on these files, then `claude-manager test --changed`.

## Risks
- Fast use can jump past 80% between checks; the 95% check runs each minute.
- Use by others while no chat runs here is seen only at the next chat.
- Another proxy's `/v1/usage` may mean something else; exact field names prevent false warnings.
- Rollback: revert the commit; old code ignores the new fields.

## Central account 5 h / 7 d (built)
The answer format below was read from the proxy's source. **It was not checked against the running proxy.**

`GET /v1/usage` → `{ used, limit: number | "unlimited", remaining: number | "unlimited", reset_in_seconds, reset_at, upstream: null | { five_hour, seven_day } }`, each window `null | { utilization (percent 0-100), resets_at }`.

- `used` and `limit` are tokens (input and output); in-flight requests are not counted. The token quota's `reset_at` is not reliable and is ignored.
- `upstream` or a window that is `null` is unknown, never 0: it changes nothing.
- A used-up key still answers 200. 401: invalid key. 403: token paused by the admin, asked again after 30 min. 429: blocked for another reason, asked again later, never a mark.
- Kept per route in the state file (`central[route]`), since all connections on a route share one central account. One warning per route and window at 80% and 95%; both windows at once are one message.
- Taken back quietly when the window has reset or is more than 5 points under, or when no active connection is left on the route. Never a mark or a failover.