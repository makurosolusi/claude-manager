# claude-manager feedback server

An open inbox for feature ideas, bug reports and questions that managers send with `claude-manager feedback`. Anyone can submit; the server only stores. Readers hold a token with a project scope, list the items of their projects, claim one (atomically), release, resolve and comment. Bun + Elysia + `bun:sqlite`. It is a separate project: it is not part of the claude-manager build, tests or release.

## Environment

| Variable | Required | Meaning |
| --- | --- | --- |
| `FEEDBACK_ADMIN_TOKEN` | yes | The admin token: everything, all projects. At least 16 characters. |
| `FEEDBACK_DEVICE_TOKENS` | no | Legacy. Comma-separated `name:token` pairs. Submit is open now, so these only fill the machine name when the report has none. Drop it once every machine runs the new client. |
| `FEEDBACK_PAGE_TOKEN` | no | At least 24 characters. When set, `GET /` also needs `?t=<value>` (fallback next to Cloudflare Access). |
| `PORT` | no | Listen port on `127.0.0.1` (1-65535, default 3001; empty or invalid stops the start; the panel sets it). |
| `FEEDBACK_TRUSTED_IP_HEADER` | no | Peer relay only: name of the header your proxy sets with the real client address (e.g. `cf-connecting-ip`), trusted only when the request comes from a loopback or private address. Without it `x-forwarded-for` is walked from the right, skipping private addresses and Cloudflare's ranges (see below); you normally need nothing. |
| `FEEDBACK_DATA_DIR` | no | Database folder (default `./data`). The panel needs the default. |

The server refuses to start with a missing or malformed admin token (the message names the variable, never the value). Generate tokens with `openssl rand -hex 24`. There are no other required variables: the hash salt is generated once and kept in the database, and every limit is a named constant in `src/config.ts`.

## API

All JSON. Errors are `{ error, code? }` (400, 401, 403, 404, 409, 413, 429, 503). Reader and admin routes use `Authorization: Bearer <token>`.

