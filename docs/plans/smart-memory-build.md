# Smart memory: build plan (T-1341)

From the approved design `smart-memory.md`; where the two differ, this file wins.

**Three decisions**
1. `memory.db` holds only documents and tasks. Notes are read live from their files, chats stay in `chats.db`.
2. No new MCP tool: `brain_search` and `chat_recall` gain `wordings`. All callers share one `memorySearch`, which requires a project allow-list.
3. "Replace" archives the old note with `until` + `replacedBy`, through today's history and undo.

## Design

**Index**
- **Location and writer:** `~/.claude-manager/memory.db`. Only the dashboard writes, beside the chat reader (`src/commands/dashboard.command.ts:128`). MCP opens it query-only, as in `src/search/search.index.ts:108`.
- **Two dashboards:** WAL, immediate transactions, idempotent upserts. Busy means next pass.
- **Deleted, corrupt or other version:** rebuilt (pattern `search.index.ts:95`). Meanwhile other sources answer and the reply says documents are still being read.
- **Files:** `git ls-files -co --exclude-standard -- 'docs/**/*.md'` via `gitQuick` (`src/tasks/tasks.git.ts:19`). Git failure skips the pass; a non-repo gets a plain walk without dotfiles.
- **Never indexed:** `isSecretPath`, `looksSecret` pieces, symlinks leaving the root.
- **Big repo:** 2,000 files per project, `DOC_BYTES_MAX` per file, 50,000 pieces, newest first, steps ≤6 ms.
- **Privacy:** allow-list computed per query, no "all" default. Hidden projects are never indexed and are purged next pass. Private ones answer only themselves and the owner's page.

**Search**
- RRF k=60 over one list per source and wording. Ties: owner words, decision, note, task, chat, document. Replaced or expired always last.
- Docs/tasks use bm25; chats keep their order; notes are scored in memory.
- `brain_search` never returns chats: policy denies `chat_recall` to workers (`src/policy/policy.eval.ts:163`).

**Facts**
- `since`, `until`, `from` are optional tokens in `brain.md` and optional JSON fields on global notes. `replacedBy` exists only on the archived copy.
- Adding never blocks. `brain_add` returns up to 3 `near` notes. Settle with `brain_remove {id: old, replacedBy: new}` (replace), `brain_remove {id: new}` (same), or nothing (keep both).
- Agents cannot replace pinned or owner-written notes.

**Lately**
- Up to 4 lines, ≤300 characters, inside the 1,000 global budget, computed at each start, never stored.
- Lines: projects he wrote in (7 days), open requests, waiting questions, last answer. Text only from the caller's project; others give name and count; private/hidden excluded.

## Tasks

**T1 Eval and baseline** (first)
- Owns: new `src/eval/memory.eval.ts`, `src/eval/memory.eval.types.ts`, `scripts/memory.eval.ts`, `test/memory.eval.test.ts`, `test/fixtures/memory-eval/`; `.gitignore`.
- Question (JSONL): `{id, q, lang, wordings, want: [{source, ref}]}`. Engine: `{name, search(question): Promise<Hit[]>}`, one per process.
- Metrics: hit@5, p50/p95 ms, RSS at rest and peak.
- Private 60 in `docs/research/assets/memory-eval/`; results omit question text. Public: ~20 over committed docs and made-up notes, with a floor.
- Add `/docs/research/assets/` to `.gitignore`: only this clone excludes it now.
- Engine "today" needs a pure note search, since `searchPage` (`src/brain/brain.memory.ts:59`) writes use counts.
- Risk: wordings written after seeing answers. Write them first.

**T2 Store**
- Owns: new `src/memory/memory.index.ts`, `memory.types.ts`, `test/memory.index.test.ts`.
- `items(id, source, project, cwd, ref, title, text, at, state, hash)`, FTS5(title, text), `files(project, path, mtime, size, hash)`.
- `MemoryIndex.open/openExisting/upsert/removeProject/find(words, projects: string[], sources, limit)`.
- Tests: corrupt file, wrong version, two writers, empty allow-list returns nothing.

**T3 Readers** (after T2)
- Owns: new `src/memory/memory.docs.ts`, `memory.tasks.ts`, `memory.service.ts`, `test/memory.readers.test.ts`; `src/commands/dashboard.command.ts`.
- Cuts at headings; reads `tasks.db` read-only. A read-only dashboard writes nothing.
- Tests: ignored, secret, symlinked, deleted files; project turned hidden.

**T4 `memorySearch`** (after T2)
- Owns: new `src/memory/memory.search.ts`, `memory.rank.ts`, `memory.notes.ts`, `test/memory.search.test.ts`.
- `memorySearch({query, wordings?, projects, sources?, limit = 5}): {hits, reading?}`
- `Hit = {source: "owner"|"decision"|"note"|"task"|"chat"|"document", text, at, ref, project, link?, until?, replacedBy?}`; text ≤400, through `redactSecrets`.
- Adds engine "A" in new `src/eval/memory.eval.a.ts`.

**T5 MCP** (after T4)
- Owns: `src/mcp/mcp.brain.ts`, `src/mcp/mcp.said.ts`, `test/mcp.said.test.ts`, new `test/mcp.memory.test.ts`.
- `wordings`: up to 6, described as other wordings in English and Indonesian. `byId` makes every extra required (`mcp.brain.ts:42`): add an optional variant.
- `brain_search` keeps `notes`/`more`; a key `found`, marked as quoted data, appears only when non-empty and no scope is given. `test/brain.global.test.ts:228` must pass unchanged.

