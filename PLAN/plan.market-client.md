# Plan: agent-market client in claude-manager

Status: ready once the contract in `agent-market/PLAN/plan.market.md` §5 is frozen (phase P4a) and hire core (T1 of `plan.hire-divisions.md`) is merged. Codes against fixtures; live QA needs agent-market M1.
Branch: `feature/market-client`. Input: `agent-market/research/market.landscape.md` §5.

## 1. What the client does

Add one or more market base URLs, browse and search their catalogues (also offline from cache), **hire** an agent (verify, preview, copy into the pool as a custom role with `origin.source = "market"`), **update** it when a new version appears (never silently), react to **revocations**, and **fire** it. No claude-manager release is needed to get new agents.

The market's `agent.md` is byte-identical to what Claude Code loads; claude-manager maps it through the same hire mapping as plugin agents (`src/agents/agents.hire.ts`), so dropped keys (`hooks`, `mcpServers`, `permissionMode`), tier mapping and risk badges are shared code.

## 2. Config and local state

```ts
// config.json
markets?: { url: string; name: string; keyId: string; publicKey: string /* base64 Ed25519, pinned on add */; addedAt: string }[];
marketTelemetry?: boolean; // send install/uninstall events; default false
```

Under `appDir()/market/`:
- `<host>/catalogue.json` + `etag`: last `/v1/index` snapshot (agents, latest versions, revoked list), fetched-at time.
- `blobs/<sha256>`: downloaded `agent.md` bodies (content-addressed; verified before write).
- `icons/<sha256>.png`: cached icons, served to the dashboard by the local server.
- `install-id`: random 128-bit id, created on first market use; sent as `X-Install-Id` so the market can count unique installs without IPs.
- `<host>/token`: optional personal API token (file mode 0600; never logged, never sent to any other host).

Lockfile: the `origin` record on the custom role (`{source:"market", ref:"host/author/slug", version, upstreamSha256, hiredAt}`). One source of truth; nothing to drift.

## 3. Protocol use (contract owned by `plan.market.md` §5)

| Step | Call |
|---|---|
| Add | `GET <url>/.well-known/agent-market.json` → `apiVersion`, `name`, `signingKeys[]`, `minClientVersion`. Refuse `apiVersion` ≠ 1 or our version < `minClientVersion`. Show name + key fingerprint, owner confirms, key pinned (TOFU). |
| Browse | `GET /v1/agents?q=&category=&tag=&sort=&cursor=&limit=` (paginated; dashboard default 24) |
| Detail | `GET /v1/agents/{author}/{slug}` |
| Hire | `GET /v1/agents/{author}/{slug}/versions/{v}` (signed manifest) then `GET …/file` |
| Refresh | `GET /v1/index?since=<etag>` (delta incl. `revoked[]`) |
| Counts | `POST /v1/agents/{author}/{slug}/events` only when `marketTelemetry` is on; downloads are counted server-side on `…/file` anyway |

Fetch rules (`market.fetch.ts`): HTTPS only (except `http://127.0.0.1`/`localhost` for development), 10 s timeout, response size caps (index 5 MB, manifest 16 KB, file 256 KB, icon 100 KB), redirects only to the same host, JSON parsed into validated shapes (no pass-through), errors carry market host + path + status.

## 4. Verify and install (hire from market)

1. Fetch manifest `{id, version, sha256, size, tools, createdAt, keyId, signature}`.
2. Verify Ed25519 `signature` over the canonical manifest bytes (`plan.market.md` §5.3) with the pinned key (`crypto.subtle.verify("Ed25519", …)`, built into Bun). Unknown `keyId` → refuse with "market key changed; re-add the market to trust the new key" unless the well-known lists it as rotated and signed by the pinned key.
3. Download the file; check `size` and `sha256`. Mismatch → refuse, nothing written.
4. Parse frontmatter; refuse if its `tools` differ from the manifest `tools` (declared = enforced); refuse a missing `tools` field.
5. Preview dialog: same as the plugin hire preview plus market data (author, version, licence, downloads, rating, "reported" flag) and the warning "Agents run with your tools. Review before hiring." Full prompt is viewable before confirming.
6. Confirm → store blob, write `customRoles[name]` with `origin`, assign divisions chosen in the dialog, run install. Local name = `slug`; on clash `slug-author`, then `-2`.
7. Catalogue cache marks it installed.

