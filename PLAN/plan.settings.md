# Plan: one Settings hub (plus sidebar Collapse at the top, Home without quick-send)

The owner's orders (2026-12-05):
1. One Settings menu that gathers every setting-type control, so settings are easy to reach and maintain.
2. Move the sidebar Collapse toggle from the bottom to the top, next to the logo.
3. Remove the Home quick-send box, because Workspace covers chatting.

Do not release; install the result on the owner's Mac for review.

Base: branch feat/settings-hub (main at 3.12.2). The architect's full analysis is in the manager's notes; this file holds the contract.

## Decisions (manager)
- The whole Claude page moves into Settings › Claude Code, library tabs included: connection, location, status line, settings.json, plugins, MCP, hooks, skills, commands and CLAUDE.md. `/claude` redirects there.
- The whole Protection page moves into Settings › Protection. Its activity and decisions views stay in Logs, and the existing `/policy/activity|decisions` → Logs rule is matched first.
- Settings › General gets an **About** block: the claude-manager version, the Claude Code version and a "Check for updates" row. The row is read-only: it shows "3.x.y is available" with a link to the release, using the existing update-check. Installing stays in the native app and the CLI.
- No Advanced/raw-config section. A coverage test proves that every config key has a home.
- Theme stays a quick toggle in the sidebar footer, and privacy stays one in the top bar. Both also live in Settings › General.

## Sections (ids are a contract)
| id | content |
|---|---|
| `general` | theme, privacy now, dashboardPrivacy, storePromptText, archive empty sessions, About and updates |
| `claude-code` | the whole ClaudePage |
| `protection` | the whole PolicyPage (presets, mode, cells, sleep, authority) |
| `budget` | BudgetSettings, plus a Models panel (tier list, with Edit opening TierEditorHost) |
| `managers` | Autopilot, hostMaxManagers, hostIdleSuspendMin, workspaceIdleStopMin, approvalTimeoutMin, crashMaxResumes, crashWindowMin, brainCheckpointMinIntervalMin, brainMirrorToAutoMemory, and notifyCommand under "Notifications" |
| `market` | MarketsTab and AddMarketButton |
| `access` | DevicesBody, dashboardHost, dashboardPort, allowedHosts, allowedOrigins, terminalInput |
| `service` | ServiceCard |

- **Routes:** `#/settings` opens `general`; `#/settings/<id>?focus=<entryId>` scrolls to an entry; an unknown section shows the not-found page.
- **Redirects:** `/policy*` → `/settings/protection`; `/managers/budget` → `/settings/budget`; `/claude` → `/settings/claude-code` (params kept); `/market?tab=markets` → `/settings/market`.
- **Shortcut:** ⌘, (also Ctrl+,) opens Settings. The native "Settings… ⌘," (AppDelegate.swift:10) opens `#/settings`.
- **Sidebar:** remove the Protection group and System › Claude; keep Machine. Add a Settings link with a gear icon, pinned in the footer and also in the mobile drawer. The Devices footer button moves into Settings. Collapse moves to the top bar of the sidebar, beside the logo: an icon button with the tooltip "Collapse sidebar", shortcut ⌘\. When collapsed, the same spot expands it again.
- **Search:** searches the registry entries and the server rows (label, key, summary, keywords).
- **Mobile (390 px):** the left nav becomes a horizontal tab row with 44 px targets.

## Code shape
- `src/web/lib/settings.registry.ts`: `SECTIONS`, `ENTRIES: SettingEntry[]` ({id, section, label, help, keywords?, store, scope, gate, configKey?, covers?}), `searchSettings`, `isSettingsSection`. Type, range and default come from the server; don't copy them.
- `src/server/config.api.ts`:
  - `GET /api/config` returns `{settings: ConfigRowView[], etag, local}`, with strings masked in privacy mode or when the request isn't local. It works on a read-only dashboard.
  - `PUT /api/config` takes `{key, value}` or `{key, reset:true}` with `If-Match`.
  - The PUT chain:
    1. `checkWrite`, then `isLocal` (403 `local-only`);
    2. refuse agent callers (403);
    3. refuse `op`/`ownerOnly` keys (409 "change it in its section");
    4. call `changeSetting` with `expectedEtag`.
- Existing components are reused unchanged, except: DevicesBody is exported; budget.page.tsx loses its back link; machine.page.tsx loses ServiceCard.

## Tasks (disjoint files)
- **A: server, CLI links, native, docs.**
  - Files: config.api.ts, api.routes.ts, config.change.ts (`expectedEtag`), managers.service.ts:59-62 hrefs, open.links.ts (a row per section; the page names protection, claude and budget still work), AppDelegate.swift:10, the update-check endpoint for About if none exists (GET, read-only, cached), docs (dashboard.md, configuration.md, native.md, the README page list).
  - Tests: config.api, open.command, host.budget:299, managers.ws:113, mcp.app:79.
- **B: shell, routing, hrefs, Home.**
  - Files: shell.routes.ts, icon.map.ts, shell.sidebar(.footer).tsx, shell.drawer.tsx (Settings link, Collapse at the top with ⌘\), app.tsx (⌘, listener; devices state removed), app.routes.tsx, settings.routes.ts (`settingsHref`, `settingsRedirect`, SettingsRedirect), palette.sources.ts, every old href (claude.params.ts:27, budget.model.ts, policy.status.ts, agents.owner.ts, policy.sleep.report.tsx, agent.permissions.tsx, approval.parts.tsx, claude.hooks.group.tsx, manager.abilities.tsx, workspace.rail.tsx, workspace.signin.tsx), market.view.ts and market.page.tsx (drop the markets tab).
  - **Home:** remove the quick-send box (Manager select, "Tell the manager…", Send). Add a compact "New chat" button in the Home header that opens Workspace. Point a manager card's Open at that manager's chat in Workspace if Workspace can open it; otherwise keep it as it is.
  - Tests: shell.routes, settings.routes, the href assertions, home.
- **C: the Settings page.**
  - Files: settings.registry.ts, settings.page.tsx, settings.nav.tsx (nav and search), settings.sections.tsx, settings.generic.tsx (GenericSettingRow: bool, enum, int/number with range, list, nullable, Reset, "Applies after …"; disabled on a read-only or remote dashboard with the note "Change this on the computer running claude-manager"), settings.about.tsx, devices.dialog.tsx (export DevicesBody), budget.page.tsx, machine.page.tsx.
  - Tests: settings.registry (every server SETTINGS key covered exactly once), web.settings.

## Acceptance
- Full `bun test` with 0 fail and `bunx tsc --noEmit` clean.
- Screenshots at 1440 dark and light and at 390: each section, search, a deep link, the collapsed sidebar and Home.
- Then the manager merges the branch and installs it on the owner's Mac for review. No release.
