# Service mode

Service mode keeps the dashboard running without a terminal. The OS supervisor
(launchd on macOS, `systemd --user` on Linux, Task Scheduler on Windows) starts it when you log in and
restarts it after a crash. The host that runs manager sessions is still a
separate process, started on demand as before. A dashboard restart leaves it
running.

The supervisor runs the live binary, `~/.claude-manager/bin/claude-manager
dashboard`, so run `claude-manager install` from the compiled binary first.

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

Only `PATH` (not on Windows, where the task inherits yours), `HOME`, `USER`, `LANG`, `TMPDIR` and `CLAUDE_MANAGER_*` are copied
into the unit, never the rest of your environment. `claude-manager install` and
`claude-manager update` restart an installed service so it runs the new binary.
The dashboard's **Run in the background** card does the same from the browser.

## Status, start, stop, restart

    claude-manager service status [--json]
    claude-manager service start | stop | restart

`status` shows whether the service is installed and running, its pid (not on
Windows), the unit file and the log path. On macOS, `stop` lasts until the next login or `start`.
Restarting from the dashboard exits the process with code 75 and the supervisor
starts it again.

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
`InteractiveToken`, least privilege). It has no time limit, ignores a second
start while it runs, keeps running on battery, and the scheduler restarts it
after a failed exit (every minute, up to 3 times).

The task runs the dashboard in the foreground, so `service stop` ends it
(`schtasks /End`) and `service status` reads its state from Task Scheduler. The
scheduler reports no pid, so `status` shows "running" without one.
`claude-manager update` and `install` restart the task (`/End`, then `/Run`) so
it runs the new binary; the running `.exe` is moved aside first, as for any
update. Task Scheduler can also be used directly: `schtasks /Query /TN claude-manager`.

No console window stays open. Task Scheduler runs a hidden PowerShell
(`-WindowStyle Hidden`) that starts the dashboard with no window (.NET
`CreateNoWindow`), the same method `open --start` uses. A PowerShell window can
flash for a moment at login. This needs Windows PowerShell 5.1 (Windows 10 and
later; Windows 8 and Server 2012 also ship it). `service logs -f` is not
available on Windows: use `Get-Content -Wait -Tail 50 <log>`.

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

`service status` reminds you while linger is off. It is never enabled for you.
