import { toolRisk, type ToolRisk } from "../agents/agents.hire.ts";
import { isBundleEdited } from "../install/install.bundles.ts";
import { toolsAdded } from "../agents/agents.upstream.ts";
import { CliError } from "../cli.error.ts";
import type { ConfigBuild } from "../config/config.apply.ts";
import type { Caller } from "../control/control.caller.ts";
import { ownerOnly } from "../policy/policy.owner.ts";
import { type Config, loadConfig } from "../config/config.store.ts";
import { replaceHiredRole } from "../roles/roles.service.ts";
import { fetchVerifiedVersion, type VerifiedVersion } from "./market.client.ts";
import { readBlob } from "./market.cache.ts";
import { listMarkets } from "./market.config.ts";
import { asCliError } from "./market.error.ts";
import { backupBundle, backupRole, requireMarketRole } from "./market.fire.ts";
import { compareVersions } from "../update/update.service.ts";
import { ownValue } from "../roles/roles.registry.ts";
import type { BundleFile } from "./contract/contract.types.ts";
import { type CodePreview, codePreview, latestVersion } from "./market.hire.ts";
import { bundleRecord, installOf, isEdited, mapMarketAgent, type MarketInstall } from "./market.installed.ts";
import type { MarketDeps } from "./market.types.ts";

/** How an edited copy is settled: keep the local text (the new version becomes the baseline) or take the market's (the copy is backed up first). */
export type UpdateAction = "keep" | "take";
export const UPDATE_ACTIONS: UpdateAction[] = ["keep", "take"];

export interface UpdatePreview {
  name: string;
  from: string;
  to: string;
  /** The copy differs from the version it was hired from: the owner must choose keep or take. */
  edited: boolean;
  tools: ToolRisk[] | null;
  /** Tools the new version would add to the copy; a non-empty list needs an explicit accept. */
  toolsAdded: string[];
  dropped: string[];
  droppedTools: string[];
  prompt: { current: string | null; next: string | null };
  /** The new version's skill files; absent without a bundle. */
  code?: CodePreview;
  /** Files of the bundled skill that differ from the installed version, by path and sha256. */
  codeChanged?: CodeChange;
  /** Code changed beyond `.md` files: needs `acceptCodeChange`. */
  codeConsent?: boolean;
  /** The skill folder was changed by hand (part of `edited`). The three fields above are set by planUpdate; absent = no bundle. */
  bundleEdited?: boolean;
}

/** `mode` lists the paths (also in `changed`) whose file mode differs: 0644 -> 0755 makes a file runnable. */
export interface CodeChange { added: string[]; removed: string[]; changed: string[]; mode?: string[] }

const blobsMissing = async (o: { upstreamSha256: string; files?: { sha256: string }[] }): Promise<boolean> =>
  (await Promise.all([o.upstreamSha256, ...(o.files ?? []).map((f) => f.sha256)].map((sha) => readBlob(sha)))).some((b) => !b);

type Hashed = { path: string; sha256: string; mode?: string };
/** Which files a new version adds, removes or changes (content or mode) against the installed one. */
export function diffFiles(from: Hashed[] = [], to: Hashed[]): CodeChange {
  const before = new Map(from.map((f) => [f.path, f]));
  const after = new Map(to.map((f) => [f.path, f]));
  const mode = [...after].filter(([p, f]) => before.has(p) && before.get(p)!.mode !== f.mode).map(([p]) => p);
  return {
    added: [...after.keys()].filter((p) => !before.has(p)),
    removed: [...before.keys()].filter((p) => !after.has(p)),
    changed: [...after].filter(([p, f]) => before.has(p) && (before.get(p)!.sha256 !== f.sha256 || mode.includes(p))).map(([p]) => p),
    ...(mode.length ? { mode } : {}),
  };
}
const needsConsent = (c: CodeChange) => !!c.mode?.length || [...c.added, ...c.removed, ...c.changed].some((p) => !p.toLowerCase().endsWith(".md"));

export interface UpdatePlan {
  install: MarketInstall;
  /** The version to install; an agent file builds it from its own content (only `manifest.sha256` is read from the manifest). */
  verified: Pick<VerifiedVersion, "text" | "files"> & { manifest: { sha256: string } };
  preview: UpdatePreview;
}

/** The update dialog's facts for role `name` moving from `from` to `to` (agent text `text`, skill `files`); source-agnostic. */
export async function updatePreview(config: Config, name: string, id: string, v: { from: string; to: string; text: string; files: BundleFile[] }): Promise<UpdatePreview> {
  const role = ownValue(config.customRoles, name)!;
  const mapped = mapMarketAgent(v.text, id, name, v.files.length > 0);
  const codeChanged = diffFiles(role.origin!.files, v.files);
  const rec = role.origin!.files ? await bundleRecord(name) : undefined;
  const code = codePreview(v.files);
  return {
    name, from: v.from, to: v.to, edited: await isEdited(config, name), bundleEdited: rec ? await isBundleEdited(rec) : false,
    codeChanged, codeConsent: needsConsent(codeChanged), ...(code ? { code } : {}),
    tools: mapped.tools?.map(toolRisk) ?? null, toolsAdded: toolsAdded(config, name, mapped),
    dropped: mapped.dropped, droppedTools: mapped.droppedTools, prompt: { current: role.prompt ?? null, next: mapped.prompt ?? null },
  };
}

