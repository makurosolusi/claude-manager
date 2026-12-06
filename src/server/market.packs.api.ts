import { CliError } from "../cli.error.ts";
import { applyConfig, configEtag } from "../config/config.apply.ts";
import { configPath, loadConfig } from "../config/config.store.ts";
import { toolRisk } from "../agents/agents.hire.ts";
import { readText } from "../install/install.target.ts";
import { LIST_LIMIT_DEFAULT, LIST_LIMIT_MAX } from "../market/contract/contract.types.ts";
import { parsePackDetail, parsePackList } from "../market/contract/contract.pack.validate.ts";
import { marketGetJson } from "../market/market.fetch.ts";
import { marketInstalls, marketRef } from "../market/market.installed.ts";
import { is404, NO_PACKS, packHireBuild, planPackHire, type PackHirePlan } from "../market/market.pack.ts";
import { packRemoveBuild } from "../market/market.pack.remove.ts";
import { localName } from "../market/market.hire.ts";
import type { MarketDeps, MarketEntry } from "../market/market.types.ts";
import type { PackCard, PackDetailView, PackHirePlanView, PackHireResult, PackListView, PackRemoveResult } from "./market.types.ts";
import { pickMarket } from "./market.read.api.ts";
import { flag, need, noEtag, str, type WriteCtx } from "./market.write.api.ts";

// Division packs: GET /api/market/packs, GET /api/market/packs/:author/:slug, POST /api/market/hire-division and
// POST /api/market/remove-division. Hire needs `If-Match` unless dryRun; an old market without /v1/packs answers 404 here too.

const CREATED = 201;
const TEXT_MAX = 200;
const market = async (wanted: string | null) => pickMarket((await loadConfig()).markets ?? [], wanted);
const head = (m: MarketEntry) => ({ name: m.name, url: m.url });

/** GET a pack route and parse it; a 404 means the market has no divisions. */
async function packGet<T>(m: MarketEntry, path: string, parse: (json: unknown) => T, deps: MarketDeps): Promise<T> {
  try {
    return parse((await marketGetJson(m.url, path, "list", { deps })).json);
  } catch (err) {
    throw is404(err) ? new CliError(NO_PACKS(m), 1, "not_found") : err;
  }
}

export function makePackReads(deps: MarketDeps = {}) {
  return {
    /** One page of packs; `q`, `category`, `tag`, `cursor` and `limit` pass to the market. */
    async list(url: URL): Promise<PackListView> {
      const m = await market(url.searchParams.get("market"));
      const q = new URLSearchParams();
      for (const k of ["q", "category", "tag", "cursor"]) {
        const v = url.searchParams.get(k);
        if (v) q.set(k, v.slice(0, TEXT_MAX));
      }
      const limit = Number(url.searchParams.get("limit") ?? LIST_LIMIT_DEFAULT);
      if (!Number.isInteger(limit) || limit < 1 || limit > LIST_LIMIT_MAX) throw new CliError(`limit: expected 1 to ${LIST_LIMIT_MAX}`);
      q.set("limit", String(limit));
      const page = await packGet(m, `/v1/packs?${q}`, parsePackList, deps);
      const divisions = (await loadConfig()).divisions?.list ?? [];
      const items: PackCard[] = page.items.map((p) => {
        const d = divisions.find((x) => x.pack?.ref === marketRef(m, p.id));
        return { ...p, installed: d ? { divisionId: d.id, version: d.pack!.version } : null };
      });
      return { market: head(m), items, nextCursor: page.nextCursor };
    },

    /** One pack with its roster; each member carries the pool agent already hired from the same ref, or the name a hire would use. */
    async detail(url: URL, id: string): Promise<PackDetailView> {
      const m = await market(url.searchParams.get("market"));
      const { memberList, ...pack } = await packGet(m, `/v1/packs/${id}`, parsePackDetail, deps);
      const config = await loadConfig();
      const installs = marketInstalls(config, [m]);
      const members = memberList.map((mem) => {
        const hit = installs.find((i) => i.id === mem.id);
        return { ...mem, installed: hit ? { name: hit.name, version: hit.version, update: false } : null, localName: hit?.name ?? localName(config, marketRef(m, mem.id), mem.id) };
      });
      const divisions = (config.divisions?.list ?? []).filter((d) => d.pack?.ref === marketRef(m, id)).map((d) => ({ id: d.id, version: d.pack!.version }));
      return { market: head(m), pack, members, divisions };
    },
  };
}

// Pack purpose and rules are shown as-is: the market already scans them at publish, so the client runs no scan of its own.
const planView = (p: PackHirePlan): PackHirePlanView => ({
  market: head(p.market),
  pack: { id: p.id, version: p.version, ...p.pack.division },
  divisionId: p.divisionId,
  warnings: p.warnings,
  members: p.members.map((m) => ({
    id: m.id, pinned: m.pinned, version: m.version, action: m.action, name: m.name, note: m.note, tier: m.mapped.tier, description: m.mapped.description,
    tools: m.mapped.tools ? m.mapped.tools.map(toolRisk) : null, dropped: m.mapped.dropped, droppedTools: m.mapped.droppedTools,
  })),
});

/** Hire a whole pack in one write; names are chosen again under the lock. `dryRun` answers `{preview}` and writes nothing. */
export async function hireDivision({ body, ifMatch, caller, deps }: WriteCtx): Promise<Response> {
  const dry = flag(body.dryRun, "dryRun");
  if (!dry && ifMatch === null) return noEtag();
  const m = await market(str(body.market, "market") ?? null);
  const plan = await planPackHire(m, need(body.id, "id"), { version: str(body.version, "version"), divisionId: str(body.divisionId, "divisionId") }, deps);
  if (dry) return Response.json({ preview: planView(plan) });
  const { build, done } = packHireBuild(plan);
  const { applied, etag } = await applyConfig(build, { expectedEtag: ifMatch!, caller });
  const result: PackHireResult = { divisionId: done.divisionId, hired: done.hired, reused: done.reused, warning: done.warning ?? null, warnings: done.warnings, applied, etag };
  return Response.json(result, { status: CREATED });
}

/** Delete a division; `fireHired` also fires the agents its pack hired that nothing else uses and nobody edited. */
export async function removeDivision({ body, ifMatch, caller }: WriteCtx): Promise<Response> {
  if (ifMatch === null) return noEtag();
  const divisionId = need(body.divisionId, "divisionId");
  const { build, done } = packRemoveBuild(divisionId, flag(body.fireHired, "fireHired"));
  const { applied, etag } = await applyConfig(build, { expectedEtag: ifMatch, caller });
  const result: PackRemoveResult = { divisionId, fired: done.fired, kept: done.kept, applied, etag };
  return Response.json(result);
}
