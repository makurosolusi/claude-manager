import { CliError } from "../cli.error.ts";
import { loadConfig, type Config } from "../config/config.store.ts";
import { sha256 } from "../storage/json.file.ts";
import { readMarketCredential, requireMarketToken, type MarketCredential } from "./market.credentials.ts";
import { assertAgentId } from "./market.error.ts";
import { mapUpstream } from "../agents/agents.hire.ts";
import { asPublishError, isApiCode, marketAuthed, MarketApiError } from "./market.post.ts";
import { describeRefusals, refuses, scrubAll, scrubCode, type MachineNames, type ScrubFinding } from "./market.publish.scrub.ts";
import type { PublishFile } from "./market.publish.files.ts";
import { renderAgentDraft, type AgentDraft, type Listing, type ListingInput } from "./market.publish.render.ts";
import { findPublished, isUnchanged, nextVersion, savePublished, uploadSha, type PublishedLink } from "./market.published.ts";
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
  /** "author/slug" when linked already, or when `linking` to the owner's existing agent. */
  id: string | null;
  /** The owner asked to link and has an agent of this slug on the market that no saved link points to yet. */
  linking: boolean;
  /** Review state of the linked agent on the market (adopted as is when the file is the same). */
  remoteStatus: PublishedLink["status"] | null;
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
  /** Every file of the bundled skill with its text (empty when the agent has none): the dialog shows it in full. */
  files: PublishFile[];
  /** Skill-folder files left out (`.DS_Store`, `Thumbs.db`). */
  ignored?: string[];
}

export type AgentPublishResult =
  | { outcome: "published"; id: string; version: string; status: "listed" | "review"; warnings: string[] }
  | { outcome: "unchanged"; id: string; version: string }
  /** The owner already has an agent of this slug: publish again with `link` to update it. */
  | { outcome: "slug_taken"; slug: string; id: string | null };

/** The owner's agent as the market holds it (GET /v1/me/agents/{id}); null when it has no version yet. */
export interface RemoteAgent { latestVersion: string; agentMd: string; review: string | null; status: string }

/** The market's lint of `agentMd` (POST /v1/publish/lint: no rate limit, nothing stored). */
export async function lintRemote(market: MarketEntry, token: string, agentMd: string, license: string, deps: MarketDeps = {}, files: PublishFile[] = []): Promise<LintView> {
  const { json } = await marketAuthed(market.url, "/v1/publish/lint", { token, body: { agentMd, meta: { license }, ...(files.length ? { files: filesBody(files) } : {}) }, deps });
  const o = (json ?? {}) as Partial<LintView>;
  return { ok: o.ok === true, error: o.error ?? null, issues: Array.isArray(o.issues) ? o.issues : [], reviewReasons: Array.isArray(o.reviewReasons) ? o.reviewReasons : [], quality: typeof o.quality === "number" ? o.quality : null };
}

/** The files as the market's routes take them: path, content, mode (it computes size and sha). */
const filesBody = (files: PublishFile[]) => files.map(({ path, content, mode }) => ({ path, content, mode }));
/** What `previewSha` and the change check cover of a file: the sha stands for the content. */
const fileMeta = (files: PublishFile[]) => files.map(({ path, size, sha256, mode }) => ({ path, size, sha256, mode }));
/** sha256 of what is uploaded: the agent file alone when there is no bundle (as before), else with the bundle's files. */
export const contentSha = (agentMd: string, files: PublishFile[]): string => uploadSha(files.length ? `${agentMd}\n${JSON.stringify(fileMeta(files))}` : agentMd);

/** Reads the owner's own agent back, review state included; null when there is no such agent, version "0.0.0" when it has none yet. */
export async function readRemoteAgent(market: MarketEntry, token: string, id: string, deps: MarketDeps = {}): Promise<RemoteAgent | null> {
  assertAgentId(id);
  try {
    const { json } = await marketAuthed(market.url, `/v1/me/agents/${id}`, { token, deps });
    const o = json as { agent?: { latestVersion?: unknown }; agentMd?: unknown; review?: unknown; status?: unknown };
    const v = o?.agent?.latestVersion;
    if (typeof v !== "string" || typeof o.agentMd !== "string") throw new MarketError("bad-response", `${new URL(market.url).host}/v1/me/agents/${id}: no version or agentMd`);
    return { latestVersion: v, agentMd: o.agentMd, review: typeof o.review === "string" ? o.review : null, status: typeof o.status === "string" ? o.status : "" };
  } catch (err) {
    // A listing created here whose first version never went up (my.agents.api.ts answers 404 "has no version yet"): a link at 0.0.0.
    if (err instanceof MarketApiError && err.status === 404 && /no version yet/.test(err.message)) return { latestVersion: "0.0.0", agentMd: "", review: null, status: "draft" };
    if (err instanceof MarketApiError && err.status === 404) return null;
    throw err;
  }
}

