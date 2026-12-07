// API (design: SCH/06-agent-file-design.md):
//   const plan = await planAgentFile(text, { as, deps })   // parses, verifies, caches the blobs; changes no config
//   plan.kind: market-hire | market-update | file-hire | file-update | same | downgrade | conflict
//   show plan.preview (MarketHirePreview | UpdatePreview | FileHirePreview), plan.signed (null = "Unverified"), plan.message, plan.hint
//   const { build, done } = agentFileBuild(plan, { as, divisions, acceptCode, action, acceptNewTools, acceptCodeChange, allowDowngrade, caller })
//   await applyConfig(build)   // done.name, done.backup, done.bundleBackup are filled once it ran
// Hires follow planHire/marketHireBuild, updates planUpdate/marketUpdateBuild (keep/take, re-consent); code needs acceptCode
// (hire) or acceptCodeChange (update) and an owner caller. same and conflict always refuse; downgrade needs allowDowngrade.
// Never JSON the whole plan: `hire`/`update` hold verified bytes. Send kind, name, signed, message, hint and preview.

import { type HirePreview, hireName, originOf, previewHire } from "../agents/agents.hire.ts";
import { AGENT_FILE_REF, isAgentFileRef } from "../agents/agents.upstream.ts";
import { CliError } from "../cli.error.ts";
import type { ConfigBuild } from "../config/config.apply.ts";
import { type Config, loadConfig } from "../config/config.store.ts";
import type { Caller } from "../control/control.caller.ts";
import { assignToDivisions } from "../divisions/divisions.service.ts";
import { writeBlob, writeManifest } from "../market/market.cache.ts";
import { loadWellKnown } from "../market/market.client.ts";
import { listMarkets } from "../market/market.config.ts";
import { type CodePreview, codePreview, type HirePlan, type MarketHirePreview, marketHireBuild, planHire } from "../market/market.hire.ts";
import { installOf, mapMarketAgent, marketRef } from "../market/market.installed.ts";
import { MarketError, type MarketDeps, type MarketEntry } from "../market/market.types.ts";
import { marketUpdateBuild, planUpdate, type UpdateAction, type UpdatePlan, type UpdatePreview, updatePreview } from "../market/market.update.ts";
import { verifyVersion } from "../market/market.verify.ts";
import { ownerOnly } from "../policy/policy.owner.ts";
import { allRoles } from "../roles/roles.registry.ts";
import { addHiredRole } from "../roles/roles.service.ts";
import { compareVersions } from "../update/update.service.ts";
import { type AgentFile, parseAgentFile } from "./agentfile.parse.ts";
import { missingSkills } from "./agentfile.skills.ts";

export type AgentFileKind = "market-hire" | "market-update" | "file-hire" | "file-update" | "same" | "downgrade" | "conflict";
/** Preview of an unsigned hire: the shared hire preview plus the files it carries (content is in the file itself). */
export interface FileHirePreview extends HirePreview { code?: CodePreview }

export interface AgentFilePlan {
  kind: AgentFileKind;
  /** The local name it installs as, or the installed agent it updates. */
  name: string;
  file: AgentFile;
  /** Checked against the receiver's pinned market key; null = "Unverified: not reviewed by any market". */
  signed: { market: string; url: string; id: string; version: string } | null;
  /** Why same, conflict or downgrade; shown as is. */
  message?: string;
  /** Extra advice: a name clash, or a signed file whose market is not added. */
  hint?: string;
  preview?: MarketHirePreview | UpdatePreview | FileHirePreview;
  /** Preloaded skills the file does not carry and this machine lacks; the agent runs without them until installed. */
  needsSkills?: string[];
  hire?: HirePlan;
  update?: UpdatePlan;
}

export interface AgentFileOptions { as?: string; deps?: MarketDeps }
export interface AgentFileApply {
  as?: string; divisions?: unknown; acceptCode?: boolean; action?: UpdateAction; acceptNewTools?: boolean;
  acceptCodeChange?: boolean; allowDowngrade?: boolean; caller?: Caller;
}

const enc = (s: string) => new TextEncoder().encode(s);
const OLDER = "This file is older than your copy. Install the older version?";
const OLDER_REFUSED = "This file is older than your copy; allow the downgrade to install it (--allow-downgrade).";
const CLAIMS_SAME = "This file claims the version you have, but its content differs. Ask the sender for a new export, or install it under another name with --as.";
const sameMessage = (name: string) => `${name} is already installed (same content).`;

/** A market failure as a CliError that keeps its reason (`bad-signature`, `revoked`…) in `code` for the UI. */
const asCli = (err: unknown): never => {
  if (err instanceof MarketError) throw new CliError(err.message, 1, "conflict", err.code);
  throw err;
};