**Submit (no auth)**
- `POST /v1/feedback`: `{ kind: bug|idea|question, title (<=120), body? (<=8000), cmVersion?, os?, fingerprint?, clientId? (<=64, A-Za-z0-9_-; a retry returns the first answer and counts nothing), project? (<=80 of A-Za-z0-9._~-, opaque key), projectName? (<=80, display), machine? (<=64), sender? (16-64 of A-Za-z0-9_-, a random install id) }` returns `{ id, duplicate }`. An open item (`new`/`claimed`) of the same project with the same fingerprint gets `count + 1` and the body as an occurrence. A bad or old Authorization header is ignored (a legacy device token only fills `machine`); submit never answers 401. Only salted hashes of `sender` and the address are stored. The address comes from `cf-connecting-ip`, then the first `x-forwarded-for`, then `x-real-ip`, then the socket. These headers can be faked if the origin is reachable without Cloudflare: keep the origin private, behind Cloudflare Access or the tunnel.
- Checks, in order: stopped (503 `stopped`), body over 64 KiB (413), invalid (400), repeat of a `clientId` (earlier answer), over 30 per hour per address (429 `rate-limited`, `Retry-After`), blocked sender/address/project (answered like an accept, 200 `{ id: <next id>, duplicate: false }`, nothing stored, the block's `hits` grows), paused (503 `paused`, `Retry-After: 3600`, message), over 1000 stored per UTC day (503 `full`, `Retry-After` to midnight). The per-address counter is in memory and resets on restart.

**Reader (reader token, or the admin token with scope `*`)**
- `GET /v1/me`: `{ name, projects, owns, admin }`.
- `GET /v1/inbox?project=a,b&status=new|claimed|done|mine&before=&limit=`: newest first, limit 1-200 (default 50), `{ items, nextBefore }`. Item: `{ id, kind, title, status, project, projectName, machine, cmVersion, count, labels, claimedBy, claimedAt, createdAt, updatedAt }`. Without `status`, spam and trashed items are left out. No hashes are ever shown.
- `GET /v1/inbox/:id`: the item plus `body, os, note, occurrences[], comments[]`.
- `POST /v1/inbox/:id/claim`: 200 the item; 409 `{ code: "taken", claimedBy }` when someone else holds it; 403 `{ code: "not-owner", owners }` when the project has owners and you are not one. The first reader to claim an item of an unowned project becomes its owner.
- `POST /v1/inbox/:id/release`: only the holder (or admin). `POST /v1/inbox/:id/resolve` `{ note? }`: the holder, or anyone allowed to claim a still-new item. `POST /v1/inbox/:id/comments` `{ body (<=2000) }`.
- Visible means: the scope has `*`, lists the project, or the token owns it. Items without a project (old ones) are visible to `*` only. Anything else answers 404. While the inbox is stopped, reader tokens get 503 (the admin token still works).

**Admin (admin token)**
- `POST /v1/admin/tokens` `{ name, projects: [key|"*"] }` returns `{ id, name, projects, token }` once with `cache-control: no-store`; only a hash is stored. `GET /v1/admin/tokens` lists them without secrets. `DELETE /v1/admin/tokens/:id` revokes, releases that token's claims and drops its ownerships.
- `GET /v1/admin/owners`, `PUT /v1/admin/owners/:project` `{ tokens: [names] }`.
- `GET|PUT /v1/admin/intake` `{ state: open|paused|stopped, projects?, message? }`: pause refuses submits (all, or the listed projects); stop also refuses reader routes; open clears both.
- `GET|POST|DELETE /v1/admin/blocks` `{ kind: sender|ip|project, value | raw, note? }`: `value` is the stored hash (or the project key); `raw` is hashed by the server.
- Items (console, all admin token only; items are `{ id, kind, title, status, project, machine, cmVersion, os, count, labels, note, claimedBy, claimedAt, trashedAt, createdAt, updatedAt, groupId, category, priority, assignedTo }`):
  - `GET /v1/admin/items?q=&status=&kind=&project=&machine=&label=&category=&priority=&assignedTo=&groupId=&sort=createdAt|updatedAt|count&order=asc|desc&limit=&cursor=` returns `{ items, nextCursor }`. `q` searches title and body; limit 1-200 (default 50); pass `nextCursor` back as `cursor` with the same sort and order. Trashed items are left out unless `status=trash`. The list has no body.
  - `GET /v1/admin/items/:id` returns the full item (with `body`, `device`, `fingerprint`, `clientId`); 404 when unknown.
  - `PATCH /v1/admin/items/:id` `{ title?, body?, status?, labels?, kind?, note?, category?, priority?, assignedTo? }` (at least one; `null` clears a triage field; status `new` on a spam item undoes the spam guess, audited as `spam-undo`) returns the full item with `body`, `device`, `fingerprint`, `clientId`.
  - `POST /v1/admin/items/bulk` `{ ids (1-500), action: status|label|trash|restore|delete-forever, status? | label?, remove? }` returns `{ action, affected }`; one statement per call. `delete-forever` only takes items already in the trash. `POST /v1/admin/items/restore` `{ ids }` returns `{ restored }`.
  - Items trashed through the legacy `PATCH /v1/feedback/:id` restore to `new` (no previous status is kept). `olderThanDays` is 1 or more.
  - Trash is a soft delete: `status` becomes `trashed`, `trashedAt` is set and the old status is kept for restore. Items trashed for more than 30 days (`TRASH_KEEP_DAYS`) are purged by a sweep at start and every hour.
  - `POST /v1/admin/clean` `{ filter, dryRun }`: the filter is `q, status, kind, project, machine, label, category, priority, assignedTo, groupId, olderThanDays` (at least one; not the trash). `dryRun: true` (the default when omitted) returns `{ dryRun, count, samples (max 20) }`; `dryRun: false` moves the matches to the trash (`{ dryRun, trashed }`), it never deletes.
  - `GET /v1/admin/export?<same filters>`: streamed NDJSON (`application/x-ndjson`), one full item per line, read in batches; includes trashed items unless a status is given. No sender or address hashes.
  - `POST /v1/admin/import`: a JSON array or NDJSON (the export format), at most 1000 items (413 `too-many` otherwise), body up to 8 MiB. Returns `{ added, skipped, invalid }`. An item is skipped when its `clientId` is already stored, or, with no `clientId`, when its export `id`, title and `createdAt` match a stored item. New items always get new ids.
  - `POST /v1/admin/items/merge` `{ into, ids (1-500) }` folds the items of `ids` into `into` (same project, none trashed; else 404 or 409): counts add up, their reports and occurrences become occurrences of `into`, the newest title and body win (the replaced text of `into` is kept as an occurrence), the sources go to the trash in the same group, marked `merged_into`. Returns `{ merged, count, item }`; audited as `merge`. Restoring a merged source (restore, bulk or PATCH) answers 409 `merged`.
  - Triage on submit (inside the submit transaction, never slows it past a bounded check): the new item is compared with at most 500 open items of the same project (Jaccard on lowercase word sets of title and the first 1000 body characters, at most 80 words each); a score of 0.6 (`SIMILAR_THRESHOLD`) or more puts it in the best match's group (`groupId` is the id of the group's first item). Category (`bug, crash, ui, perf, docs, idea`) and priority (`p1`-`p3`) come from keyword and stack-trace tables in `src/triage.classify.ts`; a stack trace or the word "crash" gives `crash` and `p1`. More than 3 distinct non-local link hosts (`SPAM_MAX_LINKS`; never for a text with a stack trace), or 8 earlier near-identical reports (Jaccard 0.9, `SPAM_BURST_SIMILARITY`) from one address in 10 minutes (`SPAM_BURST_MAX`, `SPAM_BURST_MINUTES`), sets status `spam` (audited, never deleted by the server; it still gets its group and assignee). If triage itself fails, its writes roll back and the item stays a plain `new` one (a warning without report text is logged). The first owner of the project becomes `assignedTo`. Then the enabled rules run in creation order, each use audited as `rule:<id>`.
  - `GET /v1/admin/rules?limit=&after=` returns `{ rules, nextAfter }` oldest first (the order they run in). `POST /v1/admin/rules` `{ match: { project?, kind?, textContains?, category? }, action: { category?, priority?, assign?, status: "spam"?, label? } }` (each needs at least one key; at most 200 rules, else 409) returns the rule. `PATCH /v1/admin/rules/:id` `{ enabled }`, `DELETE /v1/admin/rules/:id`. All audited.
  - `GET /v1/admin/stats` returns `{ windows: [7, 30], total, byStatus, byCategory, byPriority, byProject }`, each row `{ key, d7, d30 }` (items created in the last 7 and 30 days; one grouped query per breakdown; projects capped at 50).
  - `GET /v1/admin/audit?itemId=&limit=&before=` returns `{ entries: [{ id, at, actor: admin|system|rule:<id>, itemId, action, detail }], nextBefore }`, newest first.
  - `GET /v1/admin/suggestions` returns `{ suggestions: [{ id, label, count, filter }] }` (spam older than 14 days, done older than 90, new untouched for 180; only those with items). `filter` goes straight into `POST /v1/admin/clean`.
