# Settings round 2 (T-671)


### 1. Locked toggle

**Root cause**
- `config.api.ts:57`: `sensitive` is true for `SENSITIVE_KEYS` and for any key with `ownerOnly` that isn't in `SHOWN_EVERYWHERE`.
- `config.api.ts:58`: `hidden = (!local && (sensitive || holdsPath…)) || (isPrivacy() && sensitive)`.
- What `local` means: `isLocal` (`claude.auth.api.ts:24-34`) is true only for loopback with no proxy headers, a local Origin and the same port.
  - So a hidden row with a null value shows up on: the ssh tunnel (`isTunnelRequest`, `write.guard.ts:47`), a paired phone, a LAN bind, and a proxy.
  - It also shows up on this computer (including the Mac app, which loads 127.0.0.1: `AppDelegate.swift:19`) whenever privacy mode is on.
- The client: `locked = !canChange || row.hidden` (`settings.generic.tsx:70`). The hidden note wins over the remote note (`:135`). `canChange = write && view.local` (`settings.sections.tsx:73`).
- Other rows hit by the same rule:
  - ownerLanguage, managerApprovalGraceMin, logDetail, notifyCommand, terminalInput
  - nodes.escalateAfterMin (`nodes.config.ts:29`)
  - telegram.* (`telegram.config.ts:74-82`)

**New rule** (server decides per row; the client only shows it)
- **Hide a value** only if it can hold a path or a program: `holdsPath(value|default)`, or the key is in `PROGRAM_KEYS = {notifyCommand, claudePath, telegram.screenshotDirs}`.
  - Not local → hidden, with lock `"path"`.
  - Privacy mode → hidden, with lock `"privacy"`.
  - Bools, numbers and enums are never hidden.
- **Who may change what:** `where = isLocal ? "local" : isTunnelRequest(req) ? "tunnel" : "other"`.
  - local → every plain key.
  - tunnel → every key except `COMPUTER_ONLY = PROGRAM_KEYS ∪ {dashboardHost, dashboardPort, allowedHosts, allowedOrigins, terminalInput, feedbackUrl}`. These get lock `"this-computer"`.
  - other → lock `"this-computer"`, as today.
  - Precedent for trusting the tunnel: `update.run.api.ts:31`. Agents are still refused (`config.api.ts:85`; `config.change.ts:95`).
  - Audit: a tunnel write records the caller as `{...OWNER_PAGE, by: "dashboard (tunnel)"}`.
- **Data change:** `ConfigRowView` gains `lock?: "path" | "privacy" | "this-computer"` (absent = changeable). `hidden` keeps its meaning (value withheld). `view.local` stays because the feedback server row uses it.
- **Notes the page shows:**
  - path: "Holds a path or program on the computer running claude-manager; change it there."
  - privacy: "Hidden while privacy mode is on."
  - this-computer: "Change this on the computer running claude-manager (it picks a program or opens the dashboard to the network)."
  - read-only dashboard: "This dashboard was started read-only."

### 2. Auto-update

**What exists today**
- CLI: `update` (`update.command.ts`).
- Dashboard: Update button → `startUpdateRun` (`update.run.ts:124`) → detached helper (`update.helper.ts:64`). The helper checks, downloads (`installRelease`, `update.service.ts:129`), keeps `.prev`, goes live, waits up to 60 s for the new dashboard, and rolls back otherwise.
- Engine restart is lossless ("work lost 0", `host.restart.ts:193`). A dashboard restart is deferred while terminals are open (`dashboard.update.ts:75`).
- Refusals: sleep mode (`assertAwake`), app-managed copy (`setup.state.ts:89`), run from source.
- Release check: `GET /api/update`, cached 1 h (`update.api.ts`).
- Mac app: checks daily and shows a dialog (`AppUpdater.swift:40-62`).
- Claude Code: `host/claude.update.ts` and `nodes claude-update` over ssh (`claude.remotes.ts`).

**Config key**
- `autoUpdate`: bool, default true, applies now, ownerOnly "the dashboard".
- Add `autoUpdate?: boolean` to `Config` (`config.store.ts`), loaded like dashboardPrivacy (`:120`).
- Settings row in `config.settings.ts`: `get: c => c.autoUpdate !== false`.
- No migration: a missing key reads as true, so existing installs are on, and it's idempotent.

**Decision** (pure function `decideAutoUpdate(facts)` in new `src/update/update.auto.ts`)

It installs only when all of these hold:
- the setting is on
- the dashboard is supervised and not read-only
- `updateInstallable().ok`
- a newer plain x.y.z release exists, published at least 24 h ago (`SOAK_MS`)
- that version isn't marked failed in the marker
- `hostCall("busy")` returns no chats (host down counts as 0)
- `shells.openCount() === 0`

Otherwise it returns `{act: "wait", why}`.

Shape: `{act: "install", version} | {act: "wait", why: "off" | "not-supervised" | "not-installable" | "up-to-date" | "soak" | "failed-before" | "busy" | "terminals" | "check-failed"}`.

