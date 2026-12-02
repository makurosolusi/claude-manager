# Jobs

A job runs an agent for you, in one of three ways:

- **Task**: run once.
- **Schedule**: every 15 minutes or more (`--every 1h`), or daily at a time (`--at 08:00`, optionally `--days mon-fri`).
- **Loop**: run again and again until a check command passes (`--check`).

Each run is its own unattended manager session. It never pushes or deploys. Managers hear about job events.

## Dashboard

The **Jobs** page lists jobs with their status and run history. You can pause, resume, extend and delete a job there.

## CLI

```bash
claude-manager jobs add tester --every 1h --brief "run the tests and report new failures"
claude-manager jobs add docs-writer --at 08:00 --days mon-fri --brief "update the changelog"
claude-manager jobs add coder --loop --gap 5m --check "bun test" --brief "make the tests pass"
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

A job a manager creates starts paused ("waiting for your OK") until you run `jobs resume <id>`. Anyone may pause a job.

Run `claude-manager guide jobs` for the full options.
