# claude-manager feedback server

Collects feature ideas, bug reports and questions that managers send with `claude-manager feedback`. Bun + Elysia + `bun:sqlite`. It is a separate project: it is not part of the claude-manager build, tests or release.

## Environment

| Variable | Required | Meaning |
| --- | --- | --- |
| `FEEDBACK_ADMIN_TOKEN` | yes | Bearer token of the claude-manager project manager (read and triage). At least 16 characters. |
| `FEEDBACK_DEVICE_TOKENS` | no | Comma-separated `name:token` pairs, one per device (send only). The name is stored as the item's `device`. Tokens at least 16 characters and unique. |
| `FEEDBACK_PAGE_TOKEN` | no | At least 24 characters. When set, `GET /` also needs `?t=<value>` (fallback next to Cloudflare Access). |
| `PORT` | no | Listen port on `127.0.0.1` (1-65535, default 3001; empty or invalid stops the start; the panel sets it). |
| `FEEDBACK_DATA_DIR` | no | Database folder (default `./data`). The panel needs the default. |

The server refuses to start with a missing or malformed token (the message names the variable, never the value). Generate tokens with `openssl rand -hex 24`.

## API

All JSON, `Authorization: Bearer <token>`.

- `POST /v1/feedback` (device token): `{ clientId? (<=64, A-Za-z0-9_-; a retry with the same one returns the first answer and counts nothing), kind: bug|idea|question, title (<=120), body? (<=8000), cmVersion?, os?, fingerprint? }` returns `{ id, duplicate }`. An open item (`new`/`accepted`) with the same fingerprint gets `count + 1` and the body as an occurrence. Without a fingerprint the server hashes the normalized kind and title. 30 requests per hour per token (429 after that; the counter is in memory and resets on restart).
- `GET /v1/feedback?status=&since=&before=&limit=` (admin): newest first. `since` is epoch ms on the last update, `before` an id cursor, `limit` 1-200 (default 50). Returns `{ items, nextBefore }`; pass `nextBefore` as `before` for the next page.
- `GET /v1/feedback/:id` (admin): the item with its occurrences.
- `PATCH /v1/feedback/:id` (admin): `{ status: new|accepted|duplicate|done|rejected, note? }`.
- `POST /v1/devices` (admin): `{ name }` (1-40 of A-Z a-z 0-9 . _ -) returns `{ name, token }` once, `Cache-Control: no-store`. The server keeps only a sha256 hash of the token (table `device`); enrolling a name again replaces its token at once (the old one gets 401 from then on). A name already listed in `FEEDBACK_DEVICE_TOKENS` is refused with 409, since enrolling could not revoke its env token: remove it from the env first, or enroll under another name. This is how the dashboard's Enroll adds a device without editing `FEEDBACK_DEVICE_TOKENS`, which keeps working alongside it.
- Only `POST /v1/feedback` is rate-limited; the admin routes (`GET`/`PATCH /v1/feedback…`, `POST /v1/devices`) are not.
- `GET /health`: `{ ok, version }`, no auth.
- `GET /`: read-only HTML list (latest 200), all output escaped.

Request bodies over 64 KiB are refused (413).

## Develop

```sh
cd feedback-server
bun install
bun test
FEEDBACK_ADMIN_TOKEN=... bun start      # data in ./data/feedback.db
```

## Build

```sh
bun run build:android      # dist/app, aarch64 ELF, interpreter /system/bin/linker64 (panel-termux on the phone)
bun run build:linux-arm64  # dist/app-linux-arm64 (glibc)
bun run build:local        # dist/app-local, for this machine
```

Check the Android build: `file dist/app` must say `ELF 64-bit LSB ... ARM aarch64 ... interpreter /system/bin/linker64`.

## Deploy on panel-termux (cm-feedback.malikkurosaki.com)

1. In the panel, create a site (name e.g. `cm-feedback`), domain `cm-feedback.malikkurosaki.com`, no database. The panel assigns `PORT`.
2. Env for the site (site page, then "Save and restart"): `FEEDBACK_ADMIN_TOKEN`, `FEEDBACK_DEVICE_TOKENS`, optionally `FEEDBACK_PAGE_TOKEN`. Do not set `PORT`.
3. Health check path: `/health` (expect 2xx/3xx).
4. Upload `dist/app` in the site's Deploy card. The panel stores it as `app` and runs it with no arguments. State lives in the site's `data/` (the database); back it up with the panel's backup.
5. Rollback swaps the binary only; the database is not rolled back. Migrations are append-only and additive.
6. Device setup: on each device store its token in the claude-manager vault as `cm-feedback-token`; the claude-manager project manager's admin token goes in as `cm-feedback-admin`.

## Protect the page with Cloudflare Access

Only `GET /` is meant for a browser. The API paths use bearer tokens and must stay reachable without a login.

1. Cloudflare Zero Trust, Access, Applications, Add, Self-hosted.
2. Application domain `cm-feedback.malikkurosaki.com`, no path (whole host).
   Add a second self-hosted application for the same host with paths `/v1` and `/health`, and give it one policy with action **Bypass**, include Everyone. Cloudflare applies the more specific path first.
3. On the main app add an Allow policy for the owner's email only.
4. Optional second layer: set `FEEDBACK_PAGE_TOKEN` and open `https://cm-feedback.malikkurosaki.com/?t=<token>`.

Not verified here: the exact Access path-rule behavior; check it once from outside (`curl -i https://cm-feedback.malikkurosaki.com/v1/feedback` must answer 401 from the app, not a Cloudflare login page).

## Panel rules this server meets

Single ELF arm64, no arguments, `PORT` from env on `127.0.0.1`, `GET /health` 200 without auth, exits 0 on SIGTERM (closes the database first), logs one line per request on stdout (method, path, status; never query strings, headers or tokens), writes only under `./data`.
