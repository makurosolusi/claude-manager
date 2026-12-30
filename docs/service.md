# Service mode

Service mode keeps the dashboard running without a terminal. The OS supervisor
(launchd on macOS, `systemd --user` on Linux, Task Scheduler on Windows) starts it when you log in and
restarts it after a crash. The host that runs manager sessions is still a
separate process, started on demand as before. A dashboard restart leaves it
running.

The supervisor runs the live binary, `~/.claude-manager/bin/claude-manager
dashboard`, so run `claude-manager install` from the compiled binary first.

## Everything in one command

    claude-manager setup ready [--no-service] [--no-claude] [--no-open] [--json]

It installs or repairs the Claude Code setup, Claude Code itself
(`--no-claude` or `CLAUDE_MANAGER_NO_CLAUDE=1` skips that), the service and the
dashboard, and is safe to run again: what is fine is left alone. A newer version
already in place stays, unless `CLAUDE_MANAGER_VERSION` names the one you want.
While an update is running it waits for it (at most 5 minutes). A dashboard you
started by hand makes way for the service unless terminals are open in it. When
another program holds the port, the next free one (up to 20 higher) becomes the
dashboard port. Where no service is possible (no systemd, `--no-service` or
`CLAUDE_MANAGER_NO_SERVICE=1`) the dashboard is started on its own. Under `sudo`
nothing is started: run it again without `sudo`. A dashboard that is still
starting gets up to 3 minutes. It exits 1 when the setup failed or the dashboard
does not answer, and is refused while sleep mode is on.

## Install

    claude-manager service install

If a dashboard you started by hand is already on the port, stop it first (Ctrl+C
in its terminal). Install writes:

- macOS: `~/Library/LaunchAgents/dev.claude-manager.dashboard.plist`
  (`RunAtLoad`, restart on a non-zero exit, at most every 10 s)
- Linux: `~/.config/systemd/user/claude-manager.service`
  (`Restart=on-failure`, `KillMode=process`, `WantedBy=default.target`)
