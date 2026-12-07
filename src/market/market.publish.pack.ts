import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { sha256 } from "../storage/json.file.ts";
import { requireMarketToken, type MarketCredential } from "./market.credentials.ts";
import { asPublishError, marketAuthed, MarketApiError } from "./market.post.ts";
import { DEFAULT_CATEGORY, notIncludedReason, renderAgentDraft } from "./market.publish.render.ts";
import { describeRefusals, refuses, scrubAll, type MachineNames, type ScrubFinding } from "./market.publish.scrub.ts";
import { agentIdOf, assertUploadable, previewDraft, readRemoteAgent, reviewStatus, uploadPreview, type AgentPreview, type PublishOptions } from "./market.publish.ts";
import { findPublished, isUnchanged, nextVersion, savePublished } from "./market.published.ts";
import { buildRoster, type RosterEntry } from "./market.roster.ts";
import type { MarketDeps, MarketEntry } from "./market.types.ts";

// Publishing a division as a pack: plan the roster (own custom agents go up; presets and Claude Code built-ins are only
// named in `roster`, so a hire gets the whole team; hired agents are left out), lint every member first (any failure uploads nothing), publish members one by one saving each
// link, stop with "waiting for review" while the market queues any, and post the pack last. Nothing is rolled back: a
// rerun resumes where the last one stopped (a rate limit, a review, a network failure).

export interface PackPublishOptions extends Pick<PublishOptions, "major" | "changelog" | "link" | "license"> {
  slug?: string;
  category?: string;
  tags?: string[];
}

export type PackAction = "create" | "update" | "unchanged";

export interface PackPreview {
  market: string;
  divisionId: string;
  slug: string;
  id: string | null;
  action: PackAction;
  version: string;
  name: string;
  purpose: string;
  rules: string;
  /** Members that go up, in roster order, each with its own dry run. */
  members: AgentPreview[];
  /** The whole team in division order, each tagged packaged / bundled / claude-code (sent as `roster`). */
  roster: RosterEntry[];
  /** Members that cannot be listed at all (hired from a market, or not in the pool). */
  notIncluded: { name: string; reason: string }[];
  /** Things the owner should know (a custom manager is not carried). */
  warnings: string[];
  scrub: ScrubFinding[];
  ok: boolean;
  previewSha: string;
}

export type PackPublishResult =
  | { outcome: "published"; id: string; version: string; members: string[] }
  | { outcome: "unchanged"; id: string; version: string }
  /** Members the market queued for review; rerun once a moderator approved them. */
  | { outcome: "pending"; waiting: string[] }
  | { outcome: "rate_limited"; retryAfterSec: number | null; published: string[] }
  | { outcome: "slug_taken"; member: string; slug: string };

/** agent-market pack limits (contract.pack.ts). */
export const PACK_MEMBERS_MAX = 15;
const PACK_SLUG_MAX = 64;

/** sha256 of what a pack version is made of: the division text, the listing options, each member's exact file and the team's names. */
const packSha = (p: Pick<PackPreview, "name" | "purpose" | "rules" | "members" | "roster">, opts: PackPublishOptions): string =>
  sha256(JSON.stringify({ name: p.name, purpose: p.purpose, rules: p.rules, category: opts.category ?? null, tags: opts.tags ?? null, members: p.members.map((m) => [m.local, m.agentMd]), roster: p.roster.map((r) => [r.name, r.source]) }));

/** Packaged bots with the listing and version they are published at now (none yet on a first dry run). */
const packagedOf = (market: string, locals: string[]): Map<string, { id: string; version: string } | undefined> =>
  new Map(locals.map((l) => {
    const link = findPublished(market, "agent", l);
    return [l, link && link.version !== "0.0.0" ? { id: link.id, version: link.version } : undefined];
  }));

