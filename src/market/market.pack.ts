import { type HiredMapping, mapUpstream, originOf } from "../agents/agents.hire.ts";
import { CliError } from "../cli.error.ts";
import { assertDivisionId, DEFAULT_DIVISION_ID } from "../config/config.divisions.ts";
import type { ConfigBuild } from "../config/config.apply.ts";
import { type Config, loadConfig } from "../config/config.store.ts";
import { addDivision } from "../divisions/divisions.service.ts";
import { addHiredRole } from "../roles/roles.service.ts";
import { assertAgentId, asCliError } from "./market.error.ts";
import { type VerifiedVersion, fetchVerifiedVersion, loadWellKnown } from "./market.client.ts";
import { marketGetJson } from "./market.fetch.ts";
import { localName } from "./market.hire.ts";
import { marketRef } from "./market.installed.ts";
import { resolveKey } from "./market.verify.ts";
import { parsePackDetail, parseSignedPackManifest } from "./contract/contract.pack.validate.ts";
import { type SignedPackManifest, verifyPackSignature } from "./contract/contract.pack.ts";
import { parseRosterField, resolveRoster, type RosterEntry } from "./market.roster.ts";
import { MarketError, type MarketDeps, type MarketEntry } from "./market.types.ts";

/** One member of a pack hire: a new agent (`hire`) or one the pool already has from the same market ref (`reuse`, its version kept). */
export interface PackMemberPlan {
  id: string;
  /** Version the pack pins. */
  pinned: string;
  /** Version that ends up in the pool: the pinned one for a hire, the installed one for a reuse. */
  version: string;
  action: "hire" | "reuse";
  /** Local agent name. */
  name: string;
  /** "reuse vX (pack pins vY)" when the versions differ. */
  note: string | null;
  verified: VerifiedVersion;
  mapped: HiredMapping;
}

export interface PackHirePlan {
  market: MarketEntry;
  id: string;
  version: string;
  ref: string;
  pack: SignedPackManifest & { roster?: RosterEntry[] };
  /** Roster members this claude-manager could not match (missing or older bundled agent); the hire goes on without them. */
  warnings: string[];
  divisionId: string;
  members: PackMemberPlan[];
  now: Date;
}

/** True when a market answered HTTP 404 for a pack route. */
export const is404 = (err: unknown) => err instanceof MarketError && err.code === "status" && err.status === 404;

/** A 404 on a pack route: "no divisions yet" when the market has no `/v1/packs` at all, else the pack itself is unknown. */
async function notFound(market: MarketEntry, what: string, deps: MarketDeps): Promise<CliError> {
  const offers = await marketGetJson(market.url, "/v1/packs?limit=1", "list", { deps }).then(() => true, (e) => !is404(e));
  return new CliError(offers ? `${market.name} lists no ${what}` : NO_PACKS(market), 1, "not_found");
}
export const NO_PACKS = (market: Pick<MarketEntry, "name">) => `This market doesn't offer divisions yet (${market.name})`;

/** The signed pack manifest of `id`@`version` (newest when omitted), checked against the market's key; any failure throws and nothing is written. */
export async function fetchVerifiedPack(market: MarketEntry, id: string, version: string | undefined, deps: MarketDeps = {}): Promise<PackHirePlan["pack"]> {
  assertAgentId(id);
  const host = new URL(market.url).host;
  try {
    const v = version ?? parsePackDetail((await marketGetJson(market.url, `/v1/packs/${id}`, "list", { deps })).json).latestVersion;
    const path = `/v1/packs/${id}/versions/${encodeURIComponent(v)}`;
    const raw = (await marketGetJson(market.url, path, "manifest", { deps })).json;
    // `roster` is not in the signed bytes (agent-market's contract); it can only name agents this machine already has.
    const roster = parseRosterField((raw as { roster?: unknown } | null)?.roster, `${host}${path}`);
    const pack = { ...parseSignedPackManifest(raw), ...(roster ? { roster } : {}) };
    if (pack.id !== id || pack.version !== v) throw new MarketError("id-mismatch", `${host}${path}: the manifest is for ${pack.id}@${pack.version}`);
    const key = await resolveKey(market, await loadWellKnown(market, deps), pack.keyId);
    if (!(await verifyPackSignature(pack, key))) throw new MarketError("bad-signature", `${host}: ${id}@${v}: pack signature is not valid`);
    return pack;
  } catch (err) {
    throw is404(err) ? await notFound(market, `division ${id}${version ? `@${version}` : ""}`, deps) : asCliError(err);
  }
}

const DIVISION_ID_MAX = 31;