function originLabel(config: Config, name: string): string {
  if (!Object.hasOwn(config.customRoles, name)) return "a preset or built-in agent";
  const o = config.customRoles[name]!.origin;
  if (!o) return "your own";
  if (o.source === "market") return "from a market";
  return isAgentFileRef(o.ref) ? "from an agent file" : `hired from a ${o.source}`;
}

/** The clash note when `chosen` differs from the wanted `base` because another agent holds that name. */
function clashHint(config: Config, base: string, chosen: string, as: string | undefined): string | undefined {
  if (as !== undefined || chosen === base || !allRoles(config).some((r) => r.name === base)) return undefined;
  const o = config.customRoles[base]?.origin;
  const fire = o && isAgentFileRef(o.ref) ? ` Fire the unverified copy (${base}) to switch to this one.` : "";
  return `Another agent named ${base} exists (${originLabel(config, base)}). This one will be installed as ${chosen}.${fire}`;
}

/** Caches the agent and skill bytes by sha256, so the install that follows the config apply finds them (a signed plan, an unsigned apply). */
async function cacheBlobs(file: AgentFile): Promise<void> {
  await writeBlob(file.agent.sha256, enc(file.agent.content));
  for (const f of file.files) await writeBlob(f.sha256, enc(f.content));
}

/** A signed file whose market is added: verify against the pinned key, pre-fill the cache, then the normal market hire or update. */
async function planSigned(file: AgentFile, market: MarketEntry, config: Config, o: AgentFileOptions): Promise<AgentFilePlan> {
  const m = file.market!.manifest;
  const deps = o.deps ?? {};
  const wk = await loadWellKnown(market, deps).catch(asCli);
  await verifyVersion(market, wk, m, enc(file.agent.content)).catch(asCli);
  await cacheBlobs(file);
  await writeManifest(market.url, m);
  const signed = { market: market.name, url: market.url, id: m.id, version: m.version };
  const ref = marketRef(market, m.id);
  const have = Object.entries(config.customRoles).find(([, r]) => r.origin?.source === "market" && r.origin.ref === ref);
  if (!have) {
    const hire = await planHire(market, m.id, { version: m.version, as: o.as }, deps).catch(asCli);
    const hint = clashHint(config, m.id.split("/")[1]!, hire.preview.name, o.as);
    return { kind: "market-hire", name: hire.preview.name, file, signed, hire, preview: hire.preview, ...(hint ? { hint } : {}) };
  }
  const [name, role] = have;
  const cmp = compareVersions(m.version, role.origin!.version ?? "0.0.0");
  if (cmp === 0) return { kind: "same", name, file, signed, message: sameMessage(name) };
  const update = await planUpdate(name, m.version, deps, { allowDowngrade: true }).catch(asCli);
  return { kind: cmp > 0 ? "market-update" : "downgrade", name, file, signed, update, preview: update.preview, ...(cmp < 0 ? { message: OLDER } : {}) };
}

const fileList = (files: { path: string; sha256: string; mode: string }[] = []) =>
  JSON.stringify(files.map(({ path, sha256, mode }) => [path, sha256, mode]).sort());

/** An unsigned file (or one whose market is not added): identity is `agent-file:<name>`, versions compare by `exportedAt`. */
async function planUnsigned(file: AgentFile, config: Config, o: AgentFileOptions, hint?: string): Promise<AgentFilePlan> {
  const ref = `${AGENT_FILE_REF}${file.name}`;
  const text = file.agent.content;
  const base = { file, signed: null, ...(hint ? { hint } : {}) };
  // Nothing is cached here: a preview (the dashboard asks on every drop) writes nothing; `agentFileBuild` caches the bytes when it applies.
  const have = Object.entries(config.customRoles).find(([, r]) => r.origin?.ref === ref);
  if (!have) {
    const name = o.as ?? hireName(config, ref, file.name);
    const code = codePreview(file.files);
    const preview: FileHirePreview = { ...previewHire(config, { source: "file", ref }, text, name), ...(code ? { code } : {}) };
    const clash = clashHint(config, file.name, name, o.as);
    return { kind: "file-hire", name, preview, ...base, ...(clash ? { hint: [clash, hint].filter(Boolean).join(" ") } : {}) };
  }
  const [name, role] = have;
  const origin = role.origin!;
  if (origin.upstreamSha256 === file.agent.sha256 && fileList(origin.files) === fileList(file.files)) return { kind: "same", name, message: sameMessage(name), ...base };
  const age = Date.parse(file.exportedAt) - Date.parse(origin.version ?? "");
  if (age === 0) return { kind: "conflict", name, message: CLAIMS_SAME, ...base };
  const from = origin.version ?? origin.hiredAt;
  const files = file.files.map(({ path, size, sha256, mode, content }) => ({ path, size, sha256, mode, bytes: enc(content) }));
  const update: UpdatePlan = {
    install: installOf(name, origin, []), verified: { manifest: { sha256: file.agent.sha256 }, text, files },
    preview: await updatePreview(config, name, ref, { from, to: file.exportedAt, text, files }),
  };
  // A missing or unreadable installed version counts as older: the file is offered as an update.
  const older = age < 0;
  return { kind: older ? "downgrade" : "file-update", name, update, preview: update.preview, ...(older ? { message: OLDER } : {}), ...base };
}

