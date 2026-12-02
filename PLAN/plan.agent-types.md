# Plan: agent run types (jobs): task, schedule, loop

Status: ready to dispatch once the owner answers D7–D9 in `ecosystem.overview.md`. Input: `agent-market/research/agent.types.md`.
Branch: `feature/jobs`. Independent of hire/divisions; if divisions are merged first, jobs target a division manager, otherwise the Default manager.

## 1. Model: the type lives on a job, not on the agent

An agent definition stays what it is today (prompt, tools, tier). A **job** says *how* an agent is used:

| Type | Starts | Ends | Example |
|---|---|---|---|
| `task` | now (owner or manager) | one report | today's delegation; no job record needed |
| `schedule` | every N minutes, or daily at HH:MM on chosen weekdays | each run ends with a report; the job ends at expiry/maxRuns | "researcher: summarise new issues every morning at 08:00" |
| `loop` | now, then again after each run | `checkCmd` exits 0, or maxRuns/budget/expiry | "coder: fix failing tests until `bun test` passes, max 5 runs" |

Why on the job: the same agent serves many purposes; a market agent stays a plain file; caps belong to the use, not the definition. `task` is listed so the UI can say "one-shot" but needs no new code.

Later (not v1): `trigger` (start on an events-bus kind: reminder, git push, CI failure, then local webhook with a per-job token), `monitor` (a watcher script that wakes a run on a matching line), full cron syntax, headless runs (`claude -p --agent`) for projects with no manager.

## 2. Data

Files under `appDir()`, same pattern as reminders (JSON store + JSONL history, file lock):

```ts
// src/jobs/job.types.ts
export type JobType = "schedule" | "loop";
export type JobStatus = "active" | "paused" | "done" | "expired" | "deleted";
export type PauseReason = "owner" | "errors" | "budget" | "manager-missing";
export interface Job {
  id: string;                 // "j<n>"
  type: JobType;
  agent: string;              // pool name or built-in
  project: string;            // normalized cwd
  division?: string;          // absent = project default / Default
  brief: string;              // ≤ 2,000 chars, owner-authored
  schedule?: { every?: number /* minutes, ≥ 15 */; at?: string /* "HH:MM" */; days?: number[] /* 0–6 */; tz: string };
  loop?: { checkCmd?: string; gapMin: number /* ≥ 1 */ };
  caps: { maxRuns: number; maxRuntimeMin: number; usdPerDay: number; failPause: number };
  expiresAt: string;
  status: JobStatus; pauseReason?: PauseReason;
  runs: number; failStreak: number;
  nextDueAt?: string; lastRunId?: string; lastResult?: string; // ≤ 500 chars, masked
  createdBy: string; createdAt: string; updatedAt: string;  // "owner" | "manager:<id>"
}
export interface JobRun {
  id: string; jobId: string; n: number; managerId: string;
  startedAt: string; endedAt?: string;
  status: "running" | "ok" | "failed" | "timeout" | "skipped";
  summary?: string; costUsd?: number; check?: { exit: number; ms: number };
}
```

- `jobs.json`: the job list. `jobs.runs.jsonl`: one line per run start and end (append-only, rotates like `events.jsonl`).
- Owner can create jobs from the UI/CLI; a manager can create one through the MCP tool, but a manager-created job starts **paused** until the owner resumes it (an agent must not give itself a cron).
- `checkCmd` is owner-only: the API rejects it from a manager, and it is never taken from a market agent.

## 3. Defaults and safety caps (D8, D9)

Constants in `src/jobs/job.limits.ts` (named, owner-raisable per job, global ceilings):

| Cap | Default | Ceiling |
|---|---|---|
| maxRuns | 20 | 500 |
| maxRuntimeMin per run | 30 | 240 |
| usdPerDay per job | 1 | owner budget |
| failPause (consecutive failures → pause) | 2 | 10 |
| expiresAt | now + 7 days | 90 days; Extend button |
| schedule.every minimum | 15 min | — |
| concurrent job runs, all projects | 2 | 5 |

