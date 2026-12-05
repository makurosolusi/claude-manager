import { CliError } from "../cli.error.ts";
import { loadConfig, type Config } from "../config/config.store.ts";
import { sha256 } from "../storage/json.file.ts";
import { readMarketCredential, requireMarketToken, type MarketCredential } from "./market.credentials.ts";
import { assertAgentId } from "./market.error.ts";
import { isApiCode, marketAuthed, MarketApiError } from "./market.post.ts";
import { describeRefusals, refuses, scrubAll, type MachineNames, type ScrubFinding } from "./market.publish.scrub.ts";
import { renderAgentDraft, type AgentDraft, type Listing, type ListingInput } from "./market.publish.render.ts";
import { bumpVersion, findPublished, isUnchanged, nextVersion, savePublished, uploadSha, type PublishedLink } from "./market.published.ts";
import { MarketError, type MarketDeps, type MarketEntry } from "./market.types.ts";

// Publishing one local agent: lint -> dry run (exact payload, scrub, market lint) -> the owner confirms the previewSha
// -> create the listing or reuse the link -> post the version -> save the link. Nothing is uploaded on a dry run.

export interface PublishOptions extends ListingInput {
  /** Ask for a major version instead of the rule's minor or patch. */
  major?: boolean;
  changelog?: string;
  /** On `slug_taken`: link to the owner's existing agent of that slug and publish onto it. */
  link?: boolean;
}

export interface LintView {
  ok: boolean;
  error: { code: string; message: string; field?: string; line?: number } | null;
  issues: { code: string; message: string; field?: string; line?: number }[];
  reviewReasons: string[];
  quality: number | null;
}

export type AgentAction = "create" | "update" | "unchanged";

/** The dry run: exactly what would be uploaded and every reason it would be refused. Holds no token. */
export interface AgentPreview {
  market: string;
  local: string;
  slug: string;
  /** "author/slug" when linked already. */
  id: string | null;
  action: AgentAction;
  version: string;
  agentMd: string;
  listing: Listing;
  changelog: string;
  /** The market's lint; null when no token is saved (the market lints only for a signed-in author). */
  lint: LintView | null;
  scrub: ScrubFinding[];
  /** False when the scrub or the lint refuses. */
  ok: boolean;
  previewSha: string;
  tools: string[];
  tier: string;
}

export type AgentPublishResult =
  | { outcome: "published"; id: string; version: string; status: "listed" | "review"; warnings: string[] }
  | { outcome: "unchanged"; id: string; version: string }
  /** The owner already has an agent of this slug: publish again with `link` to update it. */
  | { outcome: "slug_taken"; slug: string; id: string | null };

/** The owner's agent as the market holds it (GET /v1/me/agents/{id}); null when it has no version yet. */
export interface RemoteAgent { latestVersion: string; agentMd: string; review: string | null; status: string }

/** A market refusal as a CliError the API and CLI can show; `code` lets a UI act on it. Anything else passes through. */
export function asPublishError(err: unknown, what: string): unknown {
  if (!(err instanceof MarketError)) return err;
  const msg = `${what}: ${err.message}`;
  if (!(err instanceof MarketApiError)) return new CliError(msg, 1, err.code === "bad-url" ? "invalid" : "conflict");
  if (err.status === 401 || err.status === 403) return new CliError(`${msg} (check the publish token)`, 1, "invalid", "token-refused");
  if (err.status === 429) return new CliError(`${msg}${err.retryAfterSec ? `; try again in ${err.retryAfterSec}s` : ""}`, 1, "conflict", "rate-limited");
  return new CliError(msg, 1, err.status === 400 ? "invalid" : err.status === 404 ? "not_found" : "conflict", err.apiCode);
}

/** The market's lint of `agentMd` (POST /v1/publish/lint: no rate limit, nothing stored). */
export async function lintRemote(market: MarketEntry, token: string, agentMd: string, license: string, deps: MarketDeps = {}): Promise<LintView> {
  const { json } = await marketAuthed(market.url, "/v1/publish/lint", { token, body: { agentMd, meta: { license } }, deps });
  const o = (json ?? {}) as Partial<LintView>;
  return { ok: o.ok === true, error: o.error ?? null, issues: Array.isArray(o.issues) ? o.issues : [], reviewReasons: Array.isArray(o.reviewReasons) ? o.reviewReasons : [], quality: typeof o.quality === "number" ? o.quality : null };
}