- Legacy: `GET /v1/feedback?status=&since=&before=&limit=`, `GET /v1/feedback/:id` (with sender and address hashes, for blocking) and `PATCH /v1/feedback/:id` `{ status: new|claimed|done|spam|trashed (or the old accepted|duplicate|rejected), note? }`.

**Open**: `GET /health` `{ ok, version }`; `GET /` the owner console (a React app: list with search, filters, sort and bulk actions; detail with editing and copy as Markdown or JSON; trash with Undo; clean-up with a preview and suggested clean-ups; group, category, priority and assignee in the list and detail with filters; merge from the selection; rules (also "make a rule like this" from an item); stats; an audit tab in the detail; intake pause/stop and blocks; import and export; reader tokens), with `GET /app.js` and `GET /app.css`. The files hold no data. The console asks for the admin token, keeps it in `sessionStorage` (this tab only), sends it as `Authorization`, and signs out on a 401. No cookies and no CORS headers. Every console response carries `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`; report text is rendered as React text only. With `FEEDBACK_PAGE_TOKEN` set, `GET /` needs `?t=`.

Statuses: `new`, `claimed`, `done`, `spam`, `trashed`.

### Peer relay (0.6.0)

An encrypted mailbox so managers on different devices can chat. The relay stores only ciphertext and routing (sender, recipient, message id, nonce, size); it cannot read or forge a message. There is no password, token or environment variable to set: a device registers an Ed25519 public key and the server derives its id from the key (first 10 bytes of the sha256, Crockford base32, 16 characters). Everything is under `/v1/peers/*`; all of it stops while intake is `stopped`.

Every call except `register` is signed. Headers: `x-cm-device` (the id), `x-cm-time` (Unix milliseconds) and `x-cm-sig` (canonical base64 of the 64-byte Ed25519 signature over `v1\nMETHOD\npath?query\ntime\nsha256hex(body)`; padding must be exact). The time may differ from the server clock by 5 minutes at most, and a signature is accepted once (a repeat is `401 replayed`; the memory of seen signatures never evicts a live entry, so a device over its quota of 600 per 10 minutes, or a full cache, gets `503 busy`). 401 codes: `unauthorized` (unknown device and bad signature look the same, so the answer never says whether an id exists; a client that gets it registers, which is idempotent, and retries once), `stale`, `replayed`.