Rules: **overlap = skip** (a due job whose last run is still running records a `skipped` run and moves `nextDueAt`); **no catch-up** after host downtime (next due is recomputed from now on boot); **budget**: a job never fires while the existing budget level pauses managers, and a job whose attributed spend today ≥ `usdPerDay` pauses with reason `budget`; **unattended push**: a job run carries the unattended flag to the policy layer, which resolves Ask cells for push/deploy/release as deny (D8); sleep mode does not stop jobs (that is the point) but the same rule applies.

## 4. How a run executes (host scheduler on the existing ticks)

1. `src/host/host.wiring.ts` gets one more `setInterval` (60 s): `jobTick()`, same error-logging pattern as the reminder tick.
2. `jobTick` loads active jobs, expires those past `expiresAt` (event `job.expired`), and for each due job (schedule: `nextDueAt ≤ now`; loop: last run ended + `gapMin`) checks caps, overlap and the concurrency limit.
3. Find the manager: a live manager in `project` with the job's division; otherwise reuse the autopilot fresh-start path (`autopilot.wake.ts freshStart`) to start one; if that is refused (crash-loop cool-down, budget), pause with `manager-missing`.
4. Send a wake turn marked as the app's (like `reminderWakeText`), never an owner order:
   `[claude-manager] Job j3 run 4/20 (schedule). Delegate to <agent>: <brief>. Last result: <lastResult>. When the worker reports, call job_report with run r17, status ok|failed and a one-paragraph summary.`
5. The manager delegates as usual (worker rows, permissions, stall detection all apply) and calls the new MCP tool `job_report(runId, status, summary)` (`src/mcp/mcp.jobs.ts`).
6. No report within `maxRuntimeMin` → run `timeout` (counts as a failure). `failStreak ≥ failPause` → pause `errors`.
7. Loop: after an `ok` run, the host runs `checkCmd` in the project cwd with `Bun.spawn`, 120 s timeout, output discarded except exit code and duration. Exit 0 → job `done`. Otherwise the next run is due after `gapMin`; its brief gets "check still failing (exit N)".
8. Schedule: compute the next `nextDueAt` from `every` or `at`+`days` in `tz` (`src/jobs/job.next.ts`, pure). Full cron syntax is later; verify whether Bun ships a cron parser at that time before writing one.
9. Spend per run: cost of the agent's worker usage rows in that manager session between `startedAt` and `endedAt` (`src/db/agents.repository.ts`). If unattributable, record no cost; runs stay bounded by `maxRuns` and runtime.

## 5. Manager awareness (events)

`EVENT_TEMPLATES` in `src/events/events.log.ts` gains: `job.finished` ("Job {detail} finished"), `job.failed`, `job.paused`, `job.expired`, `job.done`. Managers already hear the event log at session start; the wake turn covers live sessions. The MCP status tool lists the project's active jobs so a manager can answer "what is scheduled here?".

## 6. UI

- **Jobs page** `#/jobs` (sidebar under Reminders): table per job: type badge, agent avatar, project, next run / last run, runs n/max, spend today vs cap, status chip (active, paused: errors/budget/owner/manager-missing, done, expired). Row actions: Run now, Pause/Resume, Extend 7 days, Edit, Delete. Expand: last 20 runs (status, duration, cost, summary, link to the worker/session).
- **New job** form (also from agent detail "Use on a schedule…" and manager page): agent picker, project, type, brief, schedule fields (every / daily at + weekdays) or loop fields (check command, gap), caps with defaults shown, expiry. Inline warning when `checkCmd` is empty ("loop stops only at max runs").
- **Manager page**: "Jobs here" strip with next run and a link.
- **Home**: "Needs you" includes paused-by-errors jobs.
- States: empty ("No jobs. Schedule an agent from its page."), loading, error, read-only, phone width.

## 7. CLI

```
claude-manager job add <agent> --every 60m | --at 08:00 [--days mon-fri] --brief "<text>" [--project .] [--division id] [--max-runs n] [--usd-per-day n] [--expires 7d]
claude-manager job add <agent> --loop [--check "<cmd>"] [--gap 1m] --brief "<text>" …
claude-manager job list [--project .] [--all]
claude-manager job run|pause|resume|extend|rm <id>
claude-manager job runs <id> [--limit 20]
```

## 8. Tasks

Wave 1: J1, J2 parallel. Wave 2: J3, J4 parallel. Wave 3: docs (writer, README + CHANGELOG).