/** Parses and classifies an agent file and builds the preview. Caches verified blobs (as a market plan does); changes no config. */
export async function planAgentFile(text: string, o: AgentFileOptions = {}): Promise<AgentFilePlan> {
  const plan = await classify(parseAgentFile(text), o);
  const needs = isRefusalKind(plan.kind) ? [] : await missingSkills(plan.file, plan.signed?.id.split("/")[1]);
  return needs.length ? { ...plan, needsSkills: needs } : plan;
}

const isRefusalKind = (k: AgentFileKind) => k === "same" || k === "conflict";

async function classify(file: AgentFile, o: AgentFileOptions): Promise<AgentFilePlan> {
  const config = await loadConfig();
  if (!file.market) return planUnsigned(file, config, o);
  const host = new URL(file.market.url).host;
  const market = (await listMarkets()).find((m) => new URL(m.url).host === host);
  if (market) return planSigned(file, market, config, o);
  return planUnsigned(file, config, o, `Signed by ${host}, but that market is not added here, so the signature cannot be checked. To verify it and get its updates, add it: claude-manager market add ${file.market.url}`);
}

/** Config transform of an unsigned hire, mirroring marketHireBuild with `source: "file"`; the name is chosen again under the lock. */
function fileHireBuild(file: AgentFile, o: AgentFileApply): { build: ConfigBuild; done: { name: string } } {
  const done = { name: "" };
  const build: ConfigBuild = (config) => {
    const { files } = file;
    const text = file.agent.content;
    if (files.length) ownerOnly(o.caller, "accept code that runs on your machine");
    if (files.length && !o.acceptCode) throw new CliError(`${file.name} carries code that runs on your machine (${files.length} files) and was not reviewed by any market; accept it to install (--accept-code)`, 1, "conflict");
    const ref = `${AGENT_FILE_REF}${file.name}`;
    done.name = previewHire(config, { source: "file", ref }, text, o.as ?? hireName(config, ref, file.name)).name;
    const mapped = mapMarketAgent(text, ref, done.name, files.length > 0);
    const bundle = files.length ? { files: files.map(({ path, sha256, mode }) => ({ path, sha256, mode })) } : {};
    const origin = { ...originOf({ source: "file", ref, version: file.exportedAt }, text), ...bundle };
    return assignToDivisions(addHiredRole(config, done.name, mapped, origin), done.name, o.divisions);
  };
  return { build, done };
}

/** Config transform applying `plan`; refusals (same, conflict, downgrade without allowDowngrade, code without consent) throw under the lock. */
export function agentFileBuild(plan: AgentFilePlan, o: AgentFileApply = {}): { build: ConfigBuild; done: { name: string; backup?: string; bundleBackup?: string } } {
  const done: { name: string; backup?: string; bundleBackup?: string } = { name: plan.name };
  const inner = plan.hire ? marketHireBuild(plan.hire, o.as, o.divisions, o.acceptCode, o.caller)
    : plan.update ? marketUpdateBuild(plan.update, o.action, !!o.acceptNewTools, !!o.acceptCodeChange, o.caller)
    : plan.kind === "file-hire" ? fileHireBuild(plan.file, o) : undefined;
  const build: ConfigBuild = async (config, manifest) => {
    if (!inner) throw new CliError(plan.message ?? `nothing to install for ${plan.name}`, 1, "conflict");
    if (plan.kind === "downgrade" && !o.allowDowngrade) throw new CliError(OLDER_REFUSED, 1, "conflict");
    const next = await inner.build(config, manifest);
    // An unsigned file has no market to fetch from: the install that follows the apply reads its bytes from the cache.
    if (!plan.signed) await cacheBlobs(plan.file);
    Object.assign(done, inner.done);
    return next;
  };
  return { build, done };
}
