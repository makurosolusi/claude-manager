# Update dialog and safe rollback: proven patterns (as of December 2026)

Question: how to announce an update with a full-screen dialog without blocking urgent work, and how to return safely to the previous version when the new one is broken (single Bun binary, background service, local dashboard).

Access date for every source: **2026-12-30**.

How to read this file:
- "date" is the date printed on the page, or the file's last commit date. "date unknown" means none was seen.
- **[E]** means only a search-result excerpt was read, not the page itself. Treat it as weaker.
- Confidence: **high** = official page or source code that was opened; **medium** = official but old or undated behaviour, or an excerpt of an official page; **low** = user report or third party.
- "not found" means not found in this research (time cap 15 minutes), not that the feature does not exist.

## 1. How is a pending update shown?

- Sparkle 2.2+ does not let a scheduled alert steal focus from another app or window (exception: right after launch). It waits for opportune times (after launch, after idle, when the user returns), and an app can use a gentler reminder such as a title-bar button or a badge. [Sparkle gentle reminders](https://sparkle-project.org/documentation/gentle-reminders/) (date unknown; high)
- Chrome (managed) has two levels. "Recommended": a recurring, dismissible message. "Required": a recurring message, then a forced relaunch after a period (default 7 days); relaunches aim for 2-4 a.m. [Chrome relaunch notification](https://support.google.com/chrome/a/answer/7679871?hl=en) (date unknown; high). How often the message recurs: not found.
- Electron's `update-electron-app` downloads first, then asks with two buttons, "Restart" and "Later"; "Later" only closes the dialog. It checks at startup and every ten minutes. [source code](https://github.com/electron/update-electron-app/blob/main/src/index.ts) (commit 2026-06-28; high), [Electron docs](https://www.electronjs.org/docs/latest/tutorial/updates) (date unknown)
- Docker Desktop 3.4: the menu icon changes, a reminder appears two weeks after the update is available, "Snooze" or dismiss brings it back the next day, "Skip this update" silences that version. [Docker blog](https://www.docker.com/blog/volume-management-compose-v2-skipping-updates-and-more-in-docker-desktop-3-4/) (2021-06-09; medium, **old**, may no longer apply)

Per-app detail is in the table below.

## 2. How is the previous version kept and restored?

- **Home Assistant Supervisor** rolls Core back by itself. After an update it reads the Core config over the API, requires the `http`, `frontend` and `websocket_api` components, and probes the frontend from outside. Only when all pass is the old image removed; otherwise the previous version is reinstalled and started. [supervisor core.py](https://github.com/home-assistant/supervisor/blob/main/supervisor/homeassistant/core.py) (commit 2026-12-16; high)
- **Claude Code** (native install) keeps versions side by side behind a launcher symlink. Besides the version the launcher points to and any version a session is running, it "keeps the two newest versions and can delete the rest". A chosen version can be installed by number. Automatic health-check rollback: not found. [Claude Code setup](https://code.claude.com/docs/en/setup) (date unknown; high)
- **systemd-boot** counts attempts: each boot of a new entry uses up one try; an entry is marked good only after health checks pass; at zero tries it is ranked "bad" and an older entry boots. [Automatic Boot Assessment](https://systemd.io/AUTOMATIC_BOOT_ASSESSMENT/) (date unknown; high)
- **Android A/B** writes the update to the other slot; if the new OS fails to boot, the bootloader falls back to the old one with no work from the client. The new slot is marked successful explicitly. [AOSP A/B updates](https://source.android.com/docs/core/ota/ab) (date unknown; high)

## 3. What happens to user data when going back?

- **Gitea**: an older release refuses to start on a database migrated by a newer one. "The only way back is to restore the backup you took before the upgrade". Back up before every upgrade, patch releases included. [Gitea upgrade docs](https://docs.gitea.com/enterprise/installation/upgrade/) (date unknown; high; Enterprise docs)
- **Immich**: downgrading, even within the same minor version, is not supported. [Immich upgrading](https://docs.immich.app/install/upgrading/) (2026-12-21; high)
- **Chrome**: stores a snapshot of user data after each major version update (three kept by default) and restores it on rollback. Data made between the update and the rollback is lost for users without Sync. [Keep data during rollback](https://support.google.com/chrome/a/answer/9917429?hl=en) (date unknown; high)
- **SQLite** `VACUUM INTO` makes a backup copy of a live database. [SQLite VACUUM](https://www.sqlite.org/lang_vacuum.html) (2025-07-12; high)

A documented recipe for keeping old and new schemas compatible in both directions (expand/contract) was not researched: not found.

## 4. Not offering a failed version again, and halting a bad release

On one device:
- **snap**: does not auto-update back to a version the user reverted from; a newer revision is installed when published; an explicit `snap refresh <snap>` still updates. [Manage updates](https://snapcraft.io/docs/how-to-guides/manage-snaps/manage-updates/) (date unknown; high)
  - **Conflict**: a third-party guide says snapd will try again on the next cycle and undo the revert. [OneUptime guide](https://oneuptime.com/blog/post/2026-03-02-how-to-revert-a-snap-to-a-previous-revision-on-ubuntu/view) (2026-03-02 per URL; low; [E]). The official page has no date, so which is newer cannot be told; prefer the official one.
- **Sparkle 2**: the user can skip a version; a critical update cannot be skipped. [Publishing](https://sparkle-project.org/documentation/publishing/) (date unknown; high)

For everybody:
- **electron-builder**: staged rollout through `stagingPercentage` in `latest.yml`; after pulling a bad staged release the fix must carry a **higher** version number than the broken one. [Auto Update](https://www.electron.build/docs/features/auto-update/) (date unknown, "next v27" docs; high)
- **Sparkle 2**: phased rollout in 7 groups, one interval apart; does not apply to critical updates or manual checks. [Publishing](https://sparkle-project.org/documentation/publishing/)
- **Claude Code**: a "stable" channel typically about one week old that skips releases with major regressions; managed `requiredMinimumVersion` / `requiredMaximumVersion` make it refuse to start outside the range; `minimumVersion` blocks installing anything lower. [Claude Code setup](https://code.claude.com/docs/en/setup)

A public "minimum version file" that rescues devices already on a bad release: no direct example found beyond the settings above.

## 5. What do design guides say about blocking modals?

- **Apple HIG**: "Use alerts sparingly"; "Avoid showing an alert when your app starts"; do not use an alert only to inform. [Alerts](https://developer.apple.com/design/human-interface-guidelines/alerts) (last change log entry 2024-02-02; high)
- **NN/g**: modals interrupt and demand action; use them for important information, and not for "nonessential information that is not related to the current user flow". [Modal & Nonmodal Dialogs](https://www.nngroup.com/articles/modal-nonmodal-dialog/) (2017-04-23; high, old)
- **Material (Android components doc)**: "Dialogs are purposefully interruptive, so they should be used sparingly." Full-screen dialogs are described as holding "actions that require a series of tasks to complete". [Dialog.md](https://github.com/material-components/material-components-android/blob/master/docs/components/Dialog.md) (commit 2025-08-08; high). The m3.material.io guideline page returned only its title.
- **Sparkle**: remind gently and do not steal focus. [Gentle reminders](https://sparkle-project.org/documentation/gentle-reminders/)

A guide that recommends a full-screen blocking dialog for ordinary updates: **not found**. The guides lean the other way, so the decided dialog should be timed carefully and be easy to leave.

## Table

| app | how it asks | how it goes back | link | date |
|---|---|---|---|---|
| VS Code | Auto-updates by default on macOS/Windows; "Restart to Update" button. A user reported the prompt returning after about 7 restarts (bug, closed as duplicate) | Manual: uninstall, install an earlier release. `update.mode: none` stops updates | [FAQ](https://code.visualstudio.com/docs/supporting/faq), [issue 311770](https://github.com/microsoft/vscode/issues/311770) | 02/04/2026 (as printed); 2026-04-21 |
| Cursor | "Restart to Update" (forum reports) | not found (official) | [forum](https://forum.cursor.com/t/i-am-forced-to-upgrade-to-glass/155354) [E] | date unknown |
| Claude Code | Silent: downloads in background, applies at next start | Install a version by number; old versions kept (two newest); `minimumVersion`, `DISABLE_AUTOUPDATER` | [setup](https://code.claude.com/docs/en/setup) | date unknown |
| Ollama | Auto-downloads on macOS/Windows; "Restart to update" in menu/tray. Linux: rerun install script | not found | [FAQ](https://docs.ollama.com/faq) | date unknown |
| Docker Desktop | Notice in menu and Dashboard footer; auto-download off by default; "New releases" notification cannot be turned off | not found | [settings](https://docs.docker.com/desktop/settings-and-maintenance/settings/) | date unknown |
| Tailscale | Optional auto-update, about a week after release, scheduled around node activity | `tailscale update --version=X` upgrades or downgrades | [auto-update](https://tailscale.com/kb/1067/update), [CLI](https://tailscale.com/kb/1080/cli) | 2025-12-04; 2026-12-03 (last validated) |
| Home Assistant | prompt details not found | Automatic image rollback when health checks fail; optional backup before update (`--backup`) | [core.py](https://github.com/home-assistant/supervisor/blob/main/supervisor/homeassistant/core.py), [FAQ](https://www.home-assistant.io/faq/do-updates-break-things/) [E] | 2026-12-16; date unknown |
| Sparkle 2 | Gentle reminders; skip version; critical = no skip; informational updates | not found (downgrade not covered) | [gentle](https://sparkle-project.org/documentation/gentle-reminders/), [publishing](https://sparkle-project.org/documentation/publishing/) | date unknown |
| Tauri updater | No built-in dialog described; the app decides. Windows install "passive" by default | Server can send an older version with a custom `version_comparator` | [plugin](https://v2.tauri.app/plugin/updater/) | 2026-12-21 |
| Electron | "Restart" / "Later" after download | `allowDowngrade` (electron-builder) | [source](https://github.com/electron/update-electron-app/blob/main/src/index.ts), [electron-builder](https://www.electron.build/docs/features/auto-update/) | 2026-06-28; date unknown |
| Velopack | the app decides (not researched further) | `AllowVersionDowngrade`; full package only; newer local packages are deleted. Percentage rollout in hosted Velopack Flow | [specific version](https://docs.velopack.io/integrating/specific-version), [tiered rollout](https://docs.velopack.io/distributing/Flow/tiered-rollout) | date unknown |
| Discord | not found (no official page) | not found | - | - |
| Chrome | Dismissible "recommended" or "required" with deadline | Admin rollback; data snapshot per major version (3); help page covers the 3 latest major releases | [notify](https://support.google.com/chrome/a/answer/7679871?hl=en), [rollback](https://support.google.com/chrome/a/answer/7125792) | date unknown |
| rustup | `rustup update` / `rustup self update` (manual) | not found on the page read | [basics](https://rust-lang.github.io/rustup/basics.html) | date unknown |
| snap | refresh can be held, at most 90 days | `snap revert`; keeps 2 (classic) or 3 (Core) revisions; "common" data is not reverted | [manage updates](https://snapcraft.io/docs/how-to-guides/manage-snaps/manage-updates/) | date unknown |
| Android A/B | not researched | Automatic fallback to the old slot | [AOSP](https://source.android.com/docs/core/ota/ab) | date unknown |

## What fits a single binary with a local dashboard

The source supports the pattern; the numbers and the wording of the proposal are this research's recommendation.

1. **Ask at a calm moment, never over urgent work.** Show the full-screen dialog when the dashboard is idle or the user returns, not on first paint or while typing or answering a worker; otherwise show a small persistent badge. Two actions: "Update now" and "Later" (Esc = Later). [Sparkle](https://sparkle-project.org/documentation/gentle-reminders/), [Apple HIG](https://developer.apple.com/design/human-interface-guidelines/alerts)
2. **"Later" snoozes the dialog for a day; the badge stays.** No forced install for ordinary updates. [Docker 3.4 (2021)](https://www.docker.com/blog/volume-management-compose-v2-skipping-updates-and-more-in-docker-desktop-3-4/)
3. **Do not delete the old binary after a successful update.** Keep versions side by side; two previous ones cost about 200 MB, one is the minimum. [Claude Code](https://code.claude.com/docs/en/setup)
4. **Make health more than one HTTP answer, and count attempts.** Check service, database open and migration, dashboard assets; mark "good" only after a stable period; after N failed starts go back automatically. The counter must live outside the new binary's own logic, so a binary that crashes at once is still caught. [Home Assistant](https://github.com/home-assistant/supervisor/blob/main/supervisor/homeassistant/core.py), [systemd](https://systemd.io/AUTOMATIC_BOOT_ASSESSMENT/)
5. **Snapshot JSON and SQLite before the first migration** (`VACUUM INTO` for SQLite, with writers stopped so JSON and databases match). Going back restores the snapshot; keep the newer data aside instead of deleting it, and say what would be missing. [SQLite](https://www.sqlite.org/lang_vacuum.html), [Chrome](https://support.google.com/chrome/a/answer/9917429?hl=en)
6. **An older binary must refuse to write data with a newer schema version.** Never downgrade the program alone after a migration. [Gitea](https://docs.gitea.com/enterprise/installation/upgrade/)
7. **Offer a one-click "Go back to version X", and remember the bad version** so it is not offered again; offer the next higher one. [snap](https://snapcraft.io/docs/how-to-guides/manage-snaps/manage-updates/)
8. **Halt for everybody from the release feed:** withdraw the bad version, ship the fix with a higher number; optionally delay automatic offers a few days. [electron-builder](https://www.electron.build/docs/features/auto-update/), [Tailscale](https://tailscale.com/kb/1067/update)

## Risks and gaps

- Discord and Cursor have no official description here; VS Code prompt behaviour rests on a user bug report.
- Docker reminder timing is from 2021; NN/g article is from 2017.
- Many official pages print no date, so their freshness cannot be proven.
- Not researched: Windows file-lock behaviour when swapping a running binary, signature checks on the kept old binary, and schema compatibility techniques.
