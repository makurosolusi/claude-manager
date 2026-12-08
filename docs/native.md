# macOS app

`claude-manager.app` is the dashboard in its own window, with a menu-bar item. The CLI is bundled inside the app, so the app works without a separate install. Only macOS is supported for now.

## Build

```bash
bun install
bun run build:native                 # host architecture
bun run build:native --arch x86_64   # Intel build from an Apple silicon Mac
bun run build:native --out dist/qa   # another output folder
```

You need macOS with the Xcode command line tools (`xcode-select --install`), which provide `swiftc`, `iconutil`, `codesign` and `hdiutil`. No npm packages are added.

Output in `dist/native/`:

| File | What |
|---|---|
| `claude-manager.app` | The app (about 63 MB, mostly the bundled CLI) |
| `claude-manager-macos-<arch>.app.zip` | The app zipped with `ditto`, for sharing |
| `claude-manager-macos-<arch>.dmg` | A disk image with the app |

What the build does (`scripts/build.native.ts`):

1. Compiles the CLI as `bun run build` does, into `Contents/MacOS/claude-manager`.
2. Compiles `native/macos/*.swift` (AppKit + WKWebView; `main.swift`, `AppDelegate.swift`, `AppDelegate+Restart.swift`, `AgentFileOpen.swift`, `AppUpdater.swift`, `SetupCLI.swift`, `SetupSheet.swift`, `WorkspaceBridge.swift`) with `xcrun swiftc` for macOS 13 or later, and copies `native/macos/app.swap.sh` to `Contents/Resources`.
3. Draws the manager bot as the app icon (`native/macos/icon.render.swift`, then `iconutil`).
4. Writes `Info.plist`: bundle id `dev.makurosolusi.claude-manager`, version from `package.json`, plain HTTP allowed only to `127.0.0.1` and `localhost`.
5. Signs (ad hoc, or Developer ID with hardened runtime when `CM_SIGN_IDENTITY` is set), notarizes and staples when notary credentials are set, then makes the zip and the dmg. Logic: `scripts/native.signing.ts`; entitlements for the bundled Bun runtime: `native/macos/entitlements.plist`.

## What the app does