- Windows: a Task Scheduler task named `claude-manager`, defined by `~/.claude-manager/claude-manager.task.xml` and registered with `schtasks /Create /XML`
  (see [Windows](#windows))

A dashboard told to stop gets 10 s, then it is killed (`ExitTimeOut`,
`TimeoutStopSec`), so one that hangs cannot hold up an update. A service
installed before this limit existed gets it from `claude-manager service install`,
`update`, or `claude-manager setup repair`, which the app runs each time it opens.
Only the missing line is added and nothing restarts: Linux reads it after
`daemon-reload`, launchd at the next time it loads the file (your next login).
A service file without Claude Code's folders on its `PATH` is still rewritten and
reloaded by `setup repair`. Your own lines are left alone.

Only `PATH` (not on Windows, where the task inherits yours), `HOME`, `USER`, `LANG`, `TMPDIR` and `CLAUDE_MANAGER_*` are copied
into the unit, never the rest of your environment. `claude-manager install` and
`claude-manager update` restart an installed service so it runs the new binary.
The dashboard's **Run in the background** card does the same from the browser.

## Status, start, stop, restart

    claude-manager service status [--json]
    claude-manager service start | stop | restart

`status` shows whether the service is installed and running, its pid (not on
Windows), the unit file and the log path. On macOS, `stop` lasts until the next login or `start`.
A service you stopped stays stopped through an update, going back, putting a version back, `install` and `setup repair`.
Restarting from the dashboard exits the process with code 75 and the supervisor
starts it again. Settings › System › Apply now uses the same exit to move the dashboard
to a new address or port; if the new one is not confirmed within 30 seconds of
serving, or cannot start, the old values come back and the service restarts on
them (on Linux after `systemctl --user reset-failed`, because systemd stops
restarting a service after 5 starts in 300 s). A new change is refused for 5 minutes after one went back.
On Linux every `service start`, `restart` and `install` runs `reset-failed` first,
so a service that gave up after a crash loop starts again.

A new version that keeps stopping goes back to the earlier one by itself. The
start that decides this does not serve: it waits for the update helper (10
minutes at most) and then leaves with 75. A stop or restart you ask for never
counts as a crash.

## Logs

    claude-manager service logs [-n 50] [-f]

stdout and stderr go to `~/.claude-manager/logs/daemon.log`.

## Uninstall

    claude-manager service uninstall

This stops the service and removes its unit file. `claude-manager uninstall`
does this too once no install is left.

## Windows

No administrator rights are needed: the task belongs to your account, runs only
while you are logged in, and starts at every login (`LogonTrigger`,
`InteractiveToken`, least privilege, priority 5). It has no time limit, ignores
a second start while it runs, and keeps running on battery.

Task Scheduler restarts a task only when it cannot start one, so the task runs
a hidden PowerShell script that is the supervisor itself:

- It starts the dashboard with no window (.NET `CreateNoWindow`, the method
  `open --start` uses) and runs it inside a job object that the script itself joined first and that closes with it.
  Ending the task (`schtasks /End`, `service stop`) therefore ends the
  dashboard too and never leaves one holding the port.
- It starts the dashboard again after any non-zero exit (the dashboard's own
  restart request exits 75), waiting 5 s between starts. After 5 starts within
  2 minutes it gives up, and the service stays down until `service start`.
  Exit code 0 stops it.
- It rotates `daemon.log` (5 MB, one older copy) before each start.

From a terminal, `service restart`, `install` and the restart after an update
run `schtasks /End`, wait up to 10 s for the task to stop, then `/Run`. From
the dashboard's own page, restart exits the process with 75, install registers
the new task definition in place (it applies from the next start) and then
restarts, and uninstall deletes the task and then stops it.

The dashboard's Update button runs a detached helper that outlives the
dashboard's exit with 75. On Windows, WMI starts that helper outside the task's
job object, so it goes on while the task is ended. If WMI or PowerShell is
blocked, the log says so and the helper starts the usual way; it may then end
with the task, and a failed update is not rolled back by itself: run
`claude-manager update` again from a terminal. On Linux, an update, a going
back and a rollback run `systemctl --user reset-failed` first, so systemd's
start limit does not refuse the restart. On every system: when the old version
is back and no dashboard answers within 60 s, the helper restarts the service
once. If the dashboard came up on another port, the helper finds it through the
dashboards' own records. A new version that can't answer the health check counts
as working only if the old one couldn't either, or when you are going back.

`service status` reads the state from Task Scheduler; it reports no pid, so
`status` shows "running" without one. You can also use
`schtasks /Query /TN claude-manager`.

A PowerShell window can flash for a moment at login, then nothing stays open.
This needs Windows PowerShell 5.1 (Windows 10 and later) and nested job
objects (Windows 8 and later). If `service install` prints "Access is denied",
a policy or security software blocks new scheduled tasks for your account
(Group Policy "Prohibit New Task Creation"); no admin rights are needed
otherwise. `service logs -f` is not available on Windows: use
`Get-Content -Wait -Tail 50 <log>`.

## macOS: Full Disk Access

macOS privacy controls (TCC) can stop background agents from reading
`~/Documents`, `~/Desktop` or `~/Downloads`, where repos often live. The
supervised dashboard checks `~/Documents` when it starts. If access is
blocked, `service status` and the dashboard show:
"macOS blocked access to ~/Documents: grant Full Disk Access to
~/.claude-manager/bin/claude-manager, or move repos". To grant it, open System
Settings > Privacy & Security > Full Disk Access.

## Linux: linger

A `systemd --user` service only runs while you are logged in. To keep it
running after logout, run this once:

    loginctl enable-linger $USER

`service status` reminds you while linger is off. On a desktop it is never
enabled for you. On a headless machine (Linux with no `DISPLAY` and no
`WAYLAND_DISPLAY`, such as a VPS), `service install` runs
`loginctl enable-linger <user>` for you before it starts the service. If linger
is still off afterwards (no polkit), install polkitd or run
`sudo loginctl enable-linger <user>`. The attempt is the constant
`AUTO_LINGER_HEADLESS` in `src/service/service.linux.ts`.

## Linux server (VPS)

Service mode needs systemd as the running init (`/run/systemd/system` exists).
Without it (most containers), `service install` says so; run
`claude-manager dashboard` under the container's restart policy, or in tmux.

Run `systemctl --user` as a real login of the same user: log in over ssh, not
`su` or `sudo`. If a step fails with a bus error, the error says to do that or
to `export XDG_RUNTIME_DIR=/run/user/$(id -u)`. root uses the same user unit.
