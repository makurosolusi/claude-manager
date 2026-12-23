# Native desktop feel for a CLI + local web UI (Bun, http://127.0.0.1:5757)

Accessed: 2026-12-23 (all rows). Research only: nothing was installed or tested on a real machine.

Confidence: **High** = official or primary page read. **Medium** = official claim seen through a search summary, or one good source. **Low** = secondary blog or inference.

## Recommendation

1. Now: make the page an installable web app (manifest, 192/512 px icons, `setAppBadge`, `Notification`), keep the existing background service starting at login, add a CLI command that opens the app. One codebase, no signing, no size.
2. Later, only if a tray icon, global shortcut or CLI-installed icon is really needed: a thin Tauri 2 shell that loads the local URL.

## Options

| Option | Dev cost | Added size | Toolchain | Signing | Window / icon | Notifications, badge | Tray, shortcut | Auto-start / update |
|---|---|---|---|---|---|---|---|---|
| Installed web app (Chrome/Edge, Safari Add to Dock) | Small | About none | None | None | Own window and icon | Yes; badge via Badging API | No (not verified as impossible for every browser) | User enables login item; UI updates with the page |
| `--app=URL` window | Very small | None | Chrome/Edge/Brave on the machine | None | No bars; Dock shows the browser icon (Low) | Browser notifications; no app badge (Low) | No | CLI/service; page |
| Tauri 2 / Pake shell | Medium to high | Pake installers typically under 10 MB | Rust (Pake: Rust 1.85+, Node 22.12+) | Apple ID $99/yr + notarisation; Windows certificate | Own | Badge `setBadgeCount`; remote page needs a capability and Tauri calls | Tray yes (Pake flag); shortcut not checked | Not checked |
| Electrobun | Medium to high | Not stated | Bun/TS, second build | Same as above | Own | Not confirmed | Not confirmed | Updater (bsdiff) |
| webview-bun / Wails / Neutralino / deno desktop | Medium | Not measured | FFI / Go / own / Deno | Same as above | Window | Mostly not checked | Mostly not checked | Varies |

## Data points

| Topic | Finding | Source (date of source) | Confidence |
|---|---|---|---|
| localhost install | HTTPS, or `localhost` / `127.0.0.1` with or without port | https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable (2026-12-10) | High |
| Manifest | name or short_name, 192 and 512 icons, start_url, display, prefer_related_applications absent/false | same | High |
| Service worker | Not required for installability. Automatic install prompt behaviour is disputed in secondary sources | same; https://progressivewebapps.com/fundamentals/installability/ | High / Low |
| Firefox | Does not install PWAs from a manifest. "Web Apps" on Windows by default, Linux behind a flag (may have changed), not macOS | MDN above; https://firefox-source-docs.mozilla.org/browser/components/taskbartabs/docs/index.html (undated) | High / Medium |
| Safari Add to Dock | macOS 14+, manifest optional, notifications, red badge, can be a login item, separate from Safari data | https://support.apple.com/en-us/104996 (2026-05-27) | High |
| Safari web apps | Web push, badging, service workers, manifest; cookies copied at install, other storage not | https://webkit.org/blog/14445/webkit-features-in-safari-17-0/ (2023-09) | High |
| Chrome/Edge | Install on Linux, Windows, macOS; installed desktop apps can badge the icon | https://web.dev/learn/pwa/installation (undated) | Medium |
| Chrome run at login | chrome://apps, "Start app when you sign in"; user action only | https://blog.chromium.org/2021/11/run-on-os-login.html (2021; current menu not checked) | Medium |
| `--app` icon on macOS | Dock tile belongs to Chrome | https://github.com/NousResearch/hermes-agent/issues/96374 ; https://macdupl.app/guides/multiple-chrome-profiles-in-the-mac-dock | Low |
| Bun.WebView | Headless only (`headless: false` throws), experimental; for automation and testing | https://bun.com/docs/runtime/webview (undated) | High |
| Bun 1.5 | No desktop or visible-window feature seen (about 200k of 215k characters read) | https://bun.com/blog/bun-v1.5 (2026-12-18) | Medium |
| Electrobun | v2.0.9-beta.46, pre-release. A search summary said v2.0.6 is still marked Latest | https://github.com/blackboardsh/electrobun/releases (2026-12-23) | High / Low |
| Electrobun platforms | macOS 14+, Windows 11+ x64 (ARM64 beta), Ubuntu 24.04+; MIT; updater | https://github.com/blackboardsh/electrobun | High |
| Tauri | core 2.13.1 | https://v2.tauri.app/release/ (2026-12-12) | Medium |
| Tauri badge | `getCurrentWindow().setBadgeCount()`, needs `core:window:allow-set-badge-count`; Windows uses overlay icon | GitHub issues/PRs, e.g. https://github.com/cuongtransc/herdr-app/pull/53 | Low |
| Tauri remote URL | Capability `remote` field; a user needed a hard-coded port | https://v2.tauri.app/reference/acl/capability/ ; https://github.com/tauri-apps/tauri/discussions/11622 | Medium |
| Tauri notifications | macOS reported unreliable (permission true, nothing shown) | https://github.com/tauri-apps/tauri/issues/4965 (date not checked) | Low |
| Pake | 3.23.0 (trackers), GitHub page showed 3.22.0 (2026-12-07); GPL-3.0 with output exception; `--camera`, `--microphone`, `--show-system-tray`, `--multi-window`. HTTP localhost URL not documented | https://github.com/tw93/Pake ; https://github.com/tw93/Pake/blob/main/docs/cli-usage.md ; https://releasealert.dev/github/tw93/Pake (2026-12-20) | Medium |
| webview-bun | MIT; compiles with `bun build --compile`; Linux needs GTK 4 + WebKitGTK 6. No release version shown | https://github.com/tr1ckydev/webview-bun | Medium |
| Wails | v3.0.0 stable (Go) | https://v3.wails.io/changelog/ (2026-10-26) | Medium |
| Neutralino | 6.11.0 (2026-11-30), one comparison article only | https://dawloom.com/blog/electron-alternatives/ | Low |
| Deno desktop | Added in Deno 2.9 (2026-06-25). Cloudflare bought Deno; runtime gets 12 months of fixes only. Avoid | https://docs.deno.com/runtime/desktop/ (2026-07-27); https://techcrunch.com/2026/10/10/cloudflare-acquires-deno-to-improve-its-workers-programming-model/ | High |
| Apple cost | $99 per year; Developer ID + notarisation outside the store | https://developer.apple.com/programs/enroll/ | High |
| Gatekeeper | Unnotarised apps need "Open Anyway" in Privacy & Security | https://support.apple.com/en-us/102445 | High |
| Windows signing | Azure Artifact Signing $9.99/month; limited countries (Indonesia not in the list seen) | https://www.devclass.com/security/2026/01/14/code-signing-windows-apps-may-be-easier-and-more-secure-with-new-azure-artifact-service/4079554 and vendor blogs | Low |