- On launch it runs the bundled `claude-manager open --start --print --json` through your login shell, so a dashboard it starts gets your `PATH`. A dashboard that is already running is reused. With the background service installed, the service is started. The port is the one from your config (`dashboardPort`, default 5757).
- **Menus:** About, Check for Updates…, Settings (⌘,) opens Settings (`#/settings`), Restart Engine, Edit (copy and paste work in the page), View > Reload (⌘R) checks the dashboard again and reloads, Window, Quit.
- **Menu-bar item:** Open Dashboard, the number of approvals waiting (from `GET /api/approvals`; policy requests are not counted), Restart Engine, Check for Updates…, Quit.
- **Restart Engine** runs `claude-manager host restart --json`: the host stops (open chats suspend and resume on their next message) and starts again, then the dashboard service restarts, as after `claude-manager update`. A dashboard started without the service keeps running and reconnects. When chats are working it asks first ("2 chats are working"); a second click while a restart runs does nothing. The window shows "Restarting the engine…", waits for the last known dashboard to answer `GET /api/service`, asks `claude-manager open --start` once if it is still down after 10 s, and reloads the same page (up to 60 s). If that fails, the error page has a **Retry** button. `host restart` refuses to run from inside a chat the host runs, since it would stop that chat.
- The dashboard's "host is not running" cards have a **Reload** button next to Start (not in a read-only dashboard, which shows no buttons).
- **File > Open Folder… (⌘O)** picks a folder, adds it with `claude-manager projects add <dir> --json` (refused: `/`, your home folder, files) and opens `#/workspace?opened=<time>`, where the Workspace selects it. The Workspace's own Open Folder button uses the same flow through a page-to-app bridge (`cmWorkspace`): it accepts only `{type:"openFolder"}` from the dashboard's own page (loopback host and port), runs one panel at a time, and never takes or returns a path for it. The same bridge also answers `{type:"saveAgentFile", name, text}` (a Save panel in Downloads where the user picks the location, then an atomic write; replies the saved path or `cancelled`) and `{type:"revealInFinder", path}` (the page sends back only a path saved in this session; the app refuses any other).
- `<input type=file>` (the paperclip) opens the native file panel, with multiple files and folders only where the page allows them.
- <a id="agent-files"></a>**Agent files:** the app registers the `.agent` file type. Double-click one, or choose **Open with > claude-manager**, and the install dialog opens ([agent files](market.md#agent-files)). Only the file's text goes to the page, up to 4 MiB; no path does. If another app already claims `.agent`, pick claude-manager under **Open With**. A `.agent` file dropped on the window works too.
- Any other file dragged from Finder and dropped outside a drop zone does nothing; the window only loads web pages.
- Links to other sites open in your default browser.
- The window remembers its size and position. Light and dark follow the system setting.
- Quitting the app leaves the dashboard running, as `claude-manager open --start` does. Stop it with Ctrl+C where it runs, or `claude-manager service stop` when it is the service.

## Updates

The app updates itself; your data in `~/.claude-manager` stays as it is.

- **Check for Updates…** (app menu and menu-bar item) runs the bundled `claude-manager setup update-check --json`, which asks the latest GitHub release, the same way `claude-manager update` does. Both fetch only over https from `api.github.com`, `github.com` and the asset hosts GitHub redirects downloads to (`release-assets.githubusercontent.com`, `objects.githubusercontent.com`); a redirect that ends anywhere else is refused. The overrides `CLAUDE_MANAGER_REPO`, `CLAUDE_MANAGER_RELEASE_API` and `CLAUDE_MANAGER_RELEASE_DOWNLOAD` apply only with `CLAUDE_MANAGER_UPDATE_TEST=1`, which also allows a loopback http server (tests). A prerelease or other non-`x.y.z` tag counts as no update. The app also checks about a minute after launch and then whenever the last answered check is 24 hours old (kept across launches); the dialog's **Check automatically** box turns that off. An automatic check stays silent unless a newer version is out and was not skipped.
- The dialog says "claude-manager X is available (you have Y)", shows the release notes and the download size, and offers **Install and Relaunch**, **Later** and **Skip This Version**. When the release has no app for this Mac's architecture (Intel today), it says "No build for this Mac yet" and has no Install button.
- **Install and Relaunch** runs the bundled `claude-manager setup update-stage --json` (passing its own path with `--app`) while a progress window shows. It downloads `claude-manager-macos-<arch>.app.zip` to `~/.claude-manager/app-update/<version>/`, checks its sha256 against `SHA256SUMS`, unzips it with `ditto`, and checks the new app: a real folder with no symlink pointing outside it, same bundle id, version equal to the release, `codesign --verify --deep --strict` passes (for a Developer ID–signed running app, with the requirement `anchor apple generic and certificate leaf[subject.OU] = "<its Team ID>"`), and its `claude-manager --version` prints the release. Until the app is signed with a Developer ID, updates trust the GitHub release over HTTPS, like the CLI update: an ad hoc app accepts any valid ad hoc signature once the bundle id and the release's sha256 match. Any failure leaves nothing staged and the old app untouched. Refused while sleep mode is on, like `update`.
- When chats are working it asks first, as Restart Engine does. Then the app quits and `app.swap.sh` (copied next to the staged app, started with `nohup`) waits for it to exit (`ps -p`), checks the staged app's signature again, moves the old app to `~/.claude-manager/app-update/<version>/previous.app`, moves the new one to the same path (any folder, not only Applications), clears the download mark if present and opens it. If a move fails, `open` fails, or no program from the new app is running within 20 s, it puts the old app back and opens that; its log is `swap.log` in the same folder. The next update removes the folder.
- An app on a disk image, under App Translocation, or in a folder it cannot write to is not updated: the dialog says to drag the new version in by hand.
- At the relaunch, the launch repair (`setup repair`) makes the new CLI the live copy and, once the Claude Code setup is done, restarts the host and the dashboard service, as `claude-manager update` does. A dashboard started without the service keeps running the old code until Restart Engine or its next start.

## Opening it the first time

The app is signed ad hoc, not with a Developer ID, and is not notarized. On the Mac that built it, it opens normally. On another Mac, macOS blocks the first open of a downloaded copy:

1. Right-click the app in Finder and choose **Open**, then **Open** again in the dialog. Or, on macOS 15 and later, open it once, then go to System Settings > Privacy & Security and click **Open Anyway**.
2. Or remove the quarantine flag: `xattr -dr com.apple.quarantine /Applications/claude-manager.app`.

Signed and notarized builds open with a normal double-click. See "Signing and notarizing" below.

## Signing and notarizing

| Variable | Meaning |
|---|---|
| `CM_SIGN_IDENTITY` | Developer ID Application identity (`security find-identity -v -p codesigning`) |
| `CM_NOTARY_KEYCHAIN_PROFILE`, `CM_NOTARY_KEYCHAIN` | profile made with `xcrun notarytool store-credentials` (recommended locally) |
| `CM_APPLE_ID`, `CM_TEAM_ID`, `CM_APP_PASSWORD` | Apple ID, team and app-specific password (all three) |
| `CM_NOTARY_KEY_PATH`, `CM_NOTARY_KEY_ID`, `CM_NOTARY_ISSUER` | App Store Connect API key (`CM_NOTARY_ISSUER` optional) |

Set one notary method only. No `CM_SIGN_IDENTITY`: ad hoc, as before. Notary variables without an identity, or a half-set group, stop the build with a message naming the missing variable. With an identity and credentials the build signs the CLI, the app program and the bundle (hardened runtime, secure timestamp), submits the zip with `notarytool submit --wait`, staples the ticket to the app, then builds the zip and dmg from the stapled app. The release workflow's `native-app` job (self-hosted Apple silicon runner) runs on every release tag and builds the arm64 app, then the Intel app (Swift cross-compiles), one after the other. It attaches `claude-manager-macos-arm64.app.zip`/`.dmg` and `claude-manager-macos-x86_64.app.zip`/`.dmg`, adding both zips' sha256 to `SHA256SUMS`. The CLI inside each is the release's own `claude-manager-darwin-arm64` or `-x64`; the Intel one runs only when Rosetta is installed on the runner, otherwise the job summary says it was checked by checksum and architecture only (checked against `SHA256SUMS`; `bun run build:native --cli <file>` bundles a prebuilt binary), and the app's version comes from `package.json` like the CLI's; the job fails if app, CLI and tag disagree. With the repository secret `CM_SIGN_CERT_P12` (base64) it signs and notarizes, and never falls back to ad hoc: a missing `CM_SIGN_CERT_PASSWORD`, `CM_SIGN_IDENTITY` or notary method fails the job, and it checks the result with `spctl -a -vv` and `xcrun stapler validate`. Without the P12 the app is signed ad hoc and the job summary says so. Real notarization has not been exercised yet: it needs an Apple Developer account.

## First-run setup

Installing the app is enough. On first launch a sheet shows three steps with green checks, all pre-selected, and one button, **Set up**:

1. **Use claude-manager from Terminal**: the `setup` command's apply step with `--cli`. The live copy of the app's program is copied to `~/.claude-manager/bin/claude-manager` (what every Claude Code hook runs) and `~/.local/bin/claude-manager` links to that copy. The link targets the live copy, not the app, so hooks and Terminal keep working when the app is moved, renamed or deleted; the app refreshes the copy at the next launch after an update. No sudo. If `~/.local/bin` is not on `PATH`, one marked line is added to `~/.zshrc` (bash: `~/.bash_profile` if it exists, else `~/.profile`); `setup remove-cli` (menu: Remove Terminal Command) removes the link and exactly that line from whichever of those files has it (a symlinked profile is edited in place, atomically).
2. **Connect claude-manager to Claude Code**: the apply step with `--claude-setup`, the same flow as `claude-manager install` (manager, agents, hooks, status line).
3. **Make sure Claude Code is installed**: `claude` is looked up through the login shell. If missing, the sheet offers a button that opens Terminal with the official installer (`curl -fsSL https://claude.ai/install.sh | bash`); the command is also under Show details.

If another `claude-manager` is already installed, nothing is replaced silently: the sheet asks which one Terminal should use, with "the one I already have" pre-selected (it stays untouched). Choosing the app's copy saves the old file next to it as `claude-manager.backup-<time>` first. Something else named `claude-manager` (not ours, or a dangling link of yours) is never changed: the sheet says so.
The app clears the "downloaded from the internet" mark on its own files at launch so macOS lets the bundled program run; an unsigned build can still be stopped once by macOS, and the sheet then shows how to use Privacy & Security > Open Anyway (button included).
At every launch, before the dashboard starts, `claude-manager setup repair` (cheap, offline) restores a missing link and promotes the app's program when it is newer than the live copy (never a downgrade; skipped with a note while sleep mode is on). Paths on a disk image or under App Translocation are never recorded. "Keep everything working after updates" in the sheet turns it off.
`claude-manager update` refuses and says to update the app only when it is the app's own program (inside the bundle, or the live copy the app promoted); `update --check` and any claude-manager installed another way are unaffected.
Claude Code is found the way every claude-manager command finds it ([Finding Claude Code](configuration.md#finding-claude-code): the custom `claudePath`, `CLAUDE_MANAGER_CLAUDE_BIN`, `PATH`, then `~/.local/bin`, `~/.claude/local`, `/opt/homebrew/bin` and `/usr/local/bin`), then through the login shell. When it is still not found, set its location in Settings, Claude Code or with `claude-manager config set claudePath <path>`.
`setup repair` also rewrites and reloads the service when it was written without Claude Code's install folders on its `PATH` (3.12.1 and older wrote the PATH the app had at install time).

`bun run build:native --debug-snapshot` compiles a QA hook into the app (`CM_SETUP_SNAPSHOT=<png>` shows the sheet, saves a picture and quits); release builds never include it.

## Release runner

GitHub-hosted arm64 macOS runners were cancelled for capacity, so `native-app` runs on a self-hosted runner on the maintainer's Mac: repository-level, labels `self-hosted, macOS, ARM64, cm-native`, installed in `~/actions-runners/claude-manager` as a launchd user service. The job only runs for `v*` tag pushes in `makurosolusi/claude-manager` (`if:` guard); a manual `workflow_dispatch` backfill builds the CLI release but skips the app. Fork pull requests need approval from all outside contributors, and no workflow with that label may be triggered by `pull_request`, `issue_comment` or `workflow_run`. Keep the Mac awake and online on release day; the job needs `swiftc` (Xcode Command Line Tools) and installs Bun itself.

Stop or remove it from `~/actions-runners/claude-manager`:

```sh
./svc.sh stop            # pause (releases then wait for a runner)
./svc.sh uninstall       # remove the launchd service
./config.sh remove --token "$(gh api -X POST repos/makurosolusi/claude-manager/actions/runners/remove-token -q .token)"
```

## Tests

`bun test test/build.native.test.ts` checks the plist, version, paths and icon; `test/native.signing.test.ts` checks how the signing mode follows the environment; `test/setup.service.test.ts` checks setup in a temporary HOME; `test/update.app.test.ts` checks update-check and update-stage against a local fake release server; `test/app.swap.test.ts` runs `app.swap.sh` on small signed apps in a folder whose name has spaces and quotes (success, failed move, broken signature, failed or silent launch, read-only folder, an app that does not quit). `NATIVE_BUILD_TEST=1 bun test test/build.native.test.ts` also builds the app with `swiftc` and checks the signature and the bundled CLI (macOS only, about 30 seconds).