/**
 * Fetches and verifies the update target (default: newest) of market agent `name` and describes what it would change. Writes nothing.
 * An explicit older `version` is refused unless `allowDowngrade`.
 */
export async function planUpdate(name: string, version?: string, deps: MarketDeps = {}, o: { allowDowngrade?: boolean } = {}): Promise<UpdatePlan> {
  const config = await loadConfig();
  const role = requireMarketRole(config, name);
  const install = installOf(name, role.origin!, await listMarkets());
  if (!install.market) throw new CliError(`the market of "${name}" (${install.ref.split("/")[0]}) is no longer added; add it again to update`, 1, "not_found");
  const to = version ?? (await latestVersion(install.market, install.id, deps));
  if (compareVersions(to, install.version) < 0 && !o.allowDowngrade)
    throw new CliError(version === undefined
      ? `the newer version of "${name}" was withdrawn; you keep ${install.version} (the market's latest is ${to}; --allow-downgrade installs it)`
      : `${to} is older than the installed ${install.version} of "${name}"; allow the downgrade to install it (--allow-downgrade)`, 1, "conflict");
  // The same version is only re-fetched to restore cached files (agent file or skill files) that went missing.
  if (to === install.version && !(await blobsMissing(role.origin!))) throw new CliError(`"${name}" is already at ${to}`, 1, "conflict");
  const verified = await fetchVerifiedVersion(install.market, install.id, to, deps).catch((err) => { throw asCliError(err); });
  const preview = await updatePreview(config, name, install.id, { from: install.version, to, text: verified.text, files: verified.files });
  return { install, verified, preview };
}

/**
 * Config transform of an update, checked again under the lock. An unedited copy takes the new version; an edited one needs
 * `action` (take backs the copy up first, `done.backup`, and an edited skill folder too, `done.bundleBackup`; keep leaves both as
 * they are). Growing the tools needs `acceptNewTools`; changed code beyond `.md` files needs `acceptCodeChange`.
 */
export function marketUpdateBuild(plan: UpdatePlan, action: UpdateAction | undefined, acceptNewTools: boolean, acceptCodeChange = false, caller?: Caller): { build: ConfigBuild; done: { backup?: string; bundleBackup?: string } } {
  const done: { backup?: string; bundleBackup?: string } = {};
  const { install, verified } = plan;
  const build: ConfigBuild = async (config: Config) => {
    // Source-agnostic (market or agent file): the role must still come from the ref the plan was made for.
    const role = ownValue(config.customRoles, install.name);
    if (!role) throw new CliError(`agent "${install.name}" not found`, 1, "not_found");
    if (role.origin?.ref !== install.ref) throw new CliError(`"${install.name}" no longer comes from ${install.ref}; review the update again`, 1, "conflict");
    const origin = role.origin;
    if ((origin.version ?? "0.0.0") !== install.version) throw new CliError(`"${install.name}" changed to ${origin.version} meanwhile; review the update again`, 1, "conflict");
    const next = { ...origin, version: plan.preview.to, upstreamSha256: verified.manifest.sha256 };
    const edited = await isEdited(config, install.name);
    if (edited && !action) throw new CliError(`"${install.name}" was edited after it was hired: choose keep (keep your text) or take (use the market's text; yours is backed up)`, 1, "conflict");
    if (action === "keep") return structuredClone({ ...config, customRoles: { ...config.customRoles, [install.name]: { ...role, origin: next } } });
    const mapped = mapMarketAgent(verified.text, install.id, install.name, verified.files.length > 0);
    const added = toolsAdded(config, install.name, mapped);
    if (added.length && !acceptNewTools) throw new CliError(`the new version adds tools: ${added.join(", ")}; accept them to update`, 1, "conflict");
    const { added: a, changed: c, removed: r } = plan.preview.codeChanged ?? { added: [], changed: [], removed: [] };
    if (plan.preview.codeConsent) ownerOnly(caller, "accept code that runs on your machine");
    if (plan.preview.codeConsent && !acceptCodeChange) throw new CliError(`the new version changes code that runs on your machine (${[...a, ...c, ...r].join(", ")}); accept it to update (--accept-code)`, 1, "conflict");
    if (edited) done.backup = await backupRole(config, install.name);
    const { files: _old, ...rest } = next;
    const out = replaceHiredRole(config, install.name, mapped, verified.files.length ? { ...rest, files: verified.files.map(({ path, sha256, mode }) => ({ path, sha256, mode })) } : rest);
    done.bundleBackup = await backupBundle(install.name);
    return out;
  };
  return { build, done };
}