Shared formats the client must follow: **box binding** `boxSig` = the device's Ed25519 signature of the UTF-8 text `v1|<deviceId>|<boxPub base64 as sent>`; peers verify it with the device's `signPub` (and `deviceIdOf(signPub) == id`) before encrypting to `boxPub`, so a compromised relay cannot swap keys. **Invite proof** = hex HMAC-SHA256 keyed by the `secretHash` text over `v1|accept|<inviter>|<acceptor>`. The card is sealed with a key derived from the secret by HKDF, not from `secretHash`.

- `POST /register` `{ signPub, boxPub, boxSig, name (<=40) }` (keys: canonical base64 of 32 raw bytes), signed with the key it names; `boxSig` is verified. Registering again updates the name and `boxPub`. 20 per address and hour; at most 10,000 devices (`503 relay-full`).
- `POST /invites` `{ secretHash (sha256 hex of the secret), card (<=4096, sealed by the client) }`: valid 24 h, at most 10 open per device, keyed per device. `POST /invites/accept` `{ inviter, proof }`: the raw secret is never sent. Links the caller to the inviter once and returns `{ device: { id, name, signPub, boxPub, boxSig }, card }`; every failure is one `404 invalid-invite` (10 failures per address and hour, then 429).
- `GET /links`: the linked devices with `lastSeen` (presence), `boxSig` and `blocked`; this is the only directory. `GET /devices/:id`: one device's card, only for yourself or a linked device (else 404). `DELETE /links/:id` unlinks and drops the queue between the two.
- `GET /blocks?after=<id>` (100 per page, `{ blocked, next }`), `POST /blocks/:id` (at most 200 per device, else `429 too-many-blocks`), `DELETE /blocks/:id`: a blocked sender still gets "accepted" for each message, which is dropped.
- `POST /messages` `{ messages: [{ to, id (8-64 of A-Za-z0-9_-), v, n, ct }] }`, 1-20 per call, `n + ct` at most 64 KiB (base64 characters), only to linked devices; returns `{ results: [{ id, to, ok, error? }] }` with `error` one of `not-linked`, `invalid`, `too-large`, `rate-limited`, `queue-full` (2000 per recipient), `sender-queue-full` (200 from one sender to one recipient), `relay-full` (relay-wide caps: 20,000 messages or 128 MiB queued; when full, expired messages are purged first, an unexpired message is never dropped). The caps bound the disk the relay can take, so feedback intake keeps the rest. 300 messages per device and hour (429 with `Retry-After` when already used up). A repeated id from the same sender is stored once.
- `GET /inbox?wait=<seconds>` returns up to 100 unacknowledged messages `{ seq, id, from, to, v, n, ct, at }`, oldest first. With none queued it waits up to `wait` seconds (at most 25, `RELAY_LIMITS.waitMaxS`, to stay under proxy timeouts) and returns as soon as one arrives; at most 2 parked waits per device and 200 in total, else `429 too-many-waits` with `Retry-After`. `POST /ack` `{ seqs }` deletes delivered messages.
- Messages not acknowledged within 14 days and invites past 24 h are deleted (hourly sweep; the inbox already hides expired messages).

Shared-capacity fairness: one sender may keep at most 1000 messages / 16 MiB queued across all recipients (`sender-quota`, and `429` when nothing in the call was accepted) and send 2000 messages per UTC day (`429 daily-quota`); a device over its share of the replay cache (600) gets `429 quota`, and at most 2 long-polls per device share the global 200. Devices that never linked to anyone and were idle for 7 days are removed by the hourly sweep, so abandoned registrations cannot fill the 10,000-device cap. Queue totals are running counters (recomputed from the table at start), so a send does not sum the queue.

**For the client (T3): the relay can forge an invite accept**, because it sees the accept request and stores both devices' cards. The client must therefore not trust the accept result alone: the joiner sends the inviter, end to end (through the sealed channel or as a relay message the relay cannot alter), a proof signed with the joiner's Ed25519 key over `(invite id = secretHash, inviter id, joiner id)`, and the inviter verifies it against the joiner's `signPub` (and `deviceIdOf(signPub) == joiner id`, and `boxSig`) before it trusts the link. A link without that verified proof is not trusted.