/** Reads the owner's own agent back, review state included; null on 404 (no such agent, or no version yet). */
export async function readRemoteAgent(market: MarketEntry, token: string, id: string, deps: MarketDeps = {}): Promise<RemoteAgent | null> {
  assertAgentId(id);
  try {
    const { json } = await marketAuthed(market.url, `/v1/me/agents/${id}`, { token, deps });
    const o = json as { agent?: { latestVersion?: unknown }; agentMd?: unknown; review?: unknown; status?: unknown };
    const v = o?.agent?.latestVersion;
    if (typeof v !== "string" || typeof o.agentMd !== "string") throw new MarketError("bad-response", `${new URL(market.url).host}/v1/me/agents/${id}: no version or agentMd`);
    return { latestVersion: v, agentMd: o.agentMd, review: typeof o.review === "string" ? o.review : null, status: typeof o.status === "string" ? o.status : "" };
  } catch (err) {
    if (err instanceof MarketApiError && err.status === 404) return null;
    throw err;
  }
}

/** The account handle of the saved token: stored with it, else read from /v1/me. */
async function handleOf(market: MarketEntry, cred: MarketCredential, deps: MarketDeps): Promise<string> {
  if (cred.handle) return cred.handle;
  const handle = ((await marketAuthed(market.url, "/v1/me", { token: cred.token, deps })).json as { handle?: unknown } | undefined)?.handle;
  if (typeof handle !== "string" || !handle) throw new CliError(`${market.name}: /v1/me returned no handle`, 1, "conflict");
  return handle;
}

/** Builds the dry run of `draft` against the saved link: action, version, scrub and (with a token) the market's lint. */
export async function previewDraft(market: MarketEntry, draft: AgentDraft, opts: PublishOptions = {}, deps: MarketDeps = {}, who?: MachineNames): Promise<AgentPreview> {
  const link = findPublished(market.url, "agent", draft.local);
  const unchanged = isUnchanged(link, uploadSha(draft.agentMd));
  const action: AgentAction = !link ? "create" : unchanged ? "unchanged" : "update";
  const version = unchanged ? link!.version : nextVersion(link, { tools: draft.tools, tier: draft.tier }, opts.major);
  const changelog = (opts.changelog ?? (action === "create" ? "First release" : "")).slice(0, 2000);
  const scrub = scrubAll({ "agent.md": draft.agentMd, "listing.title": draft.listing.title, "listing.summary": draft.listing.summary, changelog }, who);
  const token = readMarketCredential(market.url)?.token;
  const lint = token && action !== "unchanged" ? await lintRemote(market, token, draft.agentMd, draft.listing.license, deps).catch((e) => { throw asPublishError(e, `lint ${draft.local}`); }) : null;
  const id = link?.id ?? null;
  const payload = { market: market.url, local: draft.local, slug: draft.slug, id, action, version, agentMd: draft.agentMd, listing: draft.listing, changelog };
  return { ...payload, lint, scrub, ok: !refuses(scrub) && lint?.ok !== false, previewSha: sha256(JSON.stringify(payload)), tools: draft.tools, tier: draft.tier };
}

/** The dry run of publishing the local agent `local` to `market`. */
export async function previewAgentPublish(market: MarketEntry, local: string, opts: PublishOptions = {}, deps: MarketDeps = {}, config?: Config): Promise<AgentPreview> {
  return previewDraft(market, renderAgentDraft(config ?? (await loadConfig()), local, opts), opts, deps);
}

/** Throws when the preview may not be uploaded: a scrub refusal, a lint failure, or no lint at all (no token). */
export function assertUploadable(p: AgentPreview): void {
  if (refuses(p.scrub)) throw new CliError(`${p.local}: remove before publishing: ${describeRefusals(p.scrub)}`, 1, "invalid", "scrub-refused");
  if (p.action !== "unchanged" && !p.lint) throw new CliError(`${p.local}: the market lint did not run (no publish token)`, 1, "invalid", "no-token");
  if (p.lint && !p.lint.ok) {
    const issues = [p.lint.error, ...p.lint.issues].filter(Boolean).map((i) => `${i!.code}: ${i!.message}`);
    throw new CliError(`${p.local}: the market lint refused it: ${[...new Set(issues)].join("; ")}`, 1, "invalid", "lint-refused");
  }
}

/** "review" while a moderator has not approved the newest version. */
export const reviewStatus = (r: RemoteAgent): PublishedLink["status"] => (r.review === "pending" ? "review" : "listed");

const linkOf = (p: AgentPreview, id: string, version: string, status: PublishedLink["status"], sha: string, now: Date): PublishedLink =>
  ({ kind: "agent", market: p.market, local: p.local, id, version, sha256: sha, status, tools: p.tools, tier: p.tier, at: now.toISOString() });

