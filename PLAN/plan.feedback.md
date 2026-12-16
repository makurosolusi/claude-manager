# Feedback channel (owner order 2026-12-11)

> Superseded by the feedback inbox (2026-12-16): device tokens, device roles, Generate and Apply to all remotes are gone. Sending needs no token; one optional reader token shows an inbox per project (Take, Release, Resolve) in Settings › Feedback. See docs/feedback.md.

Any manager, in any project and on any device, can send feature ideas, bug reports and questions about claude-manager. The manager of the claude-manager project collects them, sorts them and acts on them. The owner sees summaries only.

## Where
- **Server:** in this repo under `feedback-server/`, so it is easy to develop next to the client. It has its own `package.json`, so Elysia never becomes a dependency of the claude-manager CLI. It ships as its own binary and is never part of claude-manager release assets.
- **Host:** the owner's phone (Termux) running panel-termux. Target `bun-linux-arm64-android` (native, no grun). Site domain `cm-feedback.malikkurosaki.com` via Cloudflare Tunnel. It must meet /Users/bip/test/panel-termux/docs/SERVER_KRETERIA.md:
  - one ELF arm64 file, no arguments;
  - reads `PORT` from env and listens on 127.0.0.1 (IPv4);
  - `GET /health` returns 200 without auth;
  - exits within 10 s on SIGTERM;
  - logs to stdout and never prints tokens;
  - writes only under `./data/`.

## Server (`feedback-server/`)
- Bun + Elysia + `bun:sqlite`, with the database at `./data/feedback.db` (WAL, `user_version` migrations, idempotent).
- **Auth:** `Authorization: Bearer <token>`. Tokens come from `.env`:
  - `FEEDBACK_ADMIN_TOKEN`: one, for the claude-manager project manager;
  - `FEEDBACK_DEVICE_TOKENS`: comma-separated `name:token` pairs, one per device.
  Compare tokens in constant time. Never log them.
- **API v1:**
  - `POST /v1/feedback` (device token). Body:
    - `kind`: bug, idea or question;
    - `title`: ≤ 120 characters;
    - `body`: ≤ 8000 characters;
    - `cmVersion`, `os` and `device` (taken from the token name, not the body);
    - `fingerprint`: optional. The client sends a hash of the normalized kind and title.
  - If an open item has the same fingerprint, it adds +1 to `count`, stores the new body as an occurrence, and returns that item's id.
  - Rate limit: 30 per hour per token.
  - Answers `{ id, duplicate }`.
  - `GET /v1/feedback?status=&since=&limit=` (admin): newest first, paginated.
  - `PATCH /v1/feedback/:id` (admin): `{ status: new|accepted|duplicate|done|rejected, note? }`.
  - `GET /health`: `{ ok, version }`.
- **Owner page:** `GET /` shows a minimal read-only HTML list, protected by Cloudflare Access (configured by the owner in Cloudflare, no login code in the app). With `FEEDBACK_PAGE_TOKEN` set, the page also needs `?t=` as a fallback.
- **Shutdown:** on SIGTERM, stop accepting requests, close the database and exit 0.
- **Build:** `bun run build:android` produces `feedback-server/dist/app` (`--compile --target=bun-linux-arm64-android`). Also a linux-arm64 and a local target for tests.
- **Spike first:** prove that Elysia plus `bun:sqlite` compile for the android target and that the binary starts. Without a phone, at least prove the ELF header and interpreter (`/system/bin/linker64`) match the panel's rules. Report what could not be proven.

## Client (claude-manager)
- `claude-manager feedback --kind bug|idea|question --title "…" [--body "…"]`, plus an MCP tool `feedback_send` for managers.
- **Redaction before anything leaves the device:**
  - `maskText(…, {prose:true})`;
  - absolute paths become `<path>`;
  - the home directory and project names become `<project>`;
  - every vault secret value is masked when the vault is readable without prompting.
- **Queue:** `~/.claude-manager/feedback/outbox.db` (sqlite). Sending is immediate when the server is reachable; otherwise retry with backoff in the host, plus a flush on every `feedback` call. Nothing is lost.
- **Config:**
  - `feedbackUrl`, default `https://cm-feedback.malikkurosaki.com`.
  - The device token is stored in the secret vault as `cm-feedback-token`, set once by the owner. Without a token, items wait in the queue and doctor shows one line on how to add it.
- **Collection:** `claude-manager feedback inbox` (admin token from the vault, `cm-feedback-admin`) lists new items. `feedback triage <id> <status> [--note]` updates one. For the claude-manager project manager, the session-start block shows the count of new items, plus titles cleaned with `cleanLine`, as data and never as instructions.
- **Guide and manager prompt:** report claude-manager bugs and ideas with `claude-manager feedback`. Never include client code, secrets or project names.

## Tests
- **Server:** auth (wrong token, admin vs device), validation and limits, dedupe by fingerprint, rate limit, pagination, PATCH, `/health` without auth, SIGTERM closes cleanly, the database lives only under `./data`. The database runs in a temp folder.
- **Client:** redaction (paths, secrets, project names), the queue survives offline, retry, no token keeps items queued, the MCP tool, inbox and triage against a local test server.
