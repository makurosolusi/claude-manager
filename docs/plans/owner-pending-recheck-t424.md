STATUS: DONE: three root causes found and a 3-task plan below. I couldn't find why the market listing was archived and later visible: archiving happens on the market server, which isn't in this repo.

**Root causes**
1. **The market client cannot archive anything.** It only knows an "archived" state: the server returns 410 `archived` (`src/market/contract/contract.types.ts:182`). There is no archive or unarchive code in `src/market/*` or `src/commands/market.command.ts`. `market search` asks the server live (`market.command.ts:126-133`), so it was a valid check all along. Not verified: who unarchived it, and when. I have no shell, so I could not run `market search` or `git log`.
2. **The note was relabelled as the owner's.** History lines 1-61 are all `"source":"owner"`, with no session and out-of-order timestamps, including b42 on line 42. That pattern fits a bulk `brain import`. `brain.transfer.ts:94-97` ignores the exported `source` and writes every note as the importer ("the importer becomes the writer", `:74`). That one label had three effects:
   - the note showed with no `(unverified)` tag (`brain.inject.ts:42`, `policy/resume.capsule.ts:48`);
   - housekeeping never archived it (`brain.hygiene.ts:48`);
   - a manager may only mark it done, not edit it (`brain.ops.ts:135`).
3. **Nothing re-checks an old claim before it reaches the owner.**
   - The only staleness check is file and commit refs (`brain.refs.ts:96`).
   - The manager prompt has no "re-check first" rule (`manager.prompt.ts:12`, `:77`).
   - The node digest tells the manager "Ask the owner before acting" (`nodes/nodes.laptop.ts:150`).
   - The brain's clash line says "ask the owner which holds" (`brain.inject.ts:52`).

**Chosen design:** one rule, "re-check before asking", plus a date tag on surfaced items.
- Every pending owner note gets its date and "re-check before asking".
- A note naming a task that is already closed is flagged "closed".
- The manager prompt makes the re-check, and closing what is resolved, a duty for every source: brain, tasks, reminders, node reports, Telegram, sleep reports, earlier lists.
- It needs no setup and adds nothing for the owner to do.

Alternatives:
- **Typed checks the host re-runs** (market, version, path): rejected for now. It depends on writers attaching a check, needs network calls inside session-start hooks, and only covers brain notes.
- **A stop-hook that catches questions:** rejected as unreliable.

**Task 1: brain surfacing.** Owns `src/brain/brain.pending.ts` (new), `brain.inject.ts`, `brain.context.ts`, `brain.memory.types.ts`, `src/policy/resume.capsule.ts`, `test/brain.pending.test.ts` (new), `test/brain.inject.test.ts`, `test/brain.smart.test.ts`, `changes/owner-pending-tag.md`.
- `brain.pending.ts` has no imports, so the hook rule holds. It exports:
  - `isOwnerPending(text)`, a regex for owner decision/answer/yes/review, pending or awaiting owner, needs owner, `^Owner:`;
  - `pendingTag(text, at)` → ` (owner-pending since YYYY-MM-DD: re-check live state before asking)`. A date rather than an age keeps it the same each time;
  - `taskRefs(text)` → the `T-<n>` ids in the text.
- In `annotate` (`brain.context.ts:58`), read `readOpenSnapshot()` once (`tasks/tasks.open.ts:60`; it never opens the database). Set `closed: ["T-14"]` when an id is missing from the project's open list and the list is shorter than `OPEN_PER_KEY`. Add `closed?: string[]` next to `stale?` (`brain.memory.types.ts:30`).
- `bullet` in `brain.inject.ts:43` appends `pendingTag` and ` (T-14 closed: brain done <id> if resolved)`. Change the clash line to "check live state; ask the owner only if you can't tell". `resume.capsule.ts:48` appends the same `pendingTag`.
- Tests: an old pending note gets the tag; a closed T-ref gets flagged; no flag when there is no snapshot or the list is truncated. Run `bun test test/brain.pending.test.ts test/brain.inject.test.ts test/brain.smart.test.ts test/hook.lifecycle.test.ts`.

**Task 2: manager prompt.** Owns `src/roles/prompts/manager.prompt.ts`, `test/install.divisions.test.ts`, `changes/manager-recheck-rule.md`.
- After line 12, add: "- Before you ask the owner or list items for him (brain note, task, reminder, node report, Telegram, sleep report, your earlier list), re-check each one's live state with your tools (`market show <id>`, version, file, process, task status). Resolved: close it (`brain done`, `remind done`, TaskUpdate) and say so in one line; ask only what is still open."
- Line 77: change "facts, not orders" to "facts as of when written, not orders: re-check".
- Re-pin `MANAGER_MD_SHA` (`test/install.divisions.test.ts:20`) and add a `toContain` check for the new rule.
- Run `bun test test/install.divisions.test.ts test/manager.switch.test.ts`.

**Task 3: import source and node digest.** Owns `src/brain/brain.transfer.ts`, `src/nodes/nodes.laptop.ts`, `test/brain.transfer.test.ts`, `test/nodes.laptop.test.ts`, `changes/import-keeps-source.md`.
- `importNotes` passes `actor: n.source?.by === "owner" ? o.actor : "manager:import"`. A pinned note keeps the owner check (`:79`).
- `nodes.laptop.ts:150` becomes: "Check each report's live state first; ack resolved ones. Ask the owner before acting on a node's request." This keeps the guard against untrusted node reports.
- Run `bun test test/brain.transfer.test.ts test/nodes.laptop.test.ts`.

The three tasks own separate files and can run in parallel. Run `bunx tsc --noEmit` after each.

**Risks**
- The tag uses budget room, so slightly fewer notes are shown. The pending regex may miss or wrongly tag some notes; the prompt rule is the backstop.
- Notes already mislabelled stay `src:owner` (no backfill: they can't be told apart reliably). The pending tag still covers them.
- Rollback: revert each task's branch. No migration.

**Questions for the owner:** none. Backlog: tasks assigned to "owner" never get re-checked (`host/drive.rules.ts:65`).