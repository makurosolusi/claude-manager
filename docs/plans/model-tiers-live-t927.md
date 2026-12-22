# T-927 Live model catalog, tiers in Settings › Models

## Recommendation
One model-catalog service in `src/models/` builds a merged, cached list from live sources (Anthropic `/v1/models`, OpenAI-type `/models`, OpenRouter's public list, Claude Code's own cost cache). A static table is used only when every list fails. Tier defaults are not fixed ids: a tier the owner never set (absent from config.json) follows "latest in family" from the catalog and is re-applied to settings.json when a newer model appears. A tier the owner picked is pinned and only gets a one-click suggestion. That fits the owner rule "defaults that work, stricter is opt-in": the default follows the newest, and an explicit choice is never changed silently. The Hierarchy block and the tier cards move to a new Settings › Models section. The Team page keeps a one-line link.

Sources (docs): https://platform.claude.com/docs/en/api/models/list (newest first, `created_at`, `line`, `lifecycle`; API key auth). https://openrouter.ai/docs/api/api-reference/models/get-models (`created`, per-token `pricing`). The app already reads OpenRouter's list without a key (src/speech/speech.models.fetch.ts:77). A subscription OAuth token is never sent to `/v1/models`: it is undocumented and community reports disagree.

## Why the owner never saw T-637
- `modelsTick` skips login entries and entries without a saved map (connection.models.watch.ts:68), and checks only `models.opus` (:82).
- It only sends an OS notification plus Telegram (connection.wiring.ts:179-187), with no in-app record, and points to "Settings › Claude".
- The tier picker never uses any live list. Options come from pricing keys, usage and config (tiers.catalog.ts:42-46).

## Steps
1. **Shared types and sentinel (A).** `src/roles/model.ids.ts`: add `LATEST_MODEL = "latest"`. `src/server/tiers.types.ts`:
   - `TierModelOption` gains `display_name`, `created_at: string|null`, `is_new: boolean`, `lifecycle`, `sources: string[]`.
   - `TierSummary` gains `follows_latest: boolean`, `latest: string|null`.
   - `TiersResponse` gains `catalog: { state: "live"|"stale"|"fallback"; checked_at: string|null; sources: {name, ok}[] }`.
2. **Catalog core (A).** `src/models/models.catalog.ts` (new, about 180 lines, pure plus node:fs):
   - `ModelInfo { id, family, display_name, created_at, lifecycle, price?: {in,out}, sources[], first_seen }`.
   - `mergeSources`, then `latestInFamily(cat, family)`: active only, highest parsed version (reuse the `modelVersion` regex logic, moved here and re-exported by web `tier.models.ts`), ties broken by `created_at`.
   - `readCatalog()` (sync, mtime-cached like pricing.service.ts:117) and `writeCatalog()` for `<appDir>/models.catalog.json` (0600, atomic).
   - `latestTierIds()` returns `{opus,sonnet,haiku}`, using in order: the live catalog if read in the last 30 days, then the Claude Code cost-cache ids, then `DEFAULT_TIER_MODELS`. It never returns an older id than the last resolved one stored in the file (no downgrade on fetch failure).
3. **Sources (A).** `src/models/models.sources.ts` (new, about 150 lines):
   - Anthropic `/v1/models?limit=1000` with paging, for token entries with `api: "anthropic"` (reuse `authHeaders`, gateway.models.ts:79).
   - OpenAI-type entries via `listModels` (gateway.models.ts:109).
   - OpenRouter `GET https://openrouter.ai/api/v1/models` with no key: keep `anthropic/claude-*`, map `claude-opus-5.6` to `claude-opus-5-6`, drop `:variants`. Price is USD/token × 1e6.
   - Claude Code `additionalModelCostsCache` (pricing.service.ts:130).
   - Each source: 8 s timeout, 4 MB cap, returns null on failure.