### J1 job store and pure logic (coder, sonnet)
**Owns** `src/jobs/job.types.ts`, `job.limits.ts`, `job.store.ts` (CRUD + validation + history), `job.next.ts`, `job.ledger.ts` (runs JSONL).
**Tests** `test/job.store.test.ts`, `test/job.next.test.ts`:
- defaults applied; caps above ceilings → CliError naming the field; `every: 10` → error;
- manager-created job starts paused; manager-supplied `checkCmd` → error;
- `next`: every 60 from 10:05 → 11:05; daily 08:00 mon–fri on Friday 09:00 → Monday 08:00 in `Asia/Jakarta`; DST zone case (`Europe/Berlin` March);
- expiry and status transitions; ledger append + tail; corrupt line skipped with a logged warning, not swallowed.

### J2 events and MCP (coder, sonnet)
**Owns** `src/events/events.log.ts` (templates only), `src/mcp/mcp.jobs.ts` (new: `job_report`, `job_list`), `src/mcp/mcp.tools.ts` (register), `src/policy` touch-point for the unattended flag (one function in the file that resolves Ask cells; J2 names it in its report).
**Tests** `test/mcp.jobs.test.ts`: report for an unknown run → error; report twice → second rejected; status `failed` increments failStreak; unattended push resolves to deny, attended unchanged.

### J3 host tick and runner (coder, sonnet; wave 2)
**Owns** `src/host/job.tick.ts` (new), `src/host/job.runner.ts` (new: pick/start manager, wake text, timeout, checkCmd), `src/host/host.wiring.ts` (one interval line).
**Tests** `test/job.tick.test.ts` with a fake registry and clock: due job sends exactly one wake turn; running job + due → `skipped`; 3rd concurrent → waits; budget-paused → no send; timeout → failed, 2nd failure → paused + `job.paused` event; loop with `checkCmd` `true` → done after one run, `false` → second run due after gap; host restart → no catch-up fire.

### J4 API, UI, CLI (coder, sonnet; wave 2)
**Owns** `src/server/jobs.api.ts`, `src/server/jobs.types.ts`, `src/server/api.routes.ts` (register line), `src/web/pages/jobs.page.tsx`, `src/web/components/job.row.tsx`, `job.form.tsx`, `job.runs.tsx`, `src/web/app.routes.tsx`, `src/web/components/shell.sidebar.tsx` (if hire-divisions T3 owns it in the same wave, serialise: J4 after T3), `src/commands/job.command.ts`, `src/commands/commands.registry.ts`.
**Tests** `test/dashboard.jobs.test.ts` (list paginated, create validates, read-only 403), `test/web.jobs.test.tsx` (status chips, empty state), `test/job.command.test.ts` (`--days mon-fri` parsing, `--expires 7d`).

## 9. QA (tester, isolated home)
1. `job add researcher --every 15m --brief "say hi"` in a scratch project; wait for one fire (shorten with a test-only env override of the tick and minimum, documented in J3); worker row appears; run ok; event in the log.
2. Loop with `--check "test -f done.txt"`; create the file after run 1; job ends `done`.
3. Force two timeouts (brief that never reports) → paused: errors; visible on Home.
4. Kill the host mid-run, restart: no duplicate fire; the run is closed as `timeout`.
5. UI: create/edit/pause/extend from the Jobs page; light/dark; 375 px; close the browser afterwards.

## 10. Risks

| Risk | Mitigation |
|---|---|
| Runaway spend | Host-enforced caps (never prompt text), concurrency limit, budget level check before every fire |
| Manager forgets `job_report` | Timeout closes the run; wake text states the exact call; failures pause the job |
| Cost attribution imprecise | Documented; count/runtime caps still bound the job |
| Injection through `lastResult` | Masked, 500 chars, labelled as the previous worker's text, not an order |
| Forgotten jobs | 7-day expiry, Jobs page, paused jobs on Home |
| `checkCmd` runs arbitrary shell | Owner-authored only; shown on the job; runs with the host's rights like a hook the owner wrote |
| Subscription rate limits | Global concurrency cap 2 |
| Wake turns interrupting an owner conversation | Fire only when the manager is idle (same rule as reminder wakes); otherwise retry next tick, at most `maxRuntimeMin` late, then skip |
