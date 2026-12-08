# Plan: publish local bots and divisions to agent-market

Owner, 2026-12-06: "add the ability to enrol or upload a bot to agent-market; rebuilding locally made bots there is duplicate work", and "the same for divisions". Approved ("ya").

The architect's full report (with path:line) is in the manager's notes (session 9826750f, wkr-arch-publish-01). This file is the contract.

## Decisions (manager, routine; reversible)
- **v1 scope:**
  - Own custom bots, and own divisions as packs.
  - Preset and built-in roster members are listed as "not included".
  - A custom division manager is not carried; the owner is warned.
  - Fork of other authors' bots is Phase 3.
- **Auth:** the existing agent-market `publish` token scope. One token per market in `<appDir>/market-credentials.json` (0600). It is never in any view or log (`set`, `last4` and `handle` only; masked in privacy mode). The token is read from stdin or a hidden prompt, never argv. Redirects are refused.
- **Owner-only, enforced three ways:**
  - `ownerOnly` on the API and CLI;
  - the hook asks on `market publish|token` (not on `--dry-run`);
  - the credentials file is a guarded secret path.
  - No MCP tool and no control op.
- **Flow:** dry run (lint + scrub + exact payload) → confirm with `previewSha` (409 if it changed) → create or link → version → save the link in `market/published.json` (id, version, sha256).
  - An unchanged hash means nothing to publish.
  - Version rule: first publish 1.0.0; a tools or tier change bumps minor; anything else bumps patch; the owner may choose major.
  - `409 slug_taken` on the owner's own slug → offer "Link to existing", which also absorbs today's hand-built duplicates.
- **Scrub (refuse):** `redactSecrets` hits, absolute home paths (including `X:\`), and emails. Warn on the username or hostname. The preview and diff show exactly what is uploaded.
- **Division:**
  1. Lint everything first; any failure uploads nothing.
  2. Publish members one by one, saving each link.
  3. If review queues members, save `pending` and stop with "Waiting for review (n)". A rerun resumes.
  4. The pack goes last.
  5. Nothing is rolled back.
- **agent-market change:** a separate "create" rate bucket (20/h), so a 15-member division fits.

## Waves (disjoint files)
1. CM-A credentials and policy · CM-B the POST helper and fixture market · CM-C render, scrub and the published store · AM-A agent-market create bucket.
2. CM-D publish orchestration (agent and pack).
3. CM-E the server API · CM-F the CLI and docs.
4. CM-G the web: publish dialog, badges, token field (agent detail, division detail, Settings › Market).

Tests use `fakeMarket()` at `https://market.example.com` only, never localhost:3000 or the owner's market.

## Acceptance
- Publish a bot, then publish an update, then report unchanged.
- Publish a division with review pending, then resume.
- The token is never in JSON, logs or argv; agents are refused.
- Full suite green; review; install locally. No release until the owner orders it.
