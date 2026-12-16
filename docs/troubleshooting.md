# Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `claude-manager: command not found` | The install directory is not in `PATH`. `install.sh` prints `warning: <dir> is not in PATH`. | Add `export PATH="$HOME/.local/bin:$PATH"` to your shell profile, then open a new shell. |
| `ssh host 'claude-manager ...'`: `command not found` (works in a login shell) | A non-interactive ssh shell has a short PATH without `~/.local/bin`. `claude-manager doctor` warns "PATH for SSH commands". | Run `claude-manager install` on that host: it adds a marked PATH block to `~/.zshenv` (zsh, and always on macOS) or `~/.bashrc` (bash on Linux). On a Mac whose login shell is bash, sshd's bash ignores `~/.bashrc`: run `chsh -s /bin/zsh` so the `~/.zshenv` block applies (or use `ssh host bash -lc 'claude-manager ...'`). `claude-manager nodes` calls are not affected. Other shells (fish): put the directory on PATH in their non-interactive startup file yourself. |
| `error: port 5757 is in use; try --port <n>` | Another process holds the port, often a running dashboard. | Stop the other process, run `claude-manager dashboard --port <n>`, or set `dashboardPort` in `config.json`. |
| Empty dashboard, or `stats` prints `no requests since ...` | No transcripts were found. `sync` reports `scanned 0 transcripts`. | Claude Code writes transcripts to `~/.claude/projects`, or to `$CLAUDE_CONFIG_DIR/projects` if that variable is set. Set it to the directory Claude Code uses, then run `claude-manager sync`. |
| Costs differ from your bill | Costs are estimates at API list prices. Subscription plans are not billed this way, and background calls are not in transcripts. | Expected. See [Usage analytics and privacy](privacy.md). |
| `warning: no rates for <model> (cost shown as 0)` | The model has no rates in the built-in table, Claude Code's cache, or `pricing.json`. | Add the model ID to `~/.claude-manager/pricing.json`, then run `claude-manager sync`. |
| Windows: `claude-manager` is not recognized | The install updated your user PATH, but this terminal started before that. | Open a new terminal. If it still fails, check that `%USERPROFILE%\.claude-manager\bin` is on your user PATH (the installer prints a warning when it could not change it), or run `claude-manager install` again. |
| Windows: SmartScreen blocks the `.exe` | The builds are not signed yet. | Choose **More info**, then **Run anyway**. Check the file against `SHA256SUMS` first. |
| Windows: Claude Code is not found, or the message mentions a `.cmd` launcher | npm installs `claude.cmd`, which claude-manager can't start without a shell. If a `claude.exe` sits next to it, that one is used. | Install Claude Code with the native installer (`irm https://claude.ai/install.ps1 \| iex`), or set the path of its `claude.exe`: `claude-manager config set claudePath C:\path\to\claude.exe`. |
| Windows: a console window flashes when claude-manager runs a command | claude-manager starts its child processes hidden, so this is a bug. | Report which command was running. |
| Windows: hooks feel slow | The hook starts `cmd.exe` and then claude-manager on every tool call. Antivirus scanning of the `.exe` adds to that. | Not verified: exclude `%USERPROFILE%\.claude-manager\bin` in your antivirus (Windows Security, Virus & threat protection, Exclusions) if your policy allows. |
| Windows: files named `claude-manager.exe.old-<number>` in the bin folder | `update` can't delete the old `.exe` while something still runs it, so it moves it aside. | Nothing to do. The next update deletes them once nothing uses them. |
| Windows: `service install` fails, or the dashboard does not start at login | The task is created with `schtasks`; Group Policy can block creating tasks, and the task only runs while you are logged in. | Read the error `service install` prints, check `claude-manager service status` and the log it names, and look at the task in Task Scheduler (`claude-manager`). `claude-manager open --start` starts the dashboard by hand. |
| A role runs on a different model than its tier (for example `coder` on Opus), or the dashboard marks requests as rerouted | The role file requests the right model, but something overrides it. `claude-manager doctor` flags the usual causes: `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`, `ANTHROPIC_BASE_URL` (a gateway can serve another model than the one requested), a project `.claude/agents/<role>.md` that shadows the installed role, or unmapped `ANTHROPIC_DEFAULT_*_MODEL` aliases. Built-in agents (`general-purpose`, `fork`, `Explore`) and any call that omits a role inherit the main conversation model. | Fix what `doctor` reports (unset the variable, remove the shadow file, or re-run `install`). To pin a built-in agent, define a same-named agent with a `model:`. |
| A manager is paused by the budget | Its spend reached 100% of a daily or weekly limit. A budget pause is never auto-resumed. | Tap **+$5 today** (or `claude-manager budget add`), or raise the limit with `claude-manager budget set --daily <usd>`. |
| `doctor` exits 1 | A check printed `FAIL`. `claude CLI not found in PATH` means Claude Code is missing or not on `PATH`. `cannot parse <path> (Claude Code requires strict JSON)` means `settings.json` is invalid. | Install Claude Code or fix `PATH`, or fix the JSON in the named file. `warn` lines do not change the exit code. Each problem comes with one `Fix:` line. |
| The dashboard says `config.json` is invalid (API error 500) | `~/.claude-manager/config.json` is not valid JSON. | Fix the JSON, or restore a copy from `~/.claude-manager/backups/` (the last 20 are kept). |
| Saving in the dashboard fails with 409 (agent file edited by hand) | An installed agent file was changed after claude-manager wrote it. The dashboard will not overwrite it. | Run `claude-manager install --force`. It overwrites the file and keeps a backup. |
| Agents ask before every tool | That is your Claude Code permission mode; claude-manager asks nothing by default. | Change the mode in Claude Code (shift+tab). `claude-manager policy show` lists anything you set yourself. |
| `doctor` says the policy hook points at a moved binary | The hook in `settings.json` still holds the old binary path. | Run `claude-manager install` to rewrite it. |
| A worker says it was blocked and must report to the manager | You turned on `protect manager`. | Expected. The manager runs the grant command in the message, or decides. To be asked yourself, run `claude-manager protect ask`; to turn it off, `claude-manager protect off`. |
| `doctor` says the policy was compiled by another version | The snapshot the hook reads is from an older binary. | Run `claude-manager install` to recompile it. |
| `install` or `update` refuses to run | Sleep mode is on. | Run `claude-manager sleep off`, then retry. |
| `another claude-manager process is changing config (pid N); try again` | Another claude-manager command or dashboard write holds `~/.claude-manager/config.lock`. | Wait and retry. If no such process is running, check `pid N`. A lock from a dead process is cleared automatically. See the config lock limits below. |
| A project disappeared from the Projects page | It is hidden. Hiding works by path prefix, so a hidden parent folder also hides projects under it. | Open Hidden (N) on the Projects page, which shows "Hidden via" for each entry, or run `claude-manager projects list --hidden`. Unhide it there, or with `claude-manager projects unhide <path>`. |
| Delete permanently is refused (409) | The session is not archived, or it is an empty session that was active in the last 15 minutes, so it may still be starting. | Archive it first. For a live empty session, archive it by hand, or wait until it has been idle for 15 minutes. |
| The Leftover processes card lists my second dashboard | Expected. Any other `claude-manager dashboard` process is shown. | If its terminal is still open, it is listed under "Other dashboards", not counted as a leftover. Stop it from that terminal. |
| A worker looks stalled ("Stalled · idle N min") | No heartbeat for 5 minutes beyond its foreground Bash timeout. It may be waiting on an external condition or hung. | Run `claude-manager workers status` to see the last tool and idle time. Ask the manager to check it, or message or stop it (`claude-manager workers stop <manager> <task>`). An idle interactive manager is not woken automatically (Claude Code limit), so check yourself or rely on its CronCreate check. |
| `Permission denied` when running a manually downloaded binary | The file is not executable. The shell prints this message, not claude-manager. | Run `chmod +x` on the binary, for example `chmod +x ~/.local/bin/claude-manager`. |