/** The dry run of publishing division `divisionId` as a pack. */
export async function previewPackPublish(market: MarketEntry, divisionId: string, opts: PackPublishOptions = {}, deps: MarketDeps = {}, who?: MachineNames): Promise<PackPreview> {
  const config = await loadConfig();
  const division = config.divisions?.list.find((d) => d.id === divisionId);
  if (!division) throw new CliError(`no division "${divisionId}"`, 1, "not_found");
  if (division.pack) throw new CliError(`division "${divisionId}" was hired from a market pack (${division.pack.ref}); publishing other authors' divisions is not supported`, 1, "invalid", "not-publishable");
  const slug = opts.slug ?? division.id;
  if (slug.length > PACK_SLUG_MAX) throw new CliError(`slug: at most ${PACK_SLUG_MAX} characters`);
  const members: AgentPreview[] = [];
  for (const name of division.roster) {
    if (!notIncludedReason(config, name)) members.push(await previewDraft(market, renderAgentDraft(config, name, { license: opts.license }), { major: opts.major, changelog: opts.changelog, link: opts.link }, deps, who));
  }
  const { roster, unlisted: notIncluded } = buildRoster(config, division.roster, packagedOf(market.url, members.map((m) => m.local)));
  if (!members.length) throw new CliError(`division "${divisionId}" has none of your own agents to publish`, 1, "invalid", "no-members");
  if (members.length > PACK_MEMBERS_MAX) throw new CliError(`division "${divisionId}": a pack holds at most ${PACK_MEMBERS_MAX} agents (has ${members.length})`);
  const warnings = division.manager !== "manager" ? [`the custom manager "${division.manager}" is not carried; the pack uses the standard manager`] : [];
  const rules = division.rules ?? "";
  const scrub = scrubAll({ "division.name": division.name, "division.purpose": division.purpose, "division.rules": rules, "pack.category": opts.category ?? "", "pack.tags": (opts.tags ?? []).join(", ") }, who);
  const link = findPublished(market.url, "pack", divisionId);
  const unchanged = isUnchanged(link, packSha({ name: division.name, purpose: division.purpose, rules, members, roster }, opts));
  const action: PackAction = !link ? "create" : unchanged ? "unchanged" : "update";
  const version = unchanged ? link!.version : nextVersion(link, { members: members.map((m) => m.local) }, opts.major);
  const payload = { market: market.url, divisionId, slug, id: link?.id ?? null, action, version, name: division.name, purpose: division.purpose, rules };
  const previewSha = sha256(JSON.stringify({ ...payload, members: members.map((m) => m.previewSha), roster, category: opts.category ?? null, tags: opts.tags ?? null }));
  return { ...payload, members, roster, notIncluded, warnings, scrub, ok: !refuses(scrub) && members.every((m) => m.ok), previewSha };
}

/** Lints the whole division before anything goes up; one failure anywhere throws with every reason. */
function assertPackUploadable(p: PackPreview): void {
  const problems: string[] = [];
  if (refuses(p.scrub)) problems.push(`division: remove before publishing: ${describeRefusals(p.scrub)}`);
  for (const m of p.members) {
    try {
      assertUploadable(m);
    } catch (err) {
      problems.push((err as Error).message);
    }
  }
  if (problems.length) throw new CliError(`nothing was uploaded: ${problems.join(" | ")}`, 1, "invalid", "lint-refused");
}

/** True when a member already uploaded is still queued for review; refreshes its link from the market. A rejection throws. */
async function stillInReview(market: MarketEntry, cred: MarketCredential, m: AgentPreview, deps: MarketDeps): Promise<boolean> {
  const link = findPublished(market.url, "agent", m.local);
  if (link?.status !== "review") return false;
  const remote = await readRemoteAgent(market, cred.token, link.id, deps);
  if (!remote) throw new CliError(`${m.local}: ${link.id} is no longer on ${market.name}`, 1, "conflict");
  if (remote.review === "rejected") throw new CliError(`${m.local}: ${link.id}@${remote.latestVersion} was rejected in review; change it and publish again`, 1, "conflict", "review-rejected");
  const status = reviewStatus(remote);
  if (status !== "review") await savePublished({ ...link, status, at: (deps.now?.() ?? new Date()).toISOString() });
  return status === "review";
}

