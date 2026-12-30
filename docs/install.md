# Install, upgrade and uninstall

## Install script

```bash
curl -fsSL https://github.com/makurosolusi/claude-manager/releases/latest/download/install.sh | sh
curl -fsSL https://github.com/makurosolusi/claude-manager/releases/latest/download/install.sh | sh -s -- --version 2.3.1 --quiet
```

The same command installs, updates and repairs, on macOS and Linux here and with [`install.ps1`](#windows) on Windows. Run it again at any time. It ends with `claude-manager setup ready`, which installs or repairs the hooks and agents, installs Claude Code with its own installer when it is missing, installs or starts the background service and opens the dashboard (over SSH or without a screen it prints the address). See [`setup ready`](#setup-ready).

The script prints one step per stage (detecting the platform, resolving the version, downloading, verifying the SHA-256 checksum, installing), with a progress bar for the download when stderr is a terminal. When output is piped, or `CI`, `NO_COLOR` or `TERM=dumb` is set, it prints plain lines with no control characters.

| Option | Env | Effect |
|---|---|---|
| `-V`, `--version X` | `CLAUDE_MANAGER_VERSION` | Release to install (default `latest`) |
| `-f`, `--force` | `CLAUDE_MANAGER_FORCE=1` | Download again when up to date; replace a file that is not claude-manager |
| `-q`, `--quiet` | `CLAUDE_MANAGER_QUIET=1` | Print only warnings and errors |
| `--no-service` | `CLAUDE_MANAGER_NO_SERVICE=1` | Do not install the user service |
| `-h`, `--help` | | Usage |
| | `CLAUDE_MANAGER_INSTALL_DIR` | Destination directory (default `~/.local/bin`) |

Behavior:

- It shows what it replaces (`Updating 2.2.0 -> 2.3.1`). When no version is asked for and the installed one is the latest or newer, it downloads nothing, says so and still runs the setup. `--version` and `--force` download.
- It checks write permission and free space first, downloads into a temp directory next to the destination, verifies the checksum, then renames the file into place. The temp directory is removed on failure, Ctrl-C and `SIGTERM`. A checksum mismatch deletes the download and installs nothing. Without `sha256sum` or `shasum` it refuses to install.
- Transient network errors are retried three times and a partial download is resumed. It honors `HTTPS_PROXY`. It uses `curl`, or `wget` when curl is missing.
- It refuses unsupported systems with the reason: Windows (use [`install.ps1`](#windows)), musl Linux (Alpine) and unknown architectures. On an Intel shell under Rosetta it installs the native arm64 build.
- It never uses `sudo`. It puts the install folder on your PATH when needed (one marked line in `~/.zshenv`, `~/.bashrc` on Linux bash, `~/.bash_profile`, the fish `conf.d` folder or `~/.profile`; re-running adds nothing twice), then runs `claude-manager setup ready`. When that fails, the script exits 1; the program stays installed, and running the command again is safe. `--no-service` or `CLAUDE_MANAGER_NO_SERVICE=1` is passed on.
- A release pinned with `--version` that has no `setup ready` is set up with `claude-manager install` and `claude-manager service install`; each prints its own one-line fix when it fails. There the service is skipped, with the reason, where no user service manager answers or when you run as root.
- CI runs this script on a headless server: the `linux-vps` job installs a fresh build in bare Ubuntu 24.04 (non-root, under `/home`) and Debian 12 (root) containers, then checks `doctor`, `service status` and a folder listing of the home (`scripts/ci.linux.smoke.sh`).
- If `<dir>/claude-manager` is a link to the live binary (`claude-manager install` creates it), a download replaces the link with the downloaded file, and the setup relinks it. "Already up to date" compares with the version behind the link.
- A file at the destination that does not print a version is left alone unless you pass `--force`. A directory is never replaced.

## setup ready

`claude-manager setup ready [--no-service] [--no-claude] [--no-open] [--json]` makes this computer ready and leaves alone what is already fine:

- the hooks and agents, and the program they run; a damaged copy is installed again
- [Claude Code](configuration.md#finding-claude-code), installed with its own installer when missing (`--no-claude` or `CLAUDE_MANAGER_NO_CLAUDE=1` skips it)
- the background [service](service.md): installed, or started when stopped; where none is possible (or with `--no-service`) the dashboard is started on its own, and it says that it will not start by itself after a restart
- the dashboard: it moves to a free port when another program holds its port, and opens in the browser when there is a screen

## Windows

Needs Windows 10 1809 or later, or Windows 11 (x64 or arm64). [Claude Code](configuration.md#finding-claude-code) is installed for you when it is missing. [Git for Windows](https://git-scm.com/downloads/win) is recommended: without it Undo is off, and the status line runs under PowerShell. No admin rights are needed. In PowerShell:

```powershell
irm https://github.com/makurosolusi/claude-manager/releases/latest/download/install.ps1 | iex
```

For a fixed version, save `install.ps1` and run `powershell -ExecutionPolicy Bypass -File .\install.ps1 -Version 2.3.1` (or set `CLAUDE_MANAGER_VERSION`; `CLAUDE_MANAGER_REPO` picks another `owner/name`).

The same command installs, updates and repairs. The script downloads `claude-manager-windows-x64.exe` or `-arm64.exe` for the machine's own architecture only when a newer release than the installed one exists (or you ask for a version), and checks it against `SHA256SUMS`. It then runs `claude-manager.exe setup ready` (see [above](#setup-ready)), which keeps the program at `%USERPROFILE%\.claude-manager\bin\claude-manager.exe`, adds that folder to your user PATH, sets up the background service and opens the dashboard. Set `CLAUDE_MANAGER_NO_SERVICE=1` to leave the service out. A pinned release without `setup ready` gets `claude-manager.exe install`. The script also adds that folder to the PowerShell window it runs in (when you run it as above), so `claude-manager` works there right away; terminals that were already open need a restart. Double-clicking the `.exe` only prints a short note and waits for Enter: it is a command-line tool.

To install by hand, download the `.exe` and `SHA256SUMS` from the Releases page, then:

```powershell
(Get-FileHash .\claude-manager-windows-x64.exe -Algorithm SHA256).Hash.ToLower()
Select-String 'claude-manager-windows-x64.exe' .\SHA256SUMS
.\claude-manager-windows-x64.exe install
```

The two hashes must match. `uninstall` takes the folder off your PATH again.

The builds are not signed yet, so SmartScreen may stop a downloaded `.exe`: choose **More info**, then **Run anyway**. The native Windows app is coming in a later release.

## Manual install

Download `claude-manager-<os>-<arch>` and `SHA256SUMS` from the Releases page, then verify and install:

```bash
grep ' claude-manager-darwin-arm64$' SHA256SUMS | shasum -a 256 -c   # Linux: sha256sum -c
mkdir -p ~/.local/bin
chmod +x claude-manager-darwin-arm64 && mv claude-manager-darwin-arm64 ~/.local/bin/claude-manager
```

If the shell prints `Permission denied`, the file is not executable. Run `chmod +x` on it.

## The live hook binary

`install` and `update` also put `claude-manager` on your PATH: they link `~/.local/bin/claude-manager` (or `$CLAUDE_MANAGER_INSTALL_DIR`) to the live copy, so the terminal, the hooks and agents all run one binary. This is how a local build (`./dist/claude-manager install`) becomes available from any terminal. If the directory is not on PATH, they print a line to add to your shell profile (they never edit your own lines). To make `ssh host 'claude-manager --version'` work without `bash -lc`, they also put one marked block (`# >>> claude-manager PATH >>>` ... `# <<< claude-manager PATH <<<`) at the top of `~/.zshenv` (zsh login shell, and always on macOS) or `~/.bashrc` (bash on Linux), unless the directory is already on the PATH an ssh command gets; `uninstall` removes exactly that block (a file left empty is deleted), `doctor` checks it under "PATH for SSH commands". macOS's `/bin/bash` ignores `~/.bashrc` for SSH commands, so with bash as the login shell there the block waits in `~/.zshenv` until you run `chsh -s /bin/zsh`, and `doctor` warns. claude-manager's own node calls never depend on this: they set PATH themselves. An existing `claude-manager` there that is a link or an `install.sh` copy is replaced by the link; anything else is left alone with a warning. `--no-link` skips it, `uninstall` removes the link only when it points at the live copy. On Windows there is no link (it needs Developer Mode); the folder is on your user PATH instead, see [Windows](#windows). `install.sh` still installs the release binary into that directory, and the next `claude-manager install` swaps it for the link.

Hooks run a private copy at `~/.claude-manager/bin/claude-manager`, which only `install` and `update` replace, so a dev build cannot change the live hook. `doctor` warns when the hook points elsewhere, and `install` repoints it.

`update` checks that the new binary runs before it replaces the old one.

## Hooks

`install` adds lifecycle hooks to `settings.json`, each running `claude-manager hook <name>` from the live copy: `session-start`, `pre-compact`, `stop` and `session-end`, plus one that records what happened. While [protection](policy.md) is on, the async `user-prompt-submit` is added; it records your orders, never prints, never blocks a prompt and does not store the prompt text. `uninstall` removes the hooks byte for byte, and `doctor` checks that each one points at the live binary.
## Upgrading

```bash
claude-manager update --check         # is a newer release available?
claude-manager update                 # download, verify SHA256, replace the binary
```

An update downloads only the pieces that differ from the installed binary (the release's `.parts` asset), usually a few MB. The rebuilt file must match the SHA256 of the full one; if anything about this fails, the full binary is downloaded instead, with nothing for you to do.

With automatic updates on, the dashboard downloads a newer release as soon as it sees it (into `~/.claude-manager/updates/`), so installing only restarts the app; the file is checked against `SHA256SUMS` again before use. With them off, nothing is downloaded before you press Update.

`update` verifies the SHA256 checksum, then refreshes the live copy. `install` and `update` promote the binary, recompile the policy snapshot and restart the host and an installed [service](service.md). Both refuse while sleep mode is on. Run `claude-manager doctor` afterwards; it flags a hook that points elsewhere and a snapshot compiled by another version. Run `claude-manager install` once to fix either.

On Windows, `update` moves the running `.exe` aside as `claude-manager.exe.old-<number>` and puts the new one in place. Old copies are deleted on the next update, or when no process uses them.

## Uninstall

```bash
claude-manager uninstall                    # user scope (~/.claude)
claude-manager uninstall --scope project    # project scope (./.claude)
claude-manager uninstall --dry-run          # show what would change
claude-manager uninstall --purge-data       # also delete ~/.claude-manager (only when no scope is still installed)
```

- `uninstall` removes the role files and settings keys that `install` wrote, and it leaves your own agents alone. Files you edited after installing are kept and reported.
- `settings.json` is restored byte for byte only when it is unchanged since install. Otherwise only the keys `install` wrote are removed and the file is re-serialized.
- The live copy at `~/.claude-manager/bin` stays, unless you use `--purge-data`.
- It removes the PATH link at `~/.local/bin/claude-manager` once no scope is installed, only when it points at the live copy.
- It does not delete the binary. Remove it with `rm ~/.local/bin/claude-manager`, or from the directory you installed it to.