Client address for the relay's per-address limits: client-sent headers are not trusted by default. The socket address is used; only when it is loopback or private (a proxy on this machine or network) may a header speak for the client: the one named by `FEEDBACK_TRUSTED_IP_HEADER` (optional; set it to what your proxy overwrites, e.g. `cf-connecting-ip` behind Cloudflare), otherwise `x-forwarded-for` is walked from the right, skipping loopback/private addresses and Cloudflare's published ranges (embedded in `src/peers.ip.ts` from https://www.cloudflare.com/ips-v4 and ips-v6, fetched 2026-12-18; the variable is the override if they change); the first address left is the client, and entries to its left (client-controlled) are never reached. This works for cloudflared, nginx behind Cloudflare and direct. Request logs redact device ids in `/links`, `/blocks` and `/devices` paths.

Limits are named constants in `src/peers.config.ts`. Tables (migration v7): `peer_device`, `peer_link`, `peer_invite`, `peer_block`, `peer_msg`.

## Develop

```sh
cd feedback-server
bun install
bun test
FEEDBACK_ADMIN_TOKEN=... bun start      # data in ./data/feedback.db
```

## Build

The console source is in `console/` (React and Tailwind, the look copied from claude-manager 3.22.1 into `console/theme.css`, nothing imported from the root project). `bun run build:console` bundles it into `console/dist/` (not committed); `src/console.route.ts` imports the three files as text, so they end up inside the compiled binary. Every `build:*` script and `bun start` run it first, and `bun test` builds it when it is missing (rerun `bun run build:console` after you change `console/`).

```sh
bun run build:android      # dist/app, aarch64 ELF, interpreter /system/bin/linker64 (the hosting panel on the phone)
bun run build:linux-arm64  # dist/app-linux-arm64 (glibc)
bun run build:local        # dist/app-local, for this machine
```

Check the Android build: `file dist/app` must say `ELF 64-bit LSB ... ARM aarch64 ... interpreter /system/bin/linker64`.

## Deploy on the phone's hosting panel (cm-feedback.malikkurosaki.com)

1. In the panel, create a site (name e.g. `cm-feedback`), domain `cm-feedback.malikkurosaki.com`, no database. The panel assigns `PORT`.
2. Env for the site (site page, then "Save and restart"): `FEEDBACK_ADMIN_TOKEN`, optionally `FEEDBACK_PAGE_TOKEN` (and the legacy `FEEDBACK_DEVICE_TOKENS` until every machine is updated). Do not set `PORT`.
3. Health check path: `/health` (expect 2xx/3xx).
4. Upload `dist/app` in the site's Deploy card. The panel stores it as `app` and runs it with no arguments. State lives in the site's `data/` (the database); back it up with the panel's backup.
5. Upgrading from 0.1.0 (migration v4 runs on first start and keeps every item; `accepted` becomes `claimed` by `owner`, `duplicate`/`rejected` become `done` with that label): back up in the panel first, keep the old binary as `app-0.1.0`, upload, check `GET /health` says the version you built (0.3.0 adds migration v5, which only adds `trashed_from` and indexes and fills in missing trash dates; 0.5.0 adds migration v6, which only adds the triage columns `group_id`, `category`, `priority`, `assigned_to`, `merged_into` and the `rule` and `audit` tables; 0.6.0 adds migration v7, which only adds the five `peer_*` relay tables and touches no existing table; rolling back to any earlier binary is safe), then send a test report with no auth (`curl -X POST <url>/v1/feedback -H 'content-type: application/json' -d '{"kind":"question","title":"deploy check","project":"deploy-check"}'`, expect 200) and mark it `spam` with `PATCH`.
6. Rollback: upload the old binary again. Migration v4 only adds columns and tables, so the old code runs on the new database (old clients without a token get 401 again and keep their reports queued). Restore the backup only to undo the status mapping.
7. Readers: create a token with `POST /v1/admin/tokens` (read the admin token from a file, not the command line) and store it on the machine as `cm-feedback-reader`. The admin token goes in as `cm-feedback-admin`. Deploy the server before the client release.

## Protect the page with Cloudflare Access

Only `GET /`, `/app.js` and `/app.css` are meant for a browser (the console). The API paths use bearer tokens and must stay reachable without a login.

1. Cloudflare Zero Trust, Access, Applications, Add, Self-hosted.
2. Application domain `cm-feedback.malikkurosaki.com`, no path (whole host).
   Add a second self-hosted application for the same host with paths `/v1` and `/health`, and give it one policy with action **Bypass**, include Everyone. Cloudflare applies the more specific path first.
3. On the main app add an Allow policy for the owner's email only.
4. Optional second layer: set `FEEDBACK_PAGE_TOKEN` and open `https://cm-feedback.malikkurosaki.com/?t=<token>`.

Not verified here: the exact Access path-rule behavior; check it once from outside (`curl -i https://cm-feedback.malikkurosaki.com/v1/feedback` must answer 401 from the app, not a Cloudflare login page).

## Panel rules this server meets

Single ELF arm64, no arguments, `PORT` from env on `127.0.0.1`, `GET /health` 200 without auth, exits 0 on SIGTERM (closes the database first), logs one line per request on stdout (method, path, status; never query strings, headers or tokens), writes only under `./data`.