Config lock limits: the lock checks the holder's pid, which only works on the same machine. On network filesystems, or in containers that share `~/.claude-manager`, it falls back to an age check, and a lock older than 2 minutes is treated as abandoned.

## `doctor` says "sign-in: Claude Code is not logged in"

`claude-manager doctor` runs `claude auth status` the way the host does for a manager (with the current connection from the Claude page applied). Not logged in means managers will fail too. Over SSH on macOS the login keychain is locked, so a login made at the Mac's screen is not visible in that shell. Any one of these fixes it:

- Add a connection (proxy token or API key) under Settings, Claude, Connections.
- Run `claude setup-token` once, then export `CLAUDE_CODE_OAUTH_TOKEN` for the host's environment.
- Log in at the Mac's own screen (`claude` then `/login`) and start the host from there.

A warn instead of a fail means `claude auth status` gave no answer within 10 seconds; run it by hand to see why.

## Secrets are saved in the file store on macOS

Settings › Telegram and the doctor's "Secrets" line say where secrets are saved. Normally that is the login keychain. A host started from an SSH session (for example by `claude-manager host restart` over SSH) often can't use it: the login keychain is locked there, or macOS refuses writes from that session. Secrets then go to `~/.claude-manager/secrets/<name>` (mode 600, folder 700). These files are not encrypted: any program running as your user can read them. Secrets saved earlier in the keychain are still read, and nothing is lost.

