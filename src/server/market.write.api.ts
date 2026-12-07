import { CliError } from "../cli.error.ts";
import { applyConfig } from "../config/config.apply.ts";
import { loadConfig } from "../config/config.store.ts";
import type { Caller } from "../control/control.caller.ts";
import { marketRefreshTick } from "../host/market.refresh.tick.ts";
import { addMarketEntry, removeMarketEntry } from "../market/market.config.ts";
import { marketFireBuild } from "../market/market.fire.ts";
import { marketHireBuild, planHire } from "../market/market.hire.ts";
import type { MarketDeps } from "../market/market.types.ts";
import { marketUpdateBuild, planUpdate, UPDATE_ACTIONS, type UpdateAction } from "../market/market.update.ts";
import { compareVersions } from "../update/update.service.ts";
import { candidateOf } from "./market.candidate.api.ts";
import { pickMarket } from "./market.read.api.ts";

// The write handlers of /api/market/*. Hire, update and fire need `If-Match` (the config etag, as for the agents page): they
// change the pool. Adding or removing a market only changes the list of markets and needs no etag.

export type Body = Record<string, unknown>;
/** What a handler needs from the request (the guard and the Host check are done). */
export interface WriteCtx { body: Body; ifMatch: string | null; caller: Caller | undefined; deps: MarketDeps; param: string | undefined }

const CREATED = 201;
const NO_ETAG = 428;

export const str = (v: unknown, field: string): string | undefined => {
  if (v !== undefined && typeof v !== "string") throw new CliError(`${field} must be a string`);
  return v;
};
export const need = (v: unknown, field: string): string => {
  const s = str(v, field);
  if (!s) throw new CliError(`${field}: required`);
  return s;
};
export const flag = (v: unknown, field: string): boolean => {
  if (v !== undefined && typeof v !== "boolean") throw new CliError(`${field} must be true or false`);
  return v === true;
};
export const noEtag = () => Response.json({ error: "If-Match header is required" }, { status: NO_ETAG });

export async function addMarket({ body, deps }: WriteCtx): Promise<Response> {
  const dry = flag(body.dryRun, "dryRun");
  const { inspected: c, view: candidate } = await candidateOf(need(body.url, "url"), deps, dry);
  if (dry) return Response.json({ candidate });
  // Trust on first use: the owner confirms the key they were shown; a key that changed since then is refused.
  if (body.fingerprint !== candidate.fingerprint) throw new CliError("fingerprint: confirm the key fingerprint shown for this market", 1, "conflict");
  await addMarketEntry(c.entry);
  return Response.json({ market: candidate }, { status: CREATED });
}

export async function removeMarket({ param }: WriteCtx): Promise<Response> {
  const hit = await removeMarketEntry(param!);
  return Response.json({ removed: hit.name });
}

export async function hire({ body, ifMatch, caller, deps }: WriteCtx): Promise<Response> {
  const dry = flag(body.dryRun, "dryRun");
  if (!dry && ifMatch === null) return noEtag();
  const market = pickMarket((await loadConfig()).markets ?? [], str(body.market, "market") ?? null);
  const name = str(body.name, "name");
  const plan = await planHire(market, need(body.id, "id"), { version: str(body.version, "version"), as: name }, deps);
  if (dry) return Response.json({ preview: plan.preview });
  const { build, done } = marketHireBuild(plan, name, body.divisions, flag(body.acceptCode, "acceptCode"), caller);
  const { applied, etag } = await applyConfig(build, { expectedEtag: ifMatch!, caller });
  return Response.json({ name: done.name, applied, etag, dropped: done.mapped!.dropped, dropped_tools: done.mapped!.droppedTools }, { status: CREATED });
}

export async function update({ body, ifMatch, caller, deps }: WriteCtx): Promise<Response> {
  const dry = flag(body.dryRun, "dryRun");
  if (!dry && ifMatch === null) return noEtag();
  const action = str(body.action, "action") as UpdateAction | undefined;
  if (action !== undefined && !UPDATE_ACTIONS.includes(action)) throw new CliError(`action must be one of ${UPDATE_ACTIONS.join(", ")}`);
  const plan = await planUpdate(need(body.name, "name"), str(body.version, "version"), deps, { allowDowngrade: flag(body.allowDowngrade, "allowDowngrade") });
  const downgrade = compareVersions(plan.preview.to, plan.install.version) < 0;
  if (dry) return Response.json({ preview: plan.preview, downgrade });
  const { build, done } = marketUpdateBuild(plan, action, flag(body.acceptNewTools, "acceptNewTools"), flag(body.acceptCodeChange, "acceptCodeChange"), caller);
  const { applied, etag } = await applyConfig(build, { expectedEtag: ifMatch!, caller });
  return Response.json({ name: plan.install.name, version: plan.preview.to, applied, etag, backed_up: done.backup !== undefined, skill_backed_up: done.bundleBackup !== undefined, skill_backup: done.bundleBackup });
}

export async function fire({ body, ifMatch, caller }: WriteCtx): Promise<Response> {
  if (ifMatch === null) return noEtag();
  const name = need(body.name, "name");
  const { build, done } = marketFireBuild(name, flag(body.force, "force"));
  const { applied, etag } = await applyConfig(build, { expectedEtag: ifMatch, caller });
  return Response.json({ name, applied, etag, backed_up: done.backup !== undefined, skill_backed_up: done.bundleBackup !== undefined });
}

/** On-demand refresh of one market (`market`) or all: the same pass the host runs every 6 hours. */
export async function refresh({ body, deps }: WriteCtx): Promise<Response> {
  const wanted = str(body.market, "market");
  const only = wanted === undefined ? undefined : pickMarket((await loadConfig()).markets ?? [], wanted);
  return Response.json({ results: await marketRefreshTick({ log: (l) => console.warn(l), market: deps, only }) });
}