/** Creates the listing, or on `slug_taken` with `link` returns the owner's existing id; null means "slug taken, not linked". */
async function createOrLink(market: MarketEntry, cred: MarketCredential, p: AgentPreview, link: boolean, deps: MarketDeps): Promise<{ id: string; linked: boolean } | null> {
  try {
    const { json } = await marketAuthed(market.url, "/v1/agents", { token: cred.token, body: { slug: p.slug, ...p.listing }, deps });
    return { id: assertAgentId((json as { id?: unknown } | undefined)?.id), linked: false };
  } catch (err) {
    if (!isApiCode(err, "slug_taken")) throw err;
    return link ? { id: `${await handleOf(market, cred, deps)}/${p.slug}`, linked: true } : null;
  }
}

/**
 * Uploads a checked preview (no previewSha check: the caller did it, or the division flow covers it with its own).
 * Saves the link after every success; a version the market already has is read back and adopted when it is ours.
 */
export async function uploadPreview(market: MarketEntry, cred: MarketCredential, p: AgentPreview, opts: PublishOptions, deps: MarketDeps = {}): Promise<AgentPublishResult> {
  assertUploadable(p);
  const now = deps.now?.() ?? new Date();
  const sha = uploadSha(p.agentMd);
  if (p.action === "unchanged") return { outcome: "unchanged", id: p.id!, version: p.version };
  let id = p.id;
  let version = p.version;
  if (!id) {
    const made = await createOrLink(market, cred, p, opts.link === true, deps);
    if (!made) return { outcome: "slug_taken", slug: p.slug, id: cred.handle ? `${cred.handle}/${p.slug}` : null };
    id = made.id;
    // Linking absorbs an agent made by hand on the market: the same file is adopted, a different one goes up on top.
    const remote = made.linked ? await readRemoteAgent(market, cred.token, id, deps) : null;
    if (remote?.agentMd === p.agentMd) {
      savePublished(linkOf(p, id, remote.latestVersion, reviewStatus(remote), sha, now));
      return { outcome: "unchanged", id, version: remote.latestVersion };
    }
    if (remote) version = bumpVersion(remote.latestVersion, opts.major ? "major" : "patch");
    savePublished(linkOf(p, id, remote?.latestVersion ?? "0.0.0", "listed", "", now)); // linked even if the version below fails
  }
  try {
    const { json } = await marketAuthed(market.url, `/v1/agents/${id}/versions`, { token: cred.token, body: { agentMd: p.agentMd, version, changelog: p.changelog, meta: { license: p.listing.license } }, deps });
    const o = (json ?? {}) as { status?: unknown; warnings?: unknown };
    const status = o.status === "review" ? "review" : "listed";
    savePublished(linkOf(p, id, version, status, sha, now));
    const warnings = Array.isArray(o.warnings) ? o.warnings.map((w) => (typeof w === "string" ? w : String((w as { message?: unknown })?.message ?? ""))).filter(Boolean) : [];
    return { outcome: "published", id, version, status, warnings };
  } catch (err) {
    if (!isApiCode(err, "version_exists")) throw err;
    const remote = await readRemoteAgent(market, cred.token, id, deps);
    if (remote?.agentMd === p.agentMd) {
      const status = reviewStatus(remote);
      savePublished(linkOf(p, id, remote.latestVersion, status, sha, now));
      return { outcome: "published", id, version: remote.latestVersion, status, warnings: [] };
    }
    if (remote) savePublished(linkOf(p, id, remote.latestVersion, "listed", "", now)); // the next dry run bumps past it
    throw new CliError(`${p.local}: ${market.name} already has ${id}@${version}${remote ? ` (latest ${remote.latestVersion})` : ""}; review the new dry run and publish again`, 1, "conflict", "version-exists");
  }
}

/**
 * Publishes the local agent `local` after the owner confirmed the dry run whose `previewSha` they saw.
 * A changed agent, link or version since then is a 409 ("preview-changed") and nothing is uploaded.
 */
export async function publishAgent(market: MarketEntry, local: string, opts: PublishOptions & { previewSha: string }, deps: MarketDeps = {}): Promise<AgentPublishResult> {
  const cred = requireMarketToken(market);
  const p = await previewAgentPublish(market, local, opts, deps);
  if (p.previewSha !== opts.previewSha) throw new CliError(`${local}: changed since the dry run; review it again`, 1, "conflict", "preview-changed");
  try {
    return await uploadPreview(market, cred, p, opts, deps);
  } catch (err) {
    throw asPublishError(err, `publish ${local} to ${market.name}`);
  }
}
