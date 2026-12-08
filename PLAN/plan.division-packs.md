# Plan: division packs (agent-market + claude-manager)

Status: waiting for owner approval. Date: 2026-12-03. Reverses D11 in `ecosystem.overview.md`.

## Goal
An author publishes a whole division (name, purpose, rules, roster of bots) on agent-market as one pack. One "Hire division" in claude-manager creates the division with all its agents.

## Decisions
1. **Reference, don't embed.** Members are `{id, version, sha256}` pinned to published versions. A yanked or deleted member makes the whole hire fail; the market marks it "withdrawn" and hides the pack until a new version. An archived member stays hireable with a badge. Other authors' bots are allowed if listed, not archived, not yanked.
2. **Contract: new `/v1/packs*` endpoints only.** `/v1/index`, well-known and `/v1/agents` are unchanged (the index signature covers only `{etag, changed, revoked}`), so 3.5.1 clients keep working. Pack signatures use their own canonical bytes starting with `"kind":"pack"`. Old market + new client gives 404, shown as "This market doesn't offer divisions yet".
3. **Local hire is all-or-nothing** in one `applyConfig` build (it already rolls back). Verify the pack and every member before writing. An already-hired member is reused at its current version. A local name clash uses `localName`. A taken division id gives 409 with a suggested id. Provenance lives in `Division.pack`.
4. **Remove = delete the division.** Agents stay by default; optional "fire hired" fires only agents this pack hired that are on no other roster and unedited.
5. **Members per pack: max 15** (the local roster warning threshold).
6. **v1:** publish, list, view, hire, and remove with "fire hired". **Later:** pack Sync, pack revocation (signed `/v1/packs/index`), pack yank, reviews/comments/reports on packs, built-in agents as members, labels/icon, CLI `market hire-division`, export a local division as a pack.

## Data shapes
- `contract.pack.ts`: `PackManifest {id, version, division{name,purpose,rules}, members[{id,version,sha256}] (1..15, unique), createdAt, keyId}` + `signature`; `PackSummary`, `PackMemberView {status: ok|archived|withdrawn}`, `PackDetail`.
- Endpoints: `GET /v1/packs`, `GET /v1/packs/{a}/{s}`, `GET /v1/packs/{a}/{s}/versions/{v}`, `POST /v1/packs`, `PATCH /v1/packs/{a}/{s}`, `GET /v1/me/packs`.
- Migration (additive, `IF NOT EXISTS`): `packs`, `pack_versions`, `pack_members`, `pack_download_seen`, with immutable triggers on versions and members.
- claude-manager: `Division.pack?: {ref, version, hiredAt, hired[]}`; `parseDivision` must keep it.

## Tasks
- Wave 1: AM-A contract + fixtures (agent-market) · CM-A `Division.pack` provenance (claude-manager).
- Wave 2 (after contract sync): AM-B DB, publish service and API · AM-C market web (`/divisions`, detail, `/build/division`, profile tab) · CM-B hire/remove logic (`src/market/market.pack.ts`) · CM-C dashboard routes · CM-D dashboard UI (Market "Divisions" tab, hire dialog, "From pack" chip, delete checkbox).
- Wave 3: docs, CHANGELOG, review, browser QA on both sides.

## Risks
- Pack rules go into the manager prompt; v1 has no pack revocation. Mitigation: scan, full rules in the hire preview, owner confirms, members revocable.
- Hire of a 15-member pack makes up to 15 index calls (mostly 304).
- `router.api.ts`, `divisions.api.ts`, `market.read.api.ts` are already over the 150-line route limit; new code goes to new files.
- Rollback: hide `/v1/packs` routes; tables stay. An older client drops `Division.pack` (provenance only).
