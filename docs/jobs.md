# Jobs

A job runs an agent for you, in one of three ways:

- **Task**: run once.
- **Schedule**: every 15 minutes or more (`--every 1h`), or daily at a time (`--at 08:00`, optionally `--days mon-fri`).
- **Loop**: run again and again until a check command passes (`--check`).

Each run is its own unattended manager session. It never pushes or deploys. Managers hear about job events.

A run that failed for a passing reason (the session crashed, or the connection dropped) and only read things is tried once more about 5 minutes later, inside the same caps. A good second try says "Second try" in the history and tells you nothing; a second failure is reported once, as "Tried twice".

## Dashboard

The **Jobs** page lists jobs with their status and run history. **New job** opens a side sheet (What, When, Limits) that shows the schedule in words and its next three runs; **Create and run now** also starts the first run. From a job's menu or its page you can edit it (same sheet), run it now, pause, resume, extend and delete it. An agent's page links to the sheet with that agent picked.

## CLI

```bash
claude-manager jobs add tester --every 1h --brief "run the tests and report new failures"
claude-manager jobs add docs-writer --at 08:00 --days mon-fri --brief "update the changelog"
claude-manager jobs add coder --loop --gap 5m --check "bun test" --brief "make the tests pass"
claude-manager jobs edit j1 --at 09:00 --usd-per-day 2   # only the flags given change
claude-manager jobs run j1          # owner only: starts on the host's next tick
claude-manager jobs list            # --all for every project, --json for machines
claude-manager jobs show j1
claude-manager jobs runs j1         # status, time, cost, summary
claude-manager jobs pause j1
claude-manager jobs resume j1       # owner only
claude-manager jobs extend j1 --days 7   # owner only
claude-manager jobs rm j1           # history stays
```

Other flags: `--project <dir>`, `--division <id>`, `--tz <zone>`, and the caps below. `--check` is owner only.

## Safety defaults

| Cap | Default | Flag |
|---|---|---|
| Runs | 20 | `--max-runs` |
| Time per run | 30 min | `--max-runtime` (minutes) |
| Spend per day | $1 | `--usd-per-day` |
| Expiry | 7 days | `--expires` |
| Pause after failures | 2 | `--fail-pause` |
| Running at once | 2 | not a flag |

A job a manager creates starts at once, inside the caps above. You get a notice (a dashboard notice, a system notification and, when Telegram is linked, a message) with what the job is, its schedule and its cost cap, and a link to pause it (`#/jobs/<id>`, or `jobs pause <id>`). A manager may edit only its own jobs; an edit applies at once and you are told again. A manager may have at most 10 live jobs, and every create and edit is written to the event log (`job.created`, `job.edited`). `--check` stays owner only. Anyone may pause a job. Jobs made before this change that are still "waiting for your OK" stay paused until you resume them.

An edit follows the same rules and caps as a create; a new schedule moves the next run. **Run now** makes the job due at once: the host starts it on its next tick (within a minute) through the usual path, so every cap above still applies. It is refused while the job's last run is still open (HTTP 409) or its runs are used up.

API: `PATCH /api/jobs/:id` (edit) and `POST /api/jobs/:id/run` (run now), next to `POST /api/jobs` and `POST /api/jobs/:id/{pause,resume,extend}`.

Run `claude-manager guide jobs` for the full options.
