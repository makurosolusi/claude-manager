# Plan: learning manager (T-510)

Owner order 2026-12-19: the manager keeps learning, understands and remembers more over time, without using up the context. Decision (manager, owner asleep): weekly consolidation call allowed, at most $0.25 a week.

Recommendation: four tasks without a model call, plus one capped weekly model call in B. All growth goes to disk and the archive; the startup injection stays at its current caps.

Task A: owner signal capture
- New `src/brain/brain.learn.owner.ts` with `scanOwnerSignals(now)`. It reads new `task_inbox` rows (web and telegram channels) after a cursor, using a read-only DB like `brain.provenance.ts:52-67`.
- It picks a sentence (12 to 200 chars, not a question) in either of two cases:
  - it has a lasting marker: `selalu|setiap kali|mulai sekarang|lain kali|jangan pernah|jangan lagi|ingat|sudah (saya|aku) bilang|always|from now on|next time|never|remember|i told you`;
  - or a sentence with a negation repeats a near-copy (`nearDuplicate`) from another message within 30 days.
- Every sentence passes `maskText` and `profileRefusal`.
- Routing:
  - A general sentence becomes a global candidate with evidence = the verbatim sentence and `source.by "manager:learn"`. The existing `upgradeCandidates` (`brain.global.store.ts:98`) then activates it with approval "owner-words".
  - A project-specific one (an exported `PROJECT_SPECIFIC` from `brain.global.store.ts:163`, or the project name) is added through `addNote` to `conventions` or `donts` as `Owner said (YYYY-MM-DD): "<sentence>"`.
- Limits: 3 captures per project per day; private projects skipped.
- State in `<brainRoot>/_learn.json`, mode 0600: `{v:1, cursor:number, captured:{ref,key,scope,id,clause,at,repeats}[] (last 200), pending:{clause,refs[],firstAt}[] (last 100, 30-day TTL)}`.
- Wire it into an existing interval in `src/host/host.timers.ts:69`.
- Tests: new `test/brain.learn.owner.test.ts` (marker, repeat, question skipped, secret or email refused, routing, cursor runs once).
- Docs: `docs/privacy.md`.
- Injection: 0 new chars; captured notes compete inside the existing 1000 and 1600 char budgets.

Task B: consolidation and on-demand retrieval
- (1) `brain.hygiene.ts`: mark an open-task note done when every T-ref in it is closed. Export `openTaskIds` from `brain.context.ts:59` and reuse `taskRefs` (`brain.pending.ts:19`).
- (2) New `src/brain/brain.consolidate.ts`: once a week per project, only for sections at 70% or more of their cap (not decisions, pinned or owner notes).
  - One `oneshot` call on `tiers.basic`, $0.05 per call, at most $0.25 a week in total. Spend is tracked in `<brainRoot>/_consolidate.json` as `{lastRun:{[key]:iso}, week:string, spentUsd:number}`.
  - The call may only return update and remove ops. A merge is refused when the merged text drops any `hardWords` of the notes it replaces (`brain.score.ts:41`).
  - Ops go through `applyOps` as the hygiene actor, so undo works.
  - Started from `src/machine/housekeep.ts:157` as a new step "brain consolidate".
- (3) `searchNotes` (`brain.memory.ts:43`) gets `limit` (default 10, max 30), ranked by `scoreOf`. `brain_search` and `brain_list` in `src/mcp/mcp.brain.ts` return slim rows `{id,scope,section,text,archived?}` plus a "+N more" count.
- Tests: `test/brain.smart.test.ts` (or new `test/brain.hygiene.test.ts`), new `test/brain.consolidate.test.ts` (fake run, cost cap, hardWords guard), new `test/brain.budget.test.ts`. The budget test pins `BRAIN_BUDGET` at no more than {3600,1000,1600,600} and checks that 300 notes give a `summaryFor` of at most 6000 chars.
- Docs: `docs/managers.md` ("Project brain").

Task C: learning from outcomes
- `lessons.learn.ts`: turn more watchdog episodes into lessons (overtime, fulltest, reread, polling, long-cmd), each with fixed template text. New kind `"watch"`; one hit per rid.
- `lessons.types.ts`: add `injectedAt?: string`, `hitsAfter?: number` and `cursor.spawn?: number`.
- `lessons.inject.ts`: new `lessonsPicked(): {text, ids}`; `lessonsBlock` delegates to it.
- `src/roles/spawn.context.ts:89`: log lesson ids (never text) in spawn.jsonl. The host tick folds them into `injected` and `injectedAt`; a hit after `injectedAt` adds to `hitsAfter`.
- `src/workers/workers.stats.ts` and `src/commands/workers.stats.ts`: add track accuracy per role and model (`trackLevel`, `verify.track.ts:66`). Zero injected cost.
- Tests: `test/lessons.test.ts`, `test/spawn.context.test.ts`, the workers stats test (file name not verified).
- Docs: `docs/cli.md`. Injection: still at most 400 chars (`LESSONS_CAP_CHARS`).

Task D: Learning card
- New `src/learn/learn.metrics.ts`: `learningStats(now)` returns `{owner:{captured,repeats,repeatsPrev,activeGlobal,waiting}, lessons:{active,injected,hitsAfter,recurRate}, workers:{acc,accPrev,n}, brain:{live,injectedChars,budgetChars,archived,merged14d}}`. Windows are 14 days against the 14 before. It reads `_learn.json`, lessons files, track.jsonl, `budgetUse`, and history lines for hygiene and consolidation. Fields from A and C are optional.
- New `src/server/learn.api.ts` serving `GET /api/learning`, registered in `src/server/api.routes.ts`.
- New `src/web/components/workspace.dock.learning.tsx`, added as a card in `workspace.dock.tsx`.
- Tests: new `test/learn.metrics.test.ts`. Docs: `docs/dashboard.md`.

Parallel groups: A, B, C and D own the files named above, and no file is in two groups. D reads A's and C's data through this plan's shapes only.

Risks and rollback:
- Secrets or personal data: every capture passes `maskText` and `profileRefusal`; `_learn.json` is mode 0600; private projects are skipped.
- Wrong lessons hardening: captured notes are not owner-sourced, so they show "(unverified)" or "owner-words", stay removable, and keep the contradiction flag. The daily cap limits volume. The consolidation guard and undo cover merges.
- Prompt budget: no manager prompt edits.
- Rollback: revert each task's merge alone. The state files are separate and safe to delete.