## How known tools do it

| Tool | Approach | Source |
|---|---|---|
| OpenCode | Desktop app moved from Tauri to Electron (April 2026); server listens on 127.0.0.1 | https://x.com/brendonovich/status/2045114479244165151 ; https://opencode.ai/docs/web/ |
| Codex | Separate Electron desktop app (from job post); `codex app` opens it | https://openai.com/careers/software-engineer-codex-app-san-francisco/ ; https://developers.openai.com/codex/cli/reference.md |
| Claude Code | Separate desktop app, redesigned 2026-04-14 | https://claude.com/blog/claude-code-desktop-redesign |
| Ollama | Native-window desktop app for macOS and Windows (2025-07-30) | https://ollama.com/blog/new-app |
| LM Studio | Desktop app plus headless daemon `llmster` and CLI `lms` (2026-01) | https://lmstudio.ai/blog/0.4.0 |
| Docker / OrbStack | Electron dashboard / native Swift app (secondary source) | https://alexandre-vazquez.com/orbstack/ ; https://orbstack.dev/ |
| Plex | Menu bar / tray item "Open Plex" opens the default browser | https://support.plex.tv/articles/200288666-opening-plex-web-app/ |
| Jupyter | Server + browser; separate Electron JupyterLab Desktop | https://github.com/jupyterlab/jupyterlab-desktop/issues |

## Traps

- The installed app is tied to the origin. `localhost:5757` and `127.0.0.1:5757`, or a changed port, are different apps with separate permissions and storage.
- An installed web app does not start a stopped server. Keep the service at login; a minimal service worker can show a "service is off" page.
- A caching service worker causes stale pages after an update. Use it for the offline page only.
- Web `Notification` needs the page running; closed-window delivery needs web push, which goes through vendor push servers over the internet.
- Offering Safari, Chrome and a shell at once gives two or three icons. Pick one per machine.
- A shell has its own identity: microphone and notification permission are asked again, and macOS needs the entitlement (Pake `--microphone`).
- Safari web apps: third-party reports of repeated camera/microphone prompts (unverified).

## Not confirmed

- Real behaviour at `http://127.0.0.1:5757` of badge, notifications, microphone in Safari and Chrome web apps.
- Whether an installed web app's notifications and badge work when its window is closed.
- Size of Electrobun and Tauri shells for this product; Electrobun tray, notifications, shortcut.
- Windows signing availability and price for an Indonesian developer.
- Licences of Tauri, Wails, Neutralino (not read).