/** Division id for a pack: the slug (cut to the id limit), then slug-2, slug-3 ... until free; a slug that can never be an id (digit first) is a clear error. */
export function freeDivisionId(config: Config, packId: string): string {
  const slug = packId.split("/")[1]!;
  const taken = new Set((config.divisions?.list ?? []).map((d) => d.id));
  taken.add(DEFAULT_DIVISION_ID);
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : `-${n}`;
    const id = `${slug.slice(0, DIVISION_ID_MAX - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (!taken.has(id)) {
      assertDivisionId(id);
      return id;
    }
  }
}

/** Resolves every member against `config`: reuse an agent already hired from the same ref, else hire it under a free local name. Pure. */
export function hireMembers(config: Config, plan: Pick<PackHirePlan, "market" | "members" | "now">): { config: Config; members: PackMemberPlan[] } {
  const members: PackMemberPlan[] = [];
  let next = config;
  for (const m of plan.members) {
    const ref = marketRef(plan.market, m.id);
    const have = Object.entries(next.customRoles).find(([, r]) => r.origin?.ref === ref && r.origin.source === "market");
    // v1: a pack never installs code; a bundled member must be hired on its own (consent) and the pack may then reuse that exact version.
    if (m.verified.files.length && have?.[1].origin?.version !== m.pinned)
      throw new CliError(`${m.id} includes code; hire it on its own with --accept-code first.`, 1, "conflict");
    if (have) {
      const version = have[1].origin!.version ?? m.pinned;
      members.push({ ...m, action: "reuse", name: have[0], version, note: version === m.pinned ? null : `reuse v${version} (pack pins v${m.pinned})` });
      continue;
    }
    const name = localName(next, ref, m.id);
    const { text, manifest } = m.verified;
    next = addHiredRole(next, name, m.mapped, { ...originOf({ source: "market", ref, version: m.pinned }, text, plan.now), upstreamSha256: manifest.sha256 });
    members.push({ ...m, action: "hire", name, version: m.pinned, note: null });
  }
  return { config: next, members };
}

/**
 * Fetches and verifies the pack and every member (pinned version, sha256 equal to the pack's, not revoked); nothing is written.
 * `divisionId` defaults to the pack slug (or slug-2 ...); an explicit one that is taken is a 409 that names a free id.
 */
export async function planPackHire(market: MarketEntry, id: string, o: { version?: string; divisionId?: string } = {}, deps: MarketDeps = {}): Promise<PackHirePlan> {
  if (o.divisionId) assertDivisionId(o.divisionId);
  const pack = await fetchVerifiedPack(market, id, o.version, deps);
  const members: PackMemberPlan[] = [];
  for (const m of pack.members) {
    try {
      const verified = await fetchVerifiedVersion(market, m.id, m.version, deps);
      if (verified.manifest.sha256 !== m.sha256) throw new MarketError("sha256", `${m.id}@${m.version}: the market's file differs from the one the pack pins`);
      members.push({ id: m.id, pinned: m.version, version: m.version, action: "hire", name: "", note: null, verified, mapped: mapUpstream(verified.text) });
    } catch (err) {
      if (!(err instanceof MarketError)) throw err;
      throw asCliError(new MarketError(err.code, `division ${pack.id}@${pack.version}: ${err.message}`, { cause: err }));
    }
  }
  const config = await loadConfig();
  const free = freeDivisionId(config, pack.id);
  if (o.divisionId && (config.divisions?.list ?? []).some((d) => d.id === o.divisionId))
    throw new CliError(`division "${o.divisionId}" already exists; try "${free}"`, 1, "conflict");
  const plan: PackHirePlan = { market, id, version: pack.version, ref: marketRef(market, id), pack, divisionId: o.divisionId ?? free, members, warnings: [], now: deps.now?.() ?? new Date() };
  const hired = hireMembers(config, plan);
  const planned = { ...plan, members: hired.members, warnings: rosterOf(hired.config, plan, hired.members).warnings };
  packHireBuild(planned).build(config, undefined as never); // dry apply: the errors of the real hire (manager, names, roster) surface now; the result is dropped
  return planned;
}

/** The division's local team: the pack's roster when it has one (packaged agents by what they were hired as), else the members only. */
function rosterOf(config: Config, plan: Pick<PackHirePlan, "pack">, members: PackMemberPlan[]): { names: string[]; warnings: string[] } {
  if (!plan.pack.roster) return { names: members.map((m) => m.name), warnings: [] };
  return resolveRoster(config, plan.pack.roster, new Map(members.map((m) => [m.id, m.name])));
}

/** Config transform of a pack hire: new members, then the division with `pack` provenance, all in one write (applyConfig rolls back on failure). */
export function packHireBuild(plan: PackHirePlan, divisionId = plan.divisionId): { build: ConfigBuild; done: { divisionId: string; hired: string[]; reused: string[]; warning?: string; warnings: string[] } } {
  const done: { divisionId: string; hired: string[]; reused: string[]; warning?: string; warnings: string[] } = { divisionId, hired: [], reused: [], warnings: [] };
  const build: ConfigBuild = (config) => {
    const { config: withAgents, members } = hireMembers(config, plan);
    done.hired = members.filter((m) => m.action === "hire").map((m) => m.name);
    done.reused = members.filter((m) => m.action === "reuse").map((m) => m.name);
    const { division } = plan.pack;
    const team = rosterOf(withAgents, plan, members);
    done.warnings = team.warnings;
    const added = addDivision(withAgents, {
      id: divisionId, name: division.name, purpose: division.purpose, rules: division.rules || undefined,
      roster: team.names,
      pack: { ref: plan.ref, version: plan.version, hiredAt: plan.now.toISOString(), hired: done.hired, ...(team.warnings.length ? { warnings: team.warnings } : {}) },
    });
    done.warning = added.warning;
    return added.config;
  };
  return { build, done };
}
