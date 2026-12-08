# Plan: Windows support (CLI + native), Windows 10 1809+ and 11

The owner ordered this on 2026-12-05: "add the ability to build for Windows, both the CLI and the native app, and make sure it is supported and runs on Windows, especially Windows 10 and 11." It reverses the earlier "Windows skipped" decision.
The architect's full inventory, with path:line references, is in the manager's notes (session 9826750f, the windows-arch report). This file is the contract.

## Decisions (manager)
- **Native app.** A thin C# WinForms app on .NET Framework 4.7.2, which ships with Windows 10 1809 and later, hosting WebView2. The CLI does the real work, the same thin-shell pattern as the Swift app. Tauri and Electron are rejected: Tauri means a Rust toolchain and about 400 crates; Electron adds about 100 MB.
- **Installer.** Inno Setup 6, per-user (`%LOCALAPPDATA%\Programs\claude-manager`), no admin rights, silent mode for the updater. It bundles the WebView2 Evergreen bootstrapper and runs it only if WebView2 is missing.
- **CLI install.** `install.ps1` checks the binary against SHA256SUMS. The user PATH is set through the registry, because symlinks need Developer Mode.
- **Updater.** Same steps as on macOS: download, check sha256, then check the Authenticode signer once signing exists. The app runs the installer silently and relaunches; Inno rolls back on failure.
- **Signing.** The first release ships unsigned, like the ad hoc macOS app. SmartScreen will ask the user once ("More info → Run anyway"). A certificate is the owner's call.
- **Architectures.** x64 is required. arm64 also ships if the phase 0 spike S6 passes.
- **Start at login** comes from the tray app (HKCU Run). There is no Scheduled Task for CLI-only users for now.
- **Git for Windows** is recommended but not required. Without it, Undo is off and hooks run under PowerShell.
- **Verification.**
  - Windows 11: the `windows-11-arm` CI runner (arm64, plus x64 under emulation).
  - Windows 10 22H2 x64: the owner's PC or an Azure VM, which is the owner's choice.

## Phases
0. **Spike** (one coder, a branch with a temporary Windows CI job). The tests:
   - S1: IPC over a Unix socket on Windows; if that fails, a named pipe.
   - S2: ConPTY spawn, then stop it.
   - S3: renaming a running .exe aside.
   - S4: no console windows from detached or hidden children.
   - S5: `--compile-exec-argv` refuses `BUN_OPTIONS --preload`.
   - S6: Bun 1.4.2 builds `bun-windows-arm64`.
1. **CLI, host, dashboard and CI.** Six parallel tasks:
   - T1: binary, update and PATH.
   - T2: spawning and the Claude resolver.
   - T3: process list and host.
   - T4: paths, confinement and policy. Security-relevant; `baseName` changes on every platform.
   - T5: CI windows job, `.gitattributes`, portable tests and the smoke test.
   - T6: `install.ps1`, build and release assets.
   The orchestrator does the docs afterwards.
2. **Native.**
   - W1: `native/windows` app.
   - W2: the CLI side of the Windows updater and the WebView2 bridge.
   - W3: Inno installer, build script and the release job.
3. **Real Windows 10/11 pass**, using the checklist in the architect's report. Fixes go into a follow-up wave.

## Security must-haves (from the inventory)
- The hook can't strip `BUN_OPTIONS`/`BUN_BE_BUN` on Windows. Use the compile flag (S5), plus `onFailure:"block"` on the Windows hook.
- The policy parser must:
  - strip `.exe/.cmd/.bat`;
  - handle `\` paths;
  - unwrap `cmd /c`, `powershell -Command` and `pwsh -c`;
  - treat `-EncodedCommand` as unreadable and ask.
- `confine` must refuse `:` (alternate data streams and drive-relative paths), a trailing dot or space, and device names. Add the Windows system roots and AppData to the sensitive list.
- `host.ensure` must not delete a live host's files on Windows (no `ps` there).

## Acceptance
- CI green on `windows-latest` and `windows-11-arm`, covering tests, typecheck and the smoke test (install → hook deny round-trip → dashboard).
- Release assets: `claude-manager-windows-x64.exe` (plus arm64), `install.ps1`, `claude-manager-windows-x64-setup.exe`, all listed in SHA256SUMS.
- Phase 3 checklist passed on real Windows 10 and 11.
- No regression on macOS and Linux.
- No release until the owner orders one.

## Spike results (CI run 47488305009, windows-latest = Server 2025, windows-11-arm)
- S1 PASS: Bun unix sockets work on Windows. Keep the IPC as it is; no named pipe.
- S2 PASS: ConPTY works. Ctrl-C does not stop the child, but kill does, so keep "Ctrl-C then kill".
- S3 PASS: a running .exe can be renamed aside and replaced.
- S4: today's `detached:true` makes every console child (cmd, git, claude) open a VISIBLE console window. Zero windows came from:
  - long-lived spawns made **non-detached with `windowsHide:true`** (Bun);
  - the GUI app spawning the CLI with `CREATE_NO_WINDOW`.
  Children then stay hidden, but also set `windowsHide:true` on every spawn on win32.
  `--windows-hide-console` is rejected: the CLI then prints nothing in a terminal.
  Still to verify in T2/T3: a non-detached host survives its launching CLI exiting on Windows; if not, use a job-object-free launch through the GUI or `start /b`.
- S5: `--compile-exec-argv` on Bun 1.4.2 does nothing. Bun 1.4.5 blocks the preload, but `BUN_BE_BUN` still works there, so a wrapper is required.
  The chosen hook form on win32 is a cmd wrapper with **verbatim** arguments:
  `cmd /d /s /c "set "BUN_OPTIONS=" & set "BUN_BE_BUN=" & "<exe>" hook pre-tool-use"`.
  - It works with spaces and parentheses in the path, keeps stdin and exit code 2, and adds 6–20 ms.
  - Default-quoted cmd breaks, and a PowerShell wrapper also works but is slower.
  - T1 must check the exact string Claude Code runs; its hook shell on Windows is Git Bash or PowerShell.
- S6 PASS: `bun-windows-arm64` builds on Bun 1.4.2, so arm64 ships.

## Phase 1 waves (manager)
- Wave 1, three coders in parallel on separate branches:
  - **A** = T1 + T6: binary, update, PATH, hook form, install.ps1, build, release.
  - **B** = T2 + T3: spawning, resolver, processes, host, windowsHide.
  - **C** = T4: paths, confinement, policy.
- Wave 2: T5, CI windows job and portable tests. It touches many test files, so it runs after wave 1 merges, then fixes what CI finds.