4. **Refresh (A).** `src/models/models.refresh.ts` (new, about 120 lines): `refreshCatalog(port, now, {force})` runs every 6 h; a forced run is limited to one per 60 s. It returns `{added: ModelInfo[], latestChanged: Tier[]}`. An id is `is_new` for 14 days after `first_seen`. The first run only seeds and marks nothing new.
5. **Config: latest by default (B).** `src/config/config.store.ts`:
   - `withDefaults` builds `tiers = {...latestTierIds-mapped, ...saved.tiers}` and records `tiersAuto` (the values filled in).
   - `storedConfig` drops a tier equal to `tiersAuto[t]`, falling back to `DEFAULT_TIER_MODELS[t]`, and never writes `tiersAuto`.
   - `src/config/config.tiers.ts`: comment `DEFAULT_TIER_MODELS` as fallback only.
   - `src/roles/roles.service.ts:278` `setTierModel`: `"latest"` sets the tier to the current latest and keeps it auto; any other id deletes `tiersAuto[tier]`, which pins it.
   - The CLI `tier set think latest` works through the same function. `src/commands/tier.command.ts` prints "(newest)" for auto tiers.
6. **Tiers API (B).** `src/tiers/tiers.catalog.ts`:
   - Options = catalog ∪ pricing ∪ usage ∪ config, retired ones hidden unless current; fill the new fields.
   - `follows_latest` comes from the raw saved text (`loadTiersConfig` already reads it).
   - `src/server/tiers.api.ts`: `POST /api/tiers/refresh` (write-guarded, matched by `isTiersWriteRoute`), which runs `refreshCatalog({force:true})`.
   - `src/ingest/pricing.service.ts`: catalog prices become a layer above `DEFAULT_PRICING` and below Claude Code and `pricing.json`. Missing cache rates are derived (write 1.25×, 1 h 2×, read 0.1×). Unknown price shows as "Price not known yet" and never blocks a pick.
7. **Notices (C).** `src/host/connection.models.watch.ts` is rewritten to use the `refreshCatalog` result and covers every entry kind and every tier. Lines are in Indonesian, one per notice:
   - "Model baru: claude-opus-5-6."
   - Auto tier: "Think sekarang pakai claude-opus-5-6 (otomatis terbaru)."
   - Pinned tier: "Think masih claude-opus-5-5; ada claude-opus-5-6. Ganti di Settings › Models."
   - The existing pinned-pick gone and newer checks for connection maps stay.
   - Dedupe: the existing store keyed by `id@family`, so each model is told once.
   - `src/host/connection.wiring.ts`: call it from `expiryTick`. On `latestChanged`, run `withConfigLock(() => loadConfig().then(reapplyAll))` (install.service.ts:269).
   - Sending: in-app `notice` with an "Open Models" action, Telegram `ownerAlert` (existing, sent only when paired), and the OS notification.
   - `src/host/host.wiring.ts:241`: `notice(code, msg, action?)`, passing `notice` into `wireConnections` (:239).
   - `src/host/health.ts`: `MODELS_PAGE_VERB = "models.page"`. `src/server/managers.service.ts:70`: `"models.page": { href: "#/settings/models" }`.
8. **Settings › Models (D).**
   - `src/web/lib/settings.registry.ts`: new section `models` ("Models": the model behind each tier, kept on the newest unless you pin one). Move the `models` entry there (no longer advanced) and add spots `models-check` and `models-hierarchy`.
   - `src/web/components/settings.models.tsx` (new, about 150 lines): reuse `AgentsHierarchy`, a status line ("Checked 2 h ago · Anthropic ✓ OpenRouter ✓ OpenAI ✓" or "Showing the built-in list; couldn't reach …") with Check now, and `TierEditorHost`.
   - `src/web/components/settings.sections.tsx`: add `case "models"`, and delete `ModelsPanel` from budget (:122-152, :221).
   - `src/web/components/claude.settings.edit.tsx:27`: href becomes `#/settings/models?focus=models`.
9. **Picker and cards (D).**
   - `src/web/components/model.picker.tsx`: top radio "Always the newest {Family} (now X)" with value `latest`; families newest first by `created_at`, then version; a "New" chip from `is_new`; "Price not known yet".
   - `src/web/lib/tier.models.ts`: `validateModelId` accepts `latest`; sort uses `created_at`.
   - `src/web/components/tier.editor.tsx`: handle `latest`, with the estimate taken from the resolved id.
   - `src/web/components/tier.card.tsx`: an "Auto · newest" chip; the newer-model button only on pinned tiers, labelled "Use X".
   - `src/web/pages/agents.page.tsx`: replace `AgentsHierarchy` and `TierEditorHost` (:141-158) with a one-line link: "Tier models: Think X · Work Y · Basic Z — Settings › Models".