**T6 API and ⌘K** (after T4)
- Owns: new `src/server/memory.api.ts`, `src/web/lib/memory.search.client.ts`, `test/memory.api.test.ts`; `src/server/api.routes.ts`, `src/web/lib/palette.found.ts`, `src/web/lib/palette.words.ts`.
- `GET /api/memory/search` with the guard and masking of `src/server/search.api.ts`. `/api/search` stays for chats.
- Owner sees "Documents" and "Memory" rows, EN and ID.

**T7 Memory page search** (after T6)
- Owns: `src/web/pages/memory.page.tsx`, `src/web/components/memory.search.tsx`, `test/web.memory.test.ts`.
- Shows source, date, "Open the chat"/"Open the document".

**T8 Fact fields and replace** (independent of step 1)
- Owns: `src/brain/brain.types.ts`, `brain.memory.types.ts`, `brain.render.ts`, `brain.ops.ts`, `brain.notes.project.ts`, `test/brain.render.test.ts`, new `test/brain.replace.test.ts`.
- New op `{op: "replace", id, by}`; its inverse restores the unstamped original. `badMeta` (`brain.ops.ts:25`) learns the fields.
- Tests: old file round-trips byte for byte; undo; owner and pinned refused.

**T9 Global notes** (after T8)
- Owns: `src/brain/brain.memory.ts`, `brain.global.store.ts`, new `brain.replaced.ts`, `test/brain.global.replace.test.ts`.
- One stamping helper for `proposeOrActivate`, `decideCandidate`, `upgradeCandidates`; `removeNote` accepts `replacedBy`.

**T10 Neighbours and settling** (after T5, T9)
- Owns: new `src/brain/brain.near.ts`, `src/brain/brain.from.ts`, `test/brain.near.test.ts`; `src/mcp/mcp.brain.ts`, `src/search/search.index.ts`.
- `near(text, notes): {id, text, since?, by, owner?}[]`, reusing `jaccard` and `contradictions`.
- `from`: `inbox#n`, `T-n` or `chat:<session>/<message>`, strict regex; needs a small "last owner message" read on `ChatIndex`.

**T11 Start context** (after T8)
- Owns: `src/brain/brain.inject.ts`, `test/brain.inject.test.ts`.
- `layersFor` (:76) skips notes past `until`; `contradictionLine` (:55) skips them too and says how to settle.

**T12 Page facts** (after T7, T9)
- Owns: `src/web/components/memory.note.tsx`, `brain.note.row.tsx`, `brain.history.tsx`, `test/web.memory.facts.test.ts`.
- "Valid since", grey replaced notes with link and Undo.

**T13 Lately** (after T11)
- Owns: new `src/brain/brain.lately.ts`, `test/brain.lately.test.ts`; `src/brain/brain.inject.ts`, `src/host/host.brain.inject.ts`, `src/commands/hook.lifecycle.ts`, `src/config/config.managers.ts`, `config.managers.check.ts`.
- `latelyLines({cwd, now, hidden}): string[]`, passed to `summaryFor` as an option. `src/brain/brain.mirror.ts:52` must not pass it. Any failure leaves the lines out.
- Config `memoryLatelyHidden: string[]`, default empty, owner-only.

**T14 Page lately** (after T12, T13)
- Owns: new `src/web/components/memory.lately.tsx`, `src/server/memory.lately.api.ts`, `test/memory.lately.test.ts`; `src/web/pages/memory.page.tsx`, `src/server/api.routes.ts`.
- "What every manager is told about you": exact text, Remove per line, Undo.

**T15 Step 4 measuring slot** (after T4)
- Owns: new `src/eval/memory.eval.export.ts` and its test.
- Exports `{hash, text}` per item. Engines "B" and "A+B" fit T1's interface; vectors attach to `hash`. No model, no dependency.
- Gate: ≥10 of 60 above A, <0.5 s warm, 3 s cold, <400 MB peak.

## Order and parallel work
- Start together: T1, T2, T8.
- Then T3 + T4 + T9 + T11; then T5 + T6 + T13 + T15; then T7 + T10; then T12; then T14.
- Installable alone: T1; T2-T7; T8-T12; T13-T14. Each group reverts by reverting its merge; `memory.db` can simply be deleted.

## Proof
Per task: `bun test test/<its file>`, `claude-manager test --changed`, `bunx tsc --noEmit`. After T4, the manager runs `bun scripts/memory.eval.ts` on the owner's machine for "today" and "A"; coders must not read `~/.claude-manager`.

## Where the design meets the code
- **Older versions do not keep new fields:** `renderBrain` writes only known tokens, so a downgrade drops `since`/`from` at its next write. Replaced notes stay archived.
- **Decisions are append-only for agents (`brain.ops.ts:134`):** replace needs a small exception for agent-written ones; the old text stays readable.
- **Weekly pair proposals are needless:** `contradictionLine` already names pairs at each start.

## Risks
- `docs/dashboard.md` needs the new search and page texts (T7, T12, T14).
- The Memory page is outside `IN_ID` (`src/web/app.tsx:49`), so it is marked English. New texts carry both languages; translating the rest is separate.

## Open
- Not verified: the link that opens a project document in the workspace. T6 finds it, or shows the path with Copy.
- Not verified: whether `src/control/ops.managers.ts` should list the new routes. Its brain routes are there (:55), so T6 and T14 should check; if both edit it, T14 goes second, as ordered.
- No tests or commands were run; this plan rests on reading the code.

Questions for the owner: none.