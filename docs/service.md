# Service mode

Service mode keeps the dashboard running without a terminal. The OS supervisor
(launchd on macOS, `systemd --user` on Linux) starts it when you log in and
restarts it after a crash. The host that runs manager sessions is still a
separate process, started on demand as before. A dashboard restart leaves it
running.

The supervisor runs the live binary, `~/.claude-manager/bin/claude-manager
dashboard`, so run `claude-manager install` from the compiled binary first.
There is no system service on Windows yet: `service` exits with an error there. Run `claude-manager open --start` instead. It starts the dashboard in a hidden window if it is not running, then opens the page (the host starts on demand, as before). Start at login comes with the native Windows app, coming in a later release.

## Install

    claude-manager service install

If a dashboard you started by hand is already on the port, stop it first (Ctrl+C
in its terminal). Install writes:

- macOS: `~/Library/LaunchAgents/dev.claude-manager.dashboard.plist`
  (`RunAtLoad`, restart on a non-zero exit, at most every 10 s)
- Linux: `~/.config/systemd/user/claude-manager.service`
  (`Restart=on-failure`, `KillMode=process`, `WantedBy=default.target`)

Only `PATH`, `HOME`, `USER`, `LANG`, `TMPDIR` and `CLAUDE_MANAGER_*` are copied
into the unit, never the rest of your environment. `claude-manager install` and
`claude-manager update` restart an installed service so it runs the new binary.
The dashboard's **Run in the background** card does the same from the browser.

## Status, start, stop, restart

    claude-manager service status [--json]
    claude-manager service start | stop | restart

`status` shows whether the service is installed and running, its pid, the unit
file and the log path. On macOS, `stop` lasts until the next login or `start`.
Restarting from the dashboard exits the process with code 75 and the supervisor
starts it again.

## Logs

    claude-manager service logs [-n 50] [-f]

stdout and stderr go to `~/.claude-manager/logs/daemon.log`.

## Uninstall

    claude-manager service uninstall

This stops the service and removes its unit file. `claude-manager uninstall`
does this too once no install is left.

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