const rateLimited = (err: unknown, published: string[]): PackPublishResult | null =>
  err instanceof MarketApiError && err.status === 429 ? { outcome: "rate_limited", retryAfterSec: err.retryAfterSec ?? null, published } : null;

/** Publishes the members, then the pack; returns where it stopped. Called after the previewSha check. */
async function uploadPack(market: MarketEntry, cred: MarketCredential, p: PackPreview, opts: PackPublishOptions, deps: MarketDeps): Promise<PackPublishResult> {
  const published: string[] = [];
  const waiting: string[] = [];
  for (const m of p.members) {
    try {
      const r = await uploadPreview(market, cred, m, deps);
      if (r.outcome === "slug_taken") return { outcome: "slug_taken", member: m.local, slug: r.slug };
      if (r.outcome === "published") published.push(m.local);
      if ((r.outcome === "published" && r.status === "review") || (r.outcome === "unchanged" && (await stillInReview(market, cred, m, deps)))) waiting.push(m.local);
    } catch (err) {
      const limited = rateLimited(err, published);
      if (limited) return limited;
      throw asPublishError(err, `publish ${m.local} to ${market.name}`);
    }
  }
  if (waiting.length) return { outcome: "pending", waiting };
  const pins = p.members.map((m) => {
    const link = findPublished(market.url, "agent", m.local);
    if (!link || link.version === "0.0.0") throw new CliError(`${m.local}: no published version to pin`, 1, "conflict");
    return { id: link.id, version: link.version };
  });
  const pinOf = new Map(p.members.map((m, i) => [m.local, pins[i]!]));
  const roster = p.roster.map((e): RosterEntry => (e.source === "packaged" ? { name: e.name, source: e.source, listingId: pinOf.get(e.name)!.id, version: pinOf.get(e.name)!.version } : e));
  const body = { slug: p.slug, version: p.version, name: p.name, purpose: p.purpose, rules: p.rules, changelog: opts.changelog ?? "", members: pins, roster,
    ...(p.action === "create" || opts.category ? { category: opts.category ?? DEFAULT_CATEGORY } : {}), ...(opts.tags ? { tags: opts.tags } : {}) };
  try {
    const { json } = await marketAuthed(market.url, "/v1/packs", { token: cred.token, body, deps });
    const id = agentIdOf((json as { id?: unknown } | undefined)?.id);
    await savePublished({ kind: "pack", market: market.url, local: p.divisionId, id, version: p.version, sha256: packSha(p, opts), status: "listed", members: p.members.map((m) => m.local), at: (deps.now?.() ?? new Date()).toISOString() });
    return { outcome: "published", id, version: p.version, members: published };
  } catch (err) {
    const limited = rateLimited(err, published);
    if (limited) return limited;
    throw asPublishError(err, `publish division ${p.divisionId} to ${market.name}`);
  }
}

/**
 * Publishes division `divisionId` after the owner confirmed the dry run whose `previewSha` they saw; a change since is a 409.
 * A rerun resumes: members already up are unchanged, members in review are checked again, and the pack goes last.
 */
export async function publishDivision(market: MarketEntry, divisionId: string, opts: PackPublishOptions & { previewSha: string }, deps: MarketDeps = {}): Promise<PackPublishResult> {
  const cred = requireMarketToken(market);
  const p = await previewPackPublish(market, divisionId, opts, deps);
  if (p.previewSha !== opts.previewSha) throw new CliError(`division ${divisionId}: changed since the dry run; review it again`, 1, "conflict", "preview-changed");
  assertPackUploadable(p);
  if (p.action === "unchanged" && p.id) return { outcome: "unchanged", id: p.id, version: p.version };
  return uploadPack(market, cred, p, opts, deps);
}