To go back to the keychain: run `security unlock-keychain ~/Library/Keychains/login.keychain-db`, then `claude-manager host restart`, or restart the host from the Mac's own screen. The store is checked again at least once a minute, so the next save after unlocking goes to the keychain. While the keychain is locked, `secret rm` fails with the unlock command instead of leaving an older keychain copy behind.

## A chat says a connection was rejected, or all connections are exhausted

Where to look: Settings, Claude, Connections (`#/settings/claude`). Each entry shows its state and, under Failover history, why and when claude-manager switched.

| Symptom | Cause | Fix |
|---|---|---|
| "Expired or rejected" (red) | The proxy or API answered 401/403 for that token, and one check call right after failed too: expired, revoked or wrong. One cheap real call checks it again after 1, 2 and 5 minutes, then every 10; when that goes through, the mark clears by itself (also on every entry with the same token). | Wait for the recheck, or replace the token on that entry (Test checks it). The next chat or failover uses it again. |
| "Exhausted until HH:MM" | A usage limit or 429. The time is the reset the error gave, or a 5, 15, 60 minute backoff. | Wait, or add another connection. Nothing to fix. |
| Every connection exhausted or rejected | No usable entry; chats wait for the earliest reset, or for the next recheck of a rejected entry, and resume by themselves when one works. You get one alert with the cause (not repeated for 6 hours) and one "kembali normal" note when it works again. A worker the outage stopped is listed in its manager's next turn as "stopped by the outage: relaunch it or report it"; the manager relaunches it (one you stopped yourself is not). | Replace rejected tokens, or add a connection. |
| A chat still seems to use an old token | A saved change reaches a running chat at its next turn boundary: the host restarts that chat's Claude process on the new connection and resumes the same conversation (a chat in the middle of a turn waits for it to end). A 401 re-reads the saved list first: if the token changed, the failed turn runs again by itself; if it is the same, one check call goes through that entry: if it works, the turn runs again on it; else the entry is marked rejected and failover applies. | Wait for the turn to end, or use **Restart when idle** in the chat's health strip. No host restart is needed. |
| The card says a settings file sets ANTHROPIC_*, and failover does not happen | `env` in a Claude settings file overrides the list. | **Move to Connections** on the banner, which imports it into the list. |
| It switched, but I expected the first entry | The current connection is sticky: it stays until it fails or you pick another, so it does not flip back. | Pick Manual and Prefer the entry, or move it to the top and restart the chat. |
| The quota shows "unknown" | Proxy quota is not polled. | Use the proxy's own page. |

The token is in each chat's environment (Claude Code reads it there), so a tool or agent running in a chat could print it with `printenv`; that is inherent, not a leak of the list file. Only use tokens you accept that for.

Rotating several Claude subscription accounts to get around usage limits may break Anthropic's terms; the list is meant for your own proxy tokens and API keys.
