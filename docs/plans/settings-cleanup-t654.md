# Settings cleanup (T-654)


### Inventory
Paths are under `src/`. "read at" means where the app actually uses the value.

| # | Label | Key | Default | Read at | Verdict |
|---|---|---|---|---|---|
|1|Theme|browser storage|system|ThemeToggle|keep → General › Appearance|
|2|Privacy mode|dashboard state|off|privacy.control|keep|
|3|Start in privacy mode|dashboardPrivacy|false|commands/dashboard.command.ts:90, host/apps.alert.ts:39, statusline/statusline.facts.ts:90|rename "Always start in privacy mode"|
|4|Keep prompt text|storePromptText|true|ingest/ingest.service.ts:266, host/manager.base.ts:128, brain/brain.delta.ts:52|keep → Privacy & data|
|5|About and updates|release|–|settings.about.tsx|keep|
|6|Status line|statusLine.mode|standard|statusline/statusline.service.ts:86|keep|
|7|Claude Code page|claudePath|auto|claude/claude.bin.ts:124|keep (connection card out of scope)|
|8|Protection page|policy|–|policy.*|keep|
|9|Log detail|logDetail|full|commands/hook.command.ts:108|Advanced (Protection)|
|10|Budget and routing|smart.routing / planGuard / budget.*|auto / true / off, $20|host/host.wiring.ts:117-122, commands/dashboard.budget.tick.ts:76|keep|
|11|Models|tiers.think/work/basic|claude-*-5-5|host/host.wiring.ts:122,219|Advanced + **fix** (defaults saved on every write)|
|12|Autopilot|autopilot|true|policy/autopilot.record.ts:16|keep|
|13|Keep managers going|drive|true|policy/autopilot.record.ts:26, host/drive.wake.ts:67|**merge** under Autopilot (shown only when Autopilot is on)|
|14|Name style|nameStyle|en|config/config.namestyle.ts:11, host/manager.delivery.ts:245|regroup → General › Language|
|15|Owner language|ownerLanguage|null (follows your messages)|brain/brain.inject.ts:128, telegram/telegram.lang.ts:33|rename "Managers write to me in", regroup → Language|
|16|Manager answers workers|managerApprovals|true|host/manager.permission.ts:24, host/approvals.manager.ts:65|regroup → Protection|
|17|Manager answer window|managerApprovalGraceMin|2|host/manager.permission.ts:62|Advanced (Protection)|
|18|Browser history kept|browserHistoryDays|30|browser/browser.history.ts:145|Advanced (General › Privacy & data)|
|19|Managers at once|hostMaxManagers|auto (cores/RAM)|host/manager.lifecycle.ts:160|Advanced (Q1)|
|20|Mirror brain to auto memory|brainMirrorToAutoMemory|true|host/host.brain.ts:98 → brain/brain.mirror.ts:50|Advanced|
|21|Notification command|notifyCommand|null = OS notifier|host/host.wiring.ts:159,234,243,246,273,278,312; host/notify.ts:69-71|Advanced (Notifications); fix stale comment config/config.managers.ts:25 ("null = no notifications")|
|22|Escalate node reports|nodes.escalateAfterMin|30|nodes/nodes.host.ts:131|**fix**: never rendered; show only when remotes exist, Advanced|
|23|Sounds (6 keys)|soundConfirm, soundTurnEnd, soundAllDone, soundMessage, soundBrowserOpen, soundVolume|detected / null / 0–1|sounds/sounds.config.ts:16|regroup → Notifications|
|24|Copy selected text|browser storage|on|lib/selection.actions.ts|**fix**: no registry entry, so search can't find it; move → General › Appearance|
|25|Telegram (9 keys)|telegram.*|enabled true, …|telegram/telegram.notify.ts:118,249; telegram/telegram.host.ts:207,227,238|regroup → Notifications (top). Note: summaryEveryMin has no control on the page; CLI only, which is fine|
|26|Feedback server|feedbackUrl|built-in|feedback/feedback.send.ts:89, feedback/feedback.inbox.ts:41|Advanced|
|27-30|Check server, Reader token, Inbox, Waiting reports|–/vault|–|feedback/*|keep|
|31|Let the manager publish|marketAgentPublish|true|config/config.store.ts:101|keep|
|32|Markets|markets|none|market/market.config.ts|keep|
|33|Paired devices|devices|hidden|PHONE_UI_ENABLED=false|hide (already)|
|34-37|Dashboard address / port / allowed hosts / allowed origins|dashboardHost, dashboardPort, allowedHosts, allowedOrigins|127.0.0.1 / 5757 / [] / []|commands/dashboard.command.ts:92, server/access.guard.ts:47|Advanced (System)|
|38|Terminal input|terminalInput|loopback|server/managers.term.ts:63|**hide** while phone pairing is off: the select has only one choice (settings.registry.ts:12). Keep it if "paired" is saved|
|39|Background service|service|–|service.card|keep → System (top)|
|40|"Auto-archive settings…" menu link|focus=archive|–|no such entry|**remove** (sessions.toolbar.menu.tsx:65)|

### New structure, in this order
1. **General**: Appearance (Theme, Copy selected text) · Language (Managers write to me in, Name style) · Privacy & data (Privacy mode, Always start in privacy mode, Keep prompt text; Advanced: Browser history kept) · About.
2. **Notifications** (new id `notifications`): Telegram · Sounds · Advanced: Notification command, Escalate node reports (only when remotes exist).
3. **Managers**: Autopilot with "Keep going" under it · Advanced: Managers at once, Mirror brain.
4. **Protection**: the Protection page, then Manager answers workers. Its existing Advanced fold also gets the answer window and Log detail.
5. **Budget**: limits, routing, plan guard · Advanced: Models.
6. **Claude Code**: unchanged.
7. **Market**: unchanged.
8. **Feedback**: Inbox, Waiting reports, Reader token · Advanced: server address and Check.
9. **System** (new id `system`, replaces `access` and `service`): Background service · Advanced: the four dashboard rows (plus Terminal input and Paired devices when phone pairing is on).

### What becomes automatic
- Node escalation shows only when a remote exists. Reuse `useNavPresenceValue()` from `web/lib/use.nav.presence.ts` (`remotes !== false`).
- Terminal input hides itself while phone pairing is off.
- "Keep going" hides when Autopilot is off.
- Opening a link to a setting that is inside a closed Advanced fold opens the fold. In `useFocusEntry`, call `el.closest("details")?.setAttribute("open", "")`.
- Tier models follow future default changes because default values are no longer saved (step 3).
- "Managers at once" stays automatic. Its help text should read "Auto for this machine".

### Migrations
- **Old addresses.** No config key is renamed or removed. In `settingsRedirect`, send `/settings/access` and `/settings/service` to `/settings/system`. In `SettingsPage`, if `?focus=` names an entry in another section, `location.replace` to that section with the same params. This is idempotent and covers old links like `managers?focus=telegram`.
- **Tier defaults.** Add `storedConfig(c)` in `config/config.store.ts` that drops each `tiers.<t>` equal to `DEFAULT_TIER_MODELS[t]` (and an empty `tiers` object). Call it in `saveConfig` (config.store.ts:160), `config.apply.ts:171` and `policy/policy.apply.ts:226`. It is idempotent and nothing visible changes, because the dropped values equal the defaults. From then on, a future default change needs no migration row for tiers.
- **Only if Q1 is yes:** add the `DEFAULT_MIGRATIONS` row `{ key: "hostMaxManagers", oldDefault: 4, version: "3.21.0" }` in `config/config.migrate.ts:11`.

### Coder tasks
Groups A, B and C can run in parallel; no file is in two groups. Paths are under `src/` unless they start with `test/` or a file name at the repo root.

**A: Settings web UI (one coder, because the registry and sections depend on each other)**
- Files: `web/lib/settings.registry.ts` (new sections, new groups, `advanced?: true`, `when?: "remotes"`, a "copy-select" entry, relabels), `web/lib/settings.routes.ts`, `web/pages/settings.page.tsx` (redirect on focus, open the fold), `web/components/settings.nav.tsx` (icons), `web/components/settings.sections.tsx` (Notifications, System, Language, Advanced folds, Keep going under Autopilot, terminal-input hide), `web/components/settings.generic.tsx` (new `AdvancedFold`), `web/components/settings.copy.select.tsx` (use `SettingBlock` with an entry id), `web/components/managers.autopilot.tsx` (`onChange` callback so the Keep going row refreshes), `web/pages/policy.page.tsx` (`advancedExtra` prop inside its existing details at :92-98).
- Tests: `test/settings.registry.test.ts` (update the section-id list at :27; every key still has exactly one home), `test/settings.routes.test.ts` (access/service redirect), `test/web.settings.test.tsx` (Advanced is collapsed, node escalation is hidden with no remotes, System renders).
- Run: `bun test test/settings.registry.test.ts test/settings.routes.test.ts test/web.settings.test.tsx`

**B: Config storage (one coder)**
- Files: `config/config.store.ts`, `config/config.apply.ts`, `policy/policy.apply.ts`, `config/config.managers.ts:25` (comment), `control/config.settings.ts:39,51` (remove "phones must pair"; ownerLanguage summary), `test/config.store.tiers.test.ts` (new).
- Run: `bun test test/config.store.tiers.test.ts test/config.apply.test.ts test/config.apply.policy.test.ts test/config.migrate.test.ts test/config.api.test.ts`

**C: Old links and docs (one coder)**
- Files: `web/components/sessions.toolbar.menu.tsx:65` (remove the item), `web/lib/palette.verbs.ts:110`, `web/pages/telegram.page.tsx:18`, `web/components/reminders.float.list.tsx:79` (point to `notifications`), `host/approvals.manager.ts:65` (refusal text says Protection), `README.md:222`, `docs/dashboard.md:191-193`, `docs/service.md:39`, `CHANGELOG.md` (Unreleased section).
- Run: `bun test test/palette.verbs.test.ts test/web.telegram.page.test.tsx test/web.sessions.view.test.tsx`

All groups finish with `bunx tsc --noEmit`.

### Risks and rollback
- Changing section ids can break deep links. The focus redirect plus the access/service aliases cover this, and `test/settings.routes.test.ts` checks it.
- An Advanced fold can hide a row someone is searching for. Opening the fold on focus handles this; test it.
- `storedConfig` changes what config.json contains (no tier rows when they match the defaults). The effective config is the same, because `config.store.ts:111` fills the defaults back in.
- Rollback: revert the commits from each group. No stored data changes shape, apart from tier rows that equal the defaults, which read back the same.