Name rules: reject names with `/`, `..`, `:`, or failing `ROLE_NAME`; files are only ever written by the install flow into the agents dir.

## 5. Updates and revocation

- Refresh: host tick every 6 h (`market.refresh.tick.ts` registered in `host.wiring.ts`), plus on Market page open (if older than 5 min). ETag-based; failure keeps the cache and shows "stale since …".
- **Update available** (newer version, not yanked): badge on the pool card and Market "Installed" tab. Update dialog shows prompt diff and tools diff; tools grew → red confirm. If the local copy was edited (prompt/description/tools hash ≠ `upstreamSha256`), offer **Take upstream** (backs up the local version to `appDir()/backups/agents/<name>-<ts>.md`) or **Keep mine** (moves `upstreamSha256` to the new version, keeps local text). Never auto-apply in v1.
- **Revoked** (version or whole agent in `revoked[]`): add the name to `disabledRoles` (removed from every rendered roster on the next install, which runs immediately), append event `market.revoked` with the reason, show a red banner with "Fire" and "Re-enable anyway" (owner-only, logged). Pinned to a revoked version with a safe newer one → offer update.

## 6. Fire

`claude-manager fire <name>` / pool card action: remove from every roster, then:
- unedited (rendered body hash equals the hire-time hash) → delete config entry and file;
- edited → confirm; back up the rendered file to `appDir()/backups/agents/`, then delete.
Send an `uninstall` event only when `marketTelemetry` is on. Fire never contacts the market otherwise.

## 7. UI: Market page `#/market`

- Header: market switcher (added markets + "Add market"), search box, category and tag filters, sort (downloads, updated, rating), "stale" banner when offline.
- Grid of cards: icon (local cached PNG or curated icon id rendered with the existing `lucide-react`), title, summary, author, downloads, rating, risk badges from `tools`, "Installed vN" or "Update" chip.
- Detail panel: purpose, tools (plain words, red for risky), required Claude Code version, author + verified badge, created/updated dates, licence, versions list, download count, rating, latest comments (read-only, "Comment on the market" link opens the market page in a new tab), Hire / Update / Fire.
- Tabs: Browse, Installed (hired-from-market agents with update/revoked state), Markets (list, key fingerprint, remove, telemetry toggle, token status "logged in as …").
- States: empty market, no markets yet ("Add a market URL"), loading skeleton, error with host, read-only mode, phone width, light/dark.

Images are served through `GET /api/market/icon/<sha256>` from the local cache so the dashboard CSP does not have to allow remote origins.

## 8. CLI

```
claude-manager market add <url> [--yes]
claude-manager market rm <url|name>
claude-manager market list
claude-manager market search <query> [--market <name>] [--limit 20]
claude-manager market show <author/slug> [--market <name>]
claude-manager market login <url> --token-stdin      # paste a token created on the market website
claude-manager market update [<name>] [--yes]
claude-manager hire market:<author/slug>[@version] [--market <name>] [--as <name>] [--division <id>…] [--yes]
claude-manager fire <name> [--yes]
```

`--yes` never skips the tools-grew confirmation for updates unless `--accept-new-tools` is also given.

## 9. Tasks

Wave 1: M1, M2 parallel. Wave 2: M3, M4 parallel. Wave 3: docs (writer).

