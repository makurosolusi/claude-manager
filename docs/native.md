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
2. Compiles `native/macos/*.swift` (AppKit + WKWebView; `main.swift`, `AppDelegate.swift`, `SetupCLI.swift`, `SetupSheet.swift`) with `xcrun swiftc` for macOS 13 or later.
3. Draws the manager bot as the app icon (`native/macos/icon.render.swift`, then `iconutil`).
4. Writes `Info.plist`: bundle id `dev.makurosolusi.claude-manager`, version from `package.json`, plain HTTP allowed only to `127.0.0.1` and `localhost`.
5. Signs (ad hoc, or Developer ID with hardened runtime when `CM_SIGN_IDENTITY` is set), notarizes and staples when notary credentials are set, then makes the zip and the dmg. Logic: `scripts/native.signing.ts`; entitlements for the bundled Bun runtime: `native/macos/entitlements.plist`.

## What the app does

- On launch it runs the bundled `claude-manager open --start --print --json` through your login shell, so a dashboard it starts gets your `PATH`. A dashboard that is already running is reused. With the background service installed, the service is started. The port is the one from your config (`dashboardPort`, default 5757).
- **Menus:** About, Settings (⌘,) opens the Claude page, Edit (copy and paste work in the page), View > Reload (⌘R) checks the dashboard again and reloads, Window, Quit.
- **Menu-bar item:** Open Dashboard, the number of approvals waiting (from `GET /api/approvals`; policy requests are not counted), Quit.
- Links to other sites open in your default browser.
- The window remembers its size and position. Light and dark follow the system setting.
- Quitting the app leaves the dashboard running, as `claude-manager open --start` does. Stop it with Ctrl+C where it runs, or `claude-manager service stop` when it is the service.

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

Set one notary method only. No `CM_SIGN_IDENTITY`: ad hoc, as before. Notary variables without an identity, or a half-set group, stop the build with a message naming the missing variable. With an identity and credentials the build signs the CLI, the app program and the bundle (hardened runtime, secure timestamp), submits the zip with `notarytool submit --wait`, staples the ticket to the app, then builds the zip and dmg from the stapled app. The release workflow runs this when the repository secrets `CM_SIGN_CERT_P12` (base64), `CM_SIGN_CERT_PASSWORD` and the notary secrets exist, and skips the macOS app otherwise. Real notarization has not been exercised yet: it needs an Apple Developer account.

## First-run setup

Installing the app is enough. On first launch a sheet shows three steps with green checks, all pre-selected, and one button, **Set up**:

1. **Use claude-manager from Terminal**: the `setup` command's apply step with `--cli`. The live copy of the app's program is copied to `~/.claude-manager/bin/claude-manager` (what every Claude Code hook runs) and `~/.local/bin/claude-manager` links to that copy. The link targets the live copy, not the app, so hooks and Terminal keep working when the app is moved, renamed or deleted; the app refreshes the copy at the next launch after an update. No sudo. If `~/.local/bin` is not on `PATH`, one marked line is added to `~/.zshrc` (or `~/.bash_profile`); `setup remove-cli` (menu: Remove Terminal Command) removes the link and exactly that line.
2. **Connect claude-manager to Claude Code**: the apply step with `--claude-setup`, the same flow as `claude-manager install` (manager, agents, hooks, status line).
3. **Make sure Claude Code is installed**: `claude` is looked up through the login shell. If missing, the sheet offers a button that opens Terminal with the official installer (`curl -fsSL https://claude.ai/install.sh | bash`); the command is also under Show details.

If another `claude-manager` is already installed, nothing is replaced silently: the sheet asks which one Terminal should use, with the app's pre-selected. "Keep the one I already have" leaves it untouched.
The app clears the "downloaded from the internet" mark on its own files at launch so macOS lets the bundled program run; an unsigned build can still be stopped once by macOS, and the sheet then shows how to use Privacy & Security > Open Anyway (button included).
At every launch `claude-manager setup repair` (cheap, offline) restores a missing link and promotes the app's program when the app was updated or moved; "Keep everything working after updates" in the sheet turns it off.
`claude-manager update` from an app-managed install refuses and says to update the app.

## Tests

`bun test test/build.native.test.ts` checks the plist, version, paths and icon; `test/native.signing.test.ts` checks how the signing mode follows the environment; `test/setup.service.test.ts` checks setup in a temporary HOME. `NATIVE_BUILD_TEST=1 bun test test/build.native.test.ts` also builds the app with `swiftc` and checks the signature and the bundled CLI (macOS only, about 30 seconds).