**Tick** (new `src/commands/dashboard.update.tick.ts`, same pattern as `dashboard.trash.tick.ts`)
- First run 10 min after start, then every 30 min. The check itself is cheap because of the 1 h cache in `updateView`.
- On install it calls `startUpdateRun(probeUrlFor(bind, port), realRunDeps(supervised))`, which brings rollback and the lock for free. Before that it writes a marker.
- Marker file `appDir/run/auto-update.json` (0600): `{version, pid, startedAt, waitingSince?, announced?, failed?: string[]}`.
- `LatestRelease` gains `publishedAt` (`update.service.ts:83-93`, read from GitHub's `published_at`).

**Notices** (new `src/update/update.notice.ts`, called from a host timer in `host.timers.ts`, for example the reminders interval)
- Reads `update-run.json`. If its pid matches the marker, the run is final and not yet announced, it sends `notice(code, text)` and `ownerAlert(title, body)`, then marks it announced. A rolled-back or failed version is added to `failed`.
- Texts (Indonesian):
  - done: "claude-manager diperbarui ke vX (dari vY). Chat tetap berjalan."
  - rolled back: "Pembaruan ke vX gagal, kembali ke vY. Dicoba lagi di versi berikutnya."
  - failed: "Pembaruan ke vX gagal; tidak ada yang berubah."
  - waiting more than 72 h (once): "vX siap dipasang; menunggu terminal di dashboard ditutup."

**Laptop, nodes and Mac app**
- Laptop and nodes: same code path. A node's alert goes to its own paired Telegram, if any.
- Mac app (Group D): if `autoUpdate` is on, download quietly via `setup update-stage` and swap on the next quit, with a notification. Otherwise keep today's dialog.

**Claude Code:** no updater of ours. Version card shows:
- native/npm: "Auto-updates: on (Claude Code)"
- `env.DISABLE_AUTOUPDATER` or `env.DISABLE_UPDATES` set: "off"
- brew: "manual", with a "Turn on" button that writes `env.CLAUDE_CODE_PACKAGE_MANAGER_AUTO_UPDATE=1` at user scope through the existing `patchEnv`.

### 3. Claude Code page inventory

| Item | Editable today | Verdict |
|---|---|---|
| Project picker, layer chips | navigation | keep |
| Location card | yes (custom/reset) | keep |
| Version card: version, verdict, Re-check | Re-check | keep; add "Update now" (`managers.client.ts:133`) and an auto-update status line |
| Version card: install list | info with guidance | keep |
| Version card: "Update Claude Code on remotes" | yes | hide when there are no remotes (`useNavPresenceValue().remotes`) |
| Connection card | yes | keep |
| Status line card | yes | keep |
| Settings: catalog leaf keys | yes | keep; add `autoUpdatesChannel` enum latest/stable (owner-only) |
| Settings: statusLine, hooks, *Helper, extraKnownMarketplaces | read-only with reason | keep |
| Settings: managed / owned-by-claude-manager rows | LockReason | keep |
| Settings: blocked env names, keys with risky names, bad plugin ids | read-only, **no reason** (`claude.settings.group.tsx:48-50`) | add server `why` from new `whyNotEditable(key)` in `settings.keys.ts` (reuse the `:104` text) |
| Settings on a read-only dashboard | nothing shown, no reason | one banner |
| Raw view, approximate-values note | info | keep |
| MCP: `.mcp.json` servers | toggle | keep |
| MCP: user/local/plugin servers | no action; reason only in footer (`claude.mcp.tsx:82`) | per-row reason: "remove with `claude mcp remove <name>` or /mcp" |
| Hooks | remove; own hooks link to Protection | keep |
| Skills, Commands, Plugins, Memory | mostly editable | verify first that every read-only row has a reason; same `why` pattern |

### Task split
- **A** owns:
  - `src/server/config.api.ts`
  - `src/web/lib/settings.client.ts`
  - `src/web/components/settings.generic.tsx`
  - `src/web/components/settings.sections.tsx` (per-row lock; System section also renders `entriesOf("system")`)
  - `docs/dashboard.md`
  - Test: `test/config.api.test.ts`. Cases: a bool on the tunnel is visible and changeable; privacy hides only paths; tunnel PUT of `notifyCommand` gives 403; phone PUT gives 403.
- **B** owns:
  - `src/update/update.auto.ts` (new), `src/update/update.notice.ts` (new), `src/commands/dashboard.update.tick.ts` (new)
  - `src/commands/dashboard.command.ts`, `src/update/update.service.ts`, `src/config/config.store.ts`, `src/control/config.settings.ts`, `src/host/host.timers.ts`, `src/web/lib/settings.registry.ts` (system entry)
  - `docs/configuration.md`
  - Tests: `test/update.auto.test.ts` and `test/update.notice.test.ts` (new), `test/update.test.ts`, `test/settings.registry.test.ts`
- **C** owns:
  - `src/claude/settings.keys.ts`, `src/claude/settings.read.ts`, `src/claude/settings.schema.ts`, `src/server/claude.types.ts`
  - `src/web/lib/claude.settings.catalog.ts`, `src/web/components/claude.settings.group.tsx`, `claude.settings.tsx`, `claude.mcp.tsx`, `claude.version.card.tsx`
  - Tests: `test/claude.settings.editable.test.ts`, `test/claude.settings.read.test.ts`
- **D** (after B): `native/macos/AppUpdater.swift`, `docs/native.md`
- Commands: `claude-manager test --changed` and `bunx tsc --noEmit`.

### Rollback
- A: revert the commit; the old local-only rule comes back.
- B: `config set autoUpdate false` stops it; reverting removes the tick. The helper's `.prev` restore already covers a bad release.
- C: UI-only plus one schema key; revert.

Backlog: the dashboard can't update claude-manager on remotes (not found).