/** `author/slug` with the handle lowercased, as agent-market compares and lists it (handles are case-insensitive there). */
export function agentIdOf(raw: unknown): string {
  const [handle = "", ...rest] = typeof raw === "string" ? raw.split("/") : [];
  return assertAgentId([handle.toLowerCase(), ...rest].join("/"));
}

/** The account handle of the saved token: stored with it, else read from /v1/me. */
async function handleOf(market: MarketEntry, cred: MarketCredential, deps: MarketDeps): Promise<string> {
  if (cred.handle) return cred.handle;
  const handle = ((await marketAuthed(market.url, "/v1/me", { token: cred.token, deps })).json as { handle?: unknown } | undefined)?.handle;
  if (typeof handle !== "string" || !handle) throw new CliError(`${market.name}: /v1/me returned no handle`, 1, "conflict");
  return handle;
}

/** The owner's existing agent of this slug, for a link the owner asked for; null when none (or no token to ask with). */
async function linkTarget(market: MarketEntry, draft: AgentDraft, deps: MarketDeps): Promise<{ id: string; remote: RemoteAgent | null } | null> {
  const cred = readMarketCredential(market.url);
  if (!cred) return null;
  const id = agentIdOf(`${await handleOf(market, cred, deps)}/${draft.slug}`);
  return { id, remote: await readRemoteAgent(market, cred.token, id, deps) };
}

/** Tools and tier of a file the market holds, for the version rule; undefined parts when it does not parse. */
function shapeOf(agentMd: string): { tools?: string[]; tier?: string } {
  try {
    const m = mapUpstream(agentMd);
    return { tools: m.tools ?? undefined, tier: m.tier };
  } catch {
    return {}; // a file this side cannot read: no tools or tier to compare, so the change counts as a patch
  }
}

/**
 * Builds the dry run of `draft` against the saved link, or (with `link`) the owner's existing agent of the same slug:
 * action, the version that will really go up, scrub and (with a token) the market's lint. `previewSha` covers all of it.
 */