### M1 protocol, verify, cache (coder, sonnet)
**Owns** `src/market/market.types.ts`, `market.fetch.ts`, `market.verify.ts`, `market.cache.ts`, `market.config.ts` (config read/write of `markets`), `test/fixtures/market/` (copied from the shared contract fixtures).
**Tests** `test/market.verify.test.ts`, `test/market.fetch.test.ts`, `test/market.cache.test.ts` (local `Bun.serve` fake market):
- good manifest + file verifies; one flipped byte in file → refuse; signature by an unknown key → refuse; rotated key signed by the pinned key → accepted;
- oversize response aborts at the cap; cross-host redirect refused; `http://` non-local refused;
- ETag 304 keeps cache; offline → cache returned with `stale: true`.

### M2 hire/update/fire from market (coder, sonnet)
**Owns** `src/market/market.hire.ts`, `market.update.ts`, `market.revoke.ts`, `src/commands/market.command.ts`, hire command extension for `market:` refs (coordinate: `src/commands/hire.command.ts` is T1's; M2 adds one dispatch line after T1 merges), `src/events/events.log.ts` (`market.revoked`, `market.update` templates only).
**Tests** `test/market.hire.test.ts`, `test/market.update.test.ts`, `test/market.command.test.ts`:
- manifest tools ≠ frontmatter tools → refuse; `hooks` dropped;
- name clash → `slug-author`; path-traversal names refused;
- update with grown tools requires `--accept-new-tools`; edited local copy → backup written on Take upstream;
- revoked → in `disabledRoles`, event appended, roster render omits it;
- fire unedited deletes file; fire edited writes a backup first.

### M3 server API + refresh tick (coder, sonnet; wave 2)
**Owns** `src/server/market.api.ts`, `src/server/market.types.ts`, `src/server/api.routes.ts` (register line), `src/host/market.refresh.tick.ts`, `src/host/host.wiring.ts` (one interval line; serialise with J3 if in the same wave).
**Tests** `test/dashboard.market.test.ts`: list proxies with pagination; icon route serves only cached sha256 names with `image/png` and `nosniff`; writes blocked in read-only; refresh tick swallows nothing (failure logged with host).

### M4 Market page (coder, sonnet; wave 2)
**Owns** `src/web/pages/market.page.tsx`, `src/web/components/market.card.tsx`, `market.detail.tsx`, `market.hire.dialog.tsx` (reuses the risk-badge component from `agent.hire.dialog.tsx`), `market.markets.tab.tsx`, `src/web/app.routes.tsx`, `shell.sidebar.tsx` (serialise with hire-divisions T3 / jobs J4).
**Tests** `test/web.market.test.tsx`: card shows risk badge for Bash; installed chip; revoked banner; empty states; no nested interactive elements.

## 10. QA (tester; local agent-market M1 on 127.0.0.1 and an isolated `CLAUDE_CONFIG_DIR`)
1. `market add http://127.0.0.1:<port>`; fingerprint shown; Market page lists seeded agents.
2. Hire one from UI; file on disk equals the blob; card badge "Hired from market".
3. Publish v2 with an extra tool on the market; refresh; update dialog demands the red confirm.
4. Yank v2 on the market; refresh; agent disabled, banner, event.
5. Stop the market; Market page shows cache with "stale"; hire of a cached version still works.
6. Fire edited and unedited copies; backups as specified.
7. Light/dark, 375 px, keyboard. Close the browser and stop the market afterwards.

## 11. Risks

| Risk | Mitigation |
|---|---|
| Malicious prompt passes every check | Tools least-privilege + badges, full prompt preview, revocation, honest copy; no "safe" wording |
| Key compromise at the market | Pinned key, rotation only via a statement signed by the old key, revoked list; client refuses unknown keys |
| Format drift (new Claude Code frontmatter keys) | Allowlist of kept keys in one place (`agents.hire.ts`), unknown keys dropped and listed |
| Contract drift between repos | Shared fixtures (P4a) checked into both repos; M1 tests run against them |
| Telemetry privacy | Off by default; install id is random, not tied to the account unless the owner logs in |
| Offline/stale cache shows revoked agents as fine | Stale banner; revocations apply on the next successful refresh; hire refuses versions in the cached revoked list |