## Parallel split (disjoint files)
- **Wave 1, A:** model.ids.ts, tiers.types.ts, src/models/* (new), test/models.{catalog,sources,refresh}.test.ts (new).
- **Wave 1, D** (codes against step 1 types): settings.registry.ts, settings.sections.tsx, settings.models.tsx (new), claude.settings.edit.tsx, model.picker.tsx, tier.models.ts, tier.editor.tsx, tier.card.tsx, agents.page.tsx, test/settings.registry.test.ts.
- **Wave 2, B:** config.store.ts, config.tiers.ts, roles.service.ts, tier.command.ts, tiers.catalog.ts, tiers.api.ts, pricing.service.ts, test/config.store.tiers.test.ts, test/tiers.catalog.test.ts, test/tier.command.test.ts.
- **Wave 2, C:** connection.models.watch.ts, connection.wiring.ts, host.wiring.ts, health.ts, managers.service.ts, test/connection.models.watch.test.ts, test/connection.wiring.test.ts.

All files stay ≤ 500 lines (largest touched: host.wiring.ts at 370, one-line change).

## Interfaces and data
- Config: `tiersAuto?: Partial<Record<Tier,string>>`, in memory only and never stored.
- Stored tier meanings: absent = auto, present = pinned.
- No migration: today's stored tiers stay pinned, which is safe.
- New file `models.catalog.json`; a missing or corrupt file means fallback.
- New route `POST /api/tiers/refresh`; new page verb `models.page`.

## Tests
- **A:** a fake `Bun.serve` serving Anthropic paging, OpenAI and OpenRouter shapes. Check `latestInFamily` (5-6 beats 5-5, retired skipped), no downgrade on failure, first run marks nothing new.
- **B:** auto tier resolves to 5-6; a pinned tier stays; `storedConfig` never writes an auto value; `tier set x latest` unpins; options include a catalog-only id with a null price.
- **C:** one notice per model and none on the second tick; a login entry is covered; reapply is called on `latestChanged`.
- **D:** registry section and focus land on `models`.
- Command: `bun test test/models.*.test.ts test/config.store.tiers.test.ts test/tiers.catalog.test.ts test/tier.command.test.ts test/connection.models.watch.test.ts test/connection.wiring.test.ts test/settings.registry.test.ts && bunx tsc --noEmit`

## Risks and rollback
- **Model listed but not usable on the subscription.** OpenRouter lists a model the subscription can't use yet. The existing failover warns; Pin is one click. Possible extra guard (owner question 2).
- **OpenRouter renames ids.** An unmapped id is dropped, which fails safe.
- **Auto switch mid-session.** Running sessions may switch model on their next request (`TIER_NEW_SESSIONS_NOTE`). The notice says so.
- **Rollback:** revert the B wave. Stored config is unchanged, because auto tiers were never written.
- **Docs to update:** guide text for `tier set` (src/guide), and the README section on tiers if present.

## Questions for the owner
1. Should tiers already saved in config.json become auto-newest too? The plan keeps them pinned and suggests instead.
2. Should an auto tier take a model seen only on OpenRouter right away, or wait until Claude Code's cache or the Anthropic API also lists it?

Sources:
- [Anthropic List Models](https://platform.claude.com/docs/en/api/models/list)
- [OpenRouter Get Models](https://openrouter.ai/docs/api/api-reference/models/get-models)
- [Claude Code model config](https://code.claude.com/docs/en/model-config)
- [Community note on OAuth and /v1/models (unverified)](https://github.com/BUR4KBEY/aicommit/issues/14)
## Manager decisions (2026-12-22)
- **Q1:** a stored tier whose value equals a past built-in default (any claude-{opus,sonnet,haiku}-* that the app once shipped as default) counts as auto. Any other stored value stays pinned and gets a one-click "Use <newest>" suggestion. The owner wants the newest by default, and an explicit pick is never changed silently.
- **Q2:** OpenRouter-only sightings are announced as "New" in the catalog and the notices. An auto tier switches only when Claude Code's own cache or the Anthropic API also lists the id. While unconfirmed, the auto tier keeps its last confirmed id.
- **Owner rule (#281):** no hardcoded model ids in pickers or tier defaults. The static table is a fallback only. Prices come from live data where the provider gives them, else from the fallback table, else "price unknown".
