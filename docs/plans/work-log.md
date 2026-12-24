# One open work log (T-1216)

Approved by the manager on 2026-12-24. Order: T1 and T2 together (disjoint files), then T3 and T4.

## Approach
Build the record from transcripts and show it on the existing Activity page. **The hook does not change.**
- `tool_calls` already holds every call with its time, helpers' included (`src/db/db.schema.ts:39-43`, `src/ingest/ingest.parser.ts:165-176`). `requests` holds cost (`db.schema.ts:24-33`).
- Missing: what a call touched, whether it failed, and a view.
- One-shot model calls use `--no-session-persistence` (`src/claude/claude.oneshot.ts:66`), so they and quiet errors need one small log.

**Rejected**
- Recording allowed calls in the hook: slows every call, duplicates transcripts, has no history.
- Parsing transcripts per page view: too slow with thousands of files, and can't be paged.

**Decisions**
- **Live and afterwards:** one list. Sync is a short loop with a 15 s change debounce (`src/commands/dashboard.sync.tick.ts:22,117-128`), so new work should show within about 20 s. Say "last active 10 s ago"; never claim "running" unless known.
- **Kept:** bare call rows as today; call detail and the work log 30 days, matching `POLICY_AUDIT_DAYS` (`src/ingest/policy.audit.ingest.ts:10`).
- **Masking:** `auditDetail` at the owner's `logDetail` level (`src/policy/audit.detail.ts:94-114`), then `src/server/privacy.state.ts` on output, as `src/server/policy.api.ts:90-101` does.
- **Size:** 30 groups per page, 50 steps per panel page, always inside a day window on `requests_ts`.
- **Owner's part:** none; on by default.

## Data shapes
```ts
// src/work/work.types.ts (no node imports)
type WorkItem =
 | { kind:"work"; id; at; firstAt; sessionId; agentId?; who; managerId?; title; task?; project;
     counts:{commands;files;web;helpers;other}; failed?:number; costUsd:number|null }
 | { kind:"model"; id; at; purpose; model; ms?; costUsd:number|null; state:"running"|"ok"|"failed"|"unknown"; why? }
 | { kind:"problem"; id; at; where:"dashboard"|"host"; text; times:number }
interface WorkStep { id; at; tool; target?; command?; failed?:boolean }
```
- `GET /api/work?before=&limit=30` returns `{items,next}`.
- `GET /api/work/steps?session=&agent=&day=&before=` returns `{steps,next}`.
- Log: `<appDir>/work.jsonl`, mode 0600, one line per event.

## T1: "Work" on the Activity page (first, visible alone, covers past history)
One row per helper per day, or per manager per day: who, task, "12 commands, 5 files, 2 web", last active, cost. A click opens a side panel with the steps.

**New files**
- `src/work/work.types.ts`.
- `src/work/work.log.ts`: append like `src/policy/decisions.log.ts:86-95`, read with `readTail` (`src/storage/jsonl.tail.ts:23`), prune after 30 days.
- `src/db/work.repository.ts`: page `requests` by `ts`, join `tool_calls` on `message_id` (indexed, `db.schema.ts:43`). Sum cost **before** joining, or it multiplies per call. Select `tc.*` so T2's columns appear later without edits here.
- `src/server/work.api.ts`: manager from `managerSessions()` (`src/budget/budget.sessions.ts:21`), title from `agents.description`. Task ref is best effort from the host's `tasks.list` (`agentIds`, `src/tasks/tasks.types.ts:139-140`). With the host down, or a helper that ran several tasks (`src/server/tasks.cost.ts:18-19`), show the title only.
- `src/web/lib/work.client.ts`, `src/web/components/work.row.tsx`, `src/web/components/work.panel.tsx`.

**Changed files**
- `src/server/api.routes.ts:127`: register the module.
- `src/web/lib/activity.feed.ts:11-15`: add source `work`.
- `src/web/components/activity.all.tsx:42-63,104-117`: fetch, adapt and row. At `:153-159` each tick resets every list to page 1; for `work`, merge the fresh first page and keep the scroll position.
- `src/web/pages/logs.page.tsx:15-22`: "Work" / "Pekerjaan", placed after All.
- `docs/dashboard.md`: the Activity text.

T1 also draws `model` and `problem` rows, so T3 and T4 only write to the log.

**Tests:** new `test/work.repository.test.ts` (grouping, cursor, cost not multiplied), `test/work.api.test.ts` (masking, host down), `test/web.work.row.test.tsx` (both languages); extend `test/activity.feed.test.ts`, `test/web.logs.page.test.ts`.
**Risk:** a slow query on busy days. Check it with `EXPLAIN QUERY PLAN` and time it on a copy of the real DB.
**Rollback:** revert; no schema change.