export async function previewDraft(market: MarketEntry, draft: AgentDraft, opts: PublishOptions = {}, deps: MarketDeps = {}, who?: MachineNames): Promise<AgentPreview> {
  const saved = findPublished(market.url, "agent", draft.local);
  const target = !saved && opts.link ? await linkTarget(market, draft, deps).catch((e) => { throw asPublishError(e, `link ${draft.local}`); }) : null;
  const remote = target?.remote ?? null;
  const prev = saved ?? (remote ? { version: remote.latestVersion, ...shapeOf(remote.agentMd) } : undefined);
  // A linked remote is compared by agent.md alone, so with a bundle its files cannot be shown equal: it counts as changed.
  const unchanged = saved ? isUnchanged(saved, contentSha(draft.agentMd, draft.files)) : remote?.agentMd === draft.agentMd && !draft.files.length;
  const action: AgentAction = !prev ? "create" : unchanged ? "unchanged" : "update";
  const version = unchanged ? prev!.version : nextVersion(prev, { tools: draft.tools, tier: draft.tier }, opts.major);
  const changelog = (opts.changelog ?? (action === "create" ? "First release" : "")).slice(0, 2000);
  const { title, summary, category, tags } = draft.listing;
  const scrub = scrubAll({ "agent.md": draft.agentMd, "listing.title": title, "listing.summary": summary, "listing.category": category, "listing.tags": tags.join(", "), changelog }, who);
  scrub.push(...draft.files.flatMap((f) => scrubCode(f.content, `skill/${f.path}`, who)));
  const token = readMarketCredential(market.url)?.token;
  const lint = token && action !== "unchanged" ? await lintRemote(market, token, draft.agentMd, draft.listing.license, deps, draft.files).catch((e) => { throw asPublishError(e, `lint ${draft.local}`); }) : null;
  const id = saved?.id ?? (remote ? target!.id : null);
  const linking = !saved && remote !== null;
  const payload = { market: market.url, local: draft.local, slug: draft.slug, id, linking, action, version, agentMd: draft.agentMd, listing: draft.listing, changelog, ...(draft.files.length ? { files: fileMeta(draft.files) } : {}) };
  return { ...payload, files: draft.files, ignored: draft.ignored, lint, scrub, ok: !refuses(scrub) && lint?.ok !== false, previewSha: sha256(JSON.stringify(payload)), tools: draft.tools, tier: draft.tier, remoteStatus: remote ? reviewStatus(remote) : null };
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

/** Creates the listing; null means the owner already has this slug (offer a link). */
async function create(market: MarketEntry, cred: MarketCredential, p: AgentPreview, deps: MarketDeps): Promise<string | null> {
  try {
    const { json } = await marketAuthed(market.url, "/v1/agents", { token: cred.token, body: { slug: p.slug, ...p.listing }, deps });
    return agentIdOf((json as { id?: unknown } | undefined)?.id);
  } catch (err) {
    if (isApiCode(err, "slug_taken")) return null;
    throw err;
  }
}

/**
 * Uploads a checked preview (no previewSha check: the caller did it, or the division flow covers it with its own).
 * Saves the link after every success; a version the market already has is read back and adopted when it is ours.
 */
export async function uploadPreview(market: MarketEntry, cred: MarketCredential, p: AgentPreview, deps: MarketDeps = {}): Promise<AgentPublishResult> {
  assertUploadable(p);
  const now = deps.now?.() ?? new Date();
  const sha = contentSha(p.agentMd, p.files);
  if (p.action === "unchanged") {
    // Linking to an identical file made by hand on the market: adopt it, nothing goes up.
    if (p.linking) await savePublished(linkOf(p, p.id!, p.version, p.remoteStatus ?? "listed", sha, now));
    return { outcome: "unchanged", id: p.id!, version: p.version };
  }
  let id = p.id;
  if (!id) {
    id = await create(market, cred, p, deps);
    if (!id) return { outcome: "slug_taken", slug: p.slug, id: cred.handle ? agentIdOf(`${cred.handle}/${p.slug}`) : null };
  }
  // Linked before the version goes up: if it fails (rate limit, network, lint), the rerun posts onto this listing
  // instead of creating it again and hitting slug_taken.
  if (p.linking || !p.id) await savePublished(linkOf(p, id, "0.0.0", "listed", "", now));
  try {
    const { json } = await marketAuthed(market.url, `/v1/agents/${id}/versions`, { token: cred.token, body: { agentMd: p.agentMd, version: p.version, changelog: p.changelog, meta: { license: p.listing.license }, ...(p.files.length ? { files: filesBody(p.files) } : {}) }, deps });
    const o = (json ?? {}) as { status?: unknown; warnings?: unknown };
    const status = o.status === "review" ? "review" : "listed";
    await savePublished(linkOf(p, id, p.version, status, sha, now));
    const warnings = Array.isArray(o.warnings) ? o.warnings.map((w) => (typeof w === "string" ? w : String((w as { message?: unknown })?.message ?? ""))).filter(Boolean) : [];
    return { outcome: "published", id, version: p.version, status, warnings };
  } catch (err) {
    if (!isApiCode(err, "version_exists") && !isApiCode(err, "version_not_higher")) throw err;
    const remote = await readRemoteAgent(market, cred.token, id, deps);
    if (remote?.agentMd === p.agentMd && !p.files.length) {
      const status = reviewStatus(remote);
      await savePublished(linkOf(p, id, remote.latestVersion, status, sha, now));
      return { outcome: "published", id, version: remote.latestVersion, status, warnings: [] };
    }
    if (remote) await savePublished(linkOf(p, id, remote.latestVersion, "listed", "", now)); // the next dry run bumps past it
    throw asPublishError(err, `${p.local}: ${id}@${p.version}${remote ? ` (market latest ${remote.latestVersion})` : ""}`);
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
    return await uploadPreview(market, cred, p, deps);
  } catch (err) {
    throw asPublishError(err, `publish ${local} to ${market.name}`);
  }
}
