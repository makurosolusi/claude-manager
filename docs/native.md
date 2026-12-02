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
2. Compiles `native/macos/App.swift` (AppKit + WKWebView) with `xcrun swiftc` for macOS 13 or later.
3. Draws the manager bot as the app icon (`native/macos/icon.render.swift`, then `iconutil`).
4. Writes `Info.plist`: bundle id `dev.makurosolusi.claude-manager`, version from `package.json`, plain HTTP allowed only to `127.0.0.1` and `localhost`.
5. Signs the app ad hoc (`codesign -s -`) and makes the zip and the dmg.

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

Developer ID signing, notarization and a release asset are not part of the build yet.

## Tests

`bun test test/build.native.test.ts` checks the plist, version, paths and icon. `NATIVE_BUILD_TEST=1 bun test test/build.native.test.ts` also builds the app with `swiftc` and checks the signature and the bundled CLI (macOS only, about 30 seconds).