## T2: what each call touched, and whether it failed
- `src/db/db.schema.ts`: migration v9 adds `tool_calls.detail TEXT` and `failed INTEGER`. Re-read only files from the last 30 days, a bounded form of the `ino = -1` precedent (`:56-63`).
- `src/ingest/ingest.parser.ts`
  - `:165-176`: build detail with `auditDetail`, passing the transcript's `cwd` as project.
  - Cut commands at `<<`, so no file contents are kept.
  - Never store Agent prompts, MCP input, search text or results.
  - `:81-82` skips result lines today; read only `tool_use_id` and `is_error` from them.
- `src/ingest/ingest.service.ts:65`: replace `INSERT OR IGNORE` with an upsert that fills only NULLs. Apply `failed` by id. Clear `detail` after 30 days.

**Tests:** new `test/db.migration.work.test.ts`, `test/ingest.work.test.ts` (secret, heredoc, `telegram send` text, `logDetail: off`, re-read adds no duplicates); run `test/ingest.test.ts`, `test/ingest.idle.test.ts`.
**Risks:** one slower first sync; result lines can be large, so check the marker before `JSON.parse`.
**Rollback:** the columns are nullable and unused by older code; add the rollback comment as v8 does (`:103-112`).

## T3: background model calls
- `src/claude/claude.oneshot.ts:147-182`: add a **required** `purpose`, so a silent call does not compile. Log a start and an end line: purpose, model, ms, cost, ok.
- On failure store a category only (timeout, limit, sign-in, bad answer, other). The cause can quote model text (`:173-174`), so never store it. Unknown cost is null, not the 0 of `:171`.
- A start with no end shows as running until the call's timeout, then "unknown".
- Name the purpose at all seven callers: `src/brain/brain.consolidate.ts:160`, `src/brain/brain.summarize.ts:76`, `src/notes/notes.rec.summary.ts:122`, `src/peers/peers.desk.ts:112`, `src/server/side.question.api.ts:75`, `src/server/since.summary.ts:42`, `src/voice/voice.speech.ts:94`.
- `src/claude/connection.check.ts:112-121` bypasses the funnel; log it there.

**Tests:** extend `test/claude.oneshot.test.ts` (start and end, failure, no prompt or reply in the log) and add `purpose` in `test/claude.mentions.real.test.ts:44`; `bunx tsc --noEmit`.
**Risk:** a failed log write must never fail the call.
**Rollback:** revert.

## T4: helpers' own commands, Monitor, and quiet errors
- `src/host/workers.registry.ts:120-139`: call `shells.noteCall` for helpers too; today only the manager's calls reach it (`:81`).
- `src/host/workers.shells.ts`: `:67` also accept Monitor; `:183` set `startedBy: "worker"` for helpers. The type (`src/host/shells.types.ts:20`) and drawer (`src/web/components/bgshell.drawer.tsx:120`) already support it.
- `src/host/chat.events.ts:64-67`, `src/host/chat.events.map.ts:81-82`: helper results carry only ids. Pass the text for shell-launch results only, host-only, and keep the `safeOutputPath` guard.
- New `src/work/work.problems.ts`: wraps `console.error` and `console.warn`; redacted, 200 characters, repeats counted. Install it in `src/commands/dashboard.command.ts` (after `:105`) and `src/commands/host.command.ts:162` (`serve`). In `src/host/host.state.ts:169`, forward only `error:` lines.
- Shown as neutral "Small problem, 3 times" / "Kendala kecil, 3 kali": no red, badge or notification.

**Tests:** extend `test/workers.shells.test.ts`, `test/host.state.test.ts`; new `test/work.problems.test.ts` (redaction, counting, no recursion when the log write fails).
**Risk:** a helper shell with no end event could keep a manager "busy" (`src/host/host.condense.ts:123`); test it.
**Rollback:** revert.

## Order and checks
T1 first, then T2, T3 and T4 in parallel; no file is in two tasks. Each runs `bun test <its files>` and `bunx tsc --noEmit`, never the full suite.

## Left out
Hook changes, stored outputs or prompts, a new menu item, alerts, export, settings, browser-side console errors, the owner-run `src/eval/eval.run.ts:47`, rows 4 and 9. Cost is per group, because it exists per request and not per call.

## Open
- **Not verified:** whether the CLI sends task events for helpers' shells and Monitor. T4 should check this first; without them, show the call and say that live output isn't available.
- **Not measured:** real row counts, query time, first-sync time.
- **Not found:** a written file-size rule (searched root configs, `scripts/` and size-named tests).
- **Overlap:** the working tree has uncommitted web changes. None are in T1's files, but check again before starting.
- **Questions for the owner:** none that change the plan.