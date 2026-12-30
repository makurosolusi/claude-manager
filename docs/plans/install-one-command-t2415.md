# One command that installs, updates, repairs and starts (T-2415)

The owner's words (30 Dec 2026): are the two install lines (install.sh, install.ps1) smart when run: do they see that it is already installed and update, recognise the machine, install and start the service by themselves on Mac, Linux and Windows, so that one only has to use it?

## Where it stands

`install.sh` recognises the machine, updates an older version and installs the service, but on an already current version it stops at once: a broken setup is not repaired and a stopped service is not started. `install.ps1` does not see an installed version, installs no service, tries a download once and ends with homework ("Next steps: 1. … 2. …"). Neither looks whether Claude Code is there, and neither ends with the dashboard open. No test proves "installed and running" on any real system.

## The rule

The scripts only fetch the right program. Everything smart is one command in the program, the same on every system: **`claude-manager setup ready`**. Both scripts end with it, always, also when nothing had to be downloaded. Running it again is always safe and changes nothing that is fine.

### `claude-manager setup ready [--no-service] [--no-claude] [--no-open] [--json]`

| step | already fine | else |
|---|---|---|
| Claude Code setup (hooks, agents, live program) | left alone, engine not restarted | installed or repaired (`installClaudeSetup`) |
| Claude Code itself | left alone | installed with its own official installer (`CLAUDE_INSTALL_COMMAND`), said in one line first; fails → one line with that command, the rest goes on |
| Service | running → left alone | not installed → installed and started; stopped → started; its file out of date → written again |
| A dashboard started by hand on the port | – | ours, no terminals open in it → stopped, the service takes over; ours with terminals open → left, said in one line |
| The port is taken by another program | – | the next free port (up to 20 higher) is saved as the dashboard port, said in one line |
| No service possible (container, no login session, `--no-service`) | – | the dashboard is started on its own so it can be used now; one line says it will not start by itself after a restart, and why |
| Dashboard answers (20 s, Windows 60 s) with this version | – | exit 1 with the reason and the last line of the log |
| Browser | a page was already served before this run → not opened again (it reloads by itself) | opened when there is a screen and a person at the terminal; else the address (over ssh with the tunnel line) |

Ends with at most three lines: `claude-manager 3.36.0 is ready (updated from 3.35.0).` · `Dashboard: http://127.0.0.1:5757` · `It starts by itself when you log in.` No "next steps".

Sleep mode: refuses as `install` does, before anything changes. Root through `sudo`: refused by the script today for the service; stays, with "run it again without sudo". A real root login (no `SUDO_USER`) with a systemd user session is treated like any other user.

### install.sh

- Same version, or the installed one is newer than the latest and no version was asked for → nothing is downloaded: "claude-manager 3.36.0 is already the newest here; checking the setup" → `setup ready`. `--force` still downloads.
- Older → "Updating 3.35.0 to 3.36.0" as today → `setup ready`.
- A pinned old version without `setup ready` (its `setup --help` does not list `ready`) → today's steps.
- `--no-service`/`CLAUDE_MANAGER_NO_SERVICE` are passed on.

### install.ps1

- Reads the installed version (`%CLAUDE_MANAGER_HOME%` or `~\.claude-manager`, `bin\claude-manager.exe -v`), compares with the latest (the `releases/latest` redirect), same three cases as above.
- Three tries per download with a short pause. `CLAUDE_MANAGER_RELEASE_DOWNLOAD` as in install.sh, so a test can serve its own release.
- `& $exe setup ready` instead of `install`; the old "Next steps" text goes.
- Works from Windows PowerShell 5.1 and PowerShell 7, without admin rights.

## Proof

1. Unit tests with fakes for every row of the table; the script tests that exist (`test/install.sh*.test.ts`, `test/install.ps1.test.ts`).
2. Real systems on GitHub: `scripts/install.ci.ts`, see below. The full Windows suite stays paused.
3. The bare Linux containers of ci.yml (`scripts/ci.linux.smoke.sh`): one command ends with a dashboard that answers on 5757, without systemd.

Never on the owner's own computer with his real folders.

### The real-system trial (`scripts/install.ci.ts`)

- **Where:** a job `install` in `.github/workflows/desktop.yml`, matrix `ubuntu-latest`, `macos-15`, `windows-latest`, only when the last commit says `Desktop-Jobs: install`. Without that line, and for the other names, everything stays as it is. The script refuses anywhere but on a GitHub-hosted machine (like `desktop.ci.ts`): it installs into the real home of the machine.
- **Programs:** old = the real newest release from GitHub (binary and its own SHA256SUMS). New = this source, its version raised by one minor in the job's own checkout, built by `bun run build`. Both are served by the script itself in GitHub's release layout; which one is "latest" can be switched. The release server counts requests per file, so "nothing was downloaded" is a fact, not a guess.
- **The command is the owner's own line**, only with our server as host: `curl -fsSL <base>/<repo>/releases/latest/download/install.sh | sh`, and `irm <base>/…/install.ps1 | iex` in Windows PowerShell 5.1 **and** in PowerShell 7 (case 1 in 5.1, case 2 in 7, the others in 5.1). `CLAUDE_MANAGER_RELEASE_DOWNLOAD` points to the server.
- **Linux** first gets what a normal login has: `loginctl enable-linger`, `XDG_RUNTIME_DIR`, `DBUS_SESSION_BUS_ADDRESS`.

| # | Before | Expected after the one command |
|---|---|---|
| 1 | nothing of ours, no Claude Code | exit 0; the last lines name the version and the address; the service is installed and running; `GET /api/session` on 5757 answers; the running version is the new one; `claude --version` answers |
| 2 | case 1, everything fine | exit 0; no program downloaded; the same dashboard process as before; ≤ 15 s |
| 3 | service stopped (`claude-manager service stop`) | exit 0; no program downloaded; service running; dashboard answers |
| 4 | everything removed; the old release installed with its own script, its service running | exit 0; says it updates old to new; service running with the new version; a chat folder and a settings change made under the old version are still there |
| 5 | service uninstalled; `claude-manager dashboard` started by hand | exit 0; one dashboard, now the service's; the by-hand process is gone |
| 6 | the program file is damaged (cut to half) | exit 0; downloaded again; dashboard answers |

Every case leaves: the command's output, its time, service status, log tail, the process list of ours, in `$RUNNER_TEMP/install-ci`, and a table in the job summary. One failed case does not stop the next. Exit 1 when any case failed or none ran.
