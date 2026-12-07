import { toolRisk, type ToolRisk } from "../agents/agents.hire.ts";
import { isBundleEdited } from "../install/install.bundles.ts";
import { toolsAdded } from "../agents/agents.upstream.ts";
import { CliError } from "../cli.error.ts";
import type { ConfigBuild } from "../config/config.apply.ts";
import { type Config, loadConfig } from "../config/config.store.ts";
import { replaceHiredRole } from "../roles/roles.service.ts";
import { fetchVerifiedVersion, type VerifiedVersion } from "./market.client.ts";
import { listMarkets } from "./market.config.ts";
import { asCliError } from "./market.error.ts";
import { backupBundle, backupRole, requireMarketRole } from "./market.fire.ts";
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

export interface CodeChange { added: string[]; removed: string[]; changed: string[] }

type Hashed = { path: string; sha256: string };
/** Which files a new version adds, removes or changes against the installed one. */
export function diffFiles(from: Hashed[] = [], to: Hashed[]): CodeChange {
  const before = new Map(from.map((f) => [f.path, f.sha256]));
  const after = new Map(to.map((f) => [f.path, f.sha256]));
  return {
    added: [...after.keys()].filter((p) => !before.has(p)),
    removed: [...before.keys()].filter((p) => !after.has(p)),
    changed: [...after].filter(([p, sha]) => before.has(p) && before.get(p) !== sha).map(([p]) => p),
  };
}
const needsConsent = (c: CodeChange) => [...c.added, ...c.removed, ...c.changed].some((p) => !p.toLowerCase().endsWith(".md"));

export interface UpdatePlan {
  install: MarketInstall;
  verified: VerifiedVersion;
  preview: UpdatePreview;
}

/** Fetches and verifies the update target (default: newest) of market agent `name` and describes what it would change. Writes nothing. */
export async function planUpdate(name: string, version?: string, deps: MarketDeps = {}): Promise<UpdatePlan> {
  const config = await loadConfig();
  const role = requireMarketRole(config, name);
  const install = installOf(name, role.origin!, await listMarkets());
  if (!install.market) throw new CliError(`the market of "${name}" (${install.ref.split("/")[0]}) is no longer added; add it again to update`, 1, "not_found");
  const to = version ?? (await latestVersion(install.market, install.id, deps));
  if (to === install.version) throw new CliError(`"${name}" is already at ${to}`, 1, "conflict");
  const verified = await fetchVerifiedVersion(install.market, install.id, to, deps).catch((err) => { throw asCliError(err); });
  const mapped = mapMarketAgent(verified.text, install.id, name, verified.files.length > 0);
  const codeChanged = diffFiles(role.origin!.files, verified.files);
  const rec = role.origin!.files ? await bundleRecord(name) : undefined;
  const code = codePreview(verified.files);
  const preview: UpdatePreview = {
    name, from: install.version, to, edited: await isEdited(config, name), bundleEdited: rec ? await isBundleEdited(rec) : false,
    codeChanged, codeConsent: needsConsent(codeChanged), ...(code ? { code } : {}),
    tools: mapped.tools?.map(toolRisk) ?? null, toolsAdded: toolsAdded(config, name, mapped),
    dropped: mapped.dropped, droppedTools: mapped.droppedTools, prompt: { current: role.prompt ?? null, next: mapped.prompt ?? null },
  };
  return { install, verified, preview };
}

/**
 * Config transform of an update, checked again under the lock. An unedited copy takes the new version; an edited one needs
 * `action` (take backs the copy up first, `done.backup`, and an edited skill folder too, `done.bundleBackup`; keep leaves both as
 * they are). Growing the tools needs `acceptNewTools`; changed code beyond `.md` files needs `acceptCodeChange`.
 */
export function marketUpdateBuild(plan: UpdatePlan, action: UpdateAction | undefined, acceptNewTools: boolean, acceptCodeChange = false): { build: ConfigBuild; done: { backup?: string; bundleBackup?: string } } {
  const done: { backup?: string; bundleBackup?: string } = {};
  const { install, verified } = plan;
  const build: ConfigBuild = async (config: Config) => {
    const role = requireMarketRole(config, install.name);
    const origin = role.origin!;
    if (origin.version !== install.version) throw new CliError(`"${install.name}" changed to ${origin.version} meanwhile; review the update again`, 1, "conflict");
    const next = { ...origin, version: plan.preview.to, upstreamSha256: verified.manifest.sha256 };
    const edited = await isEdited(config, install.name);
    if (edited && !action) throw new CliError(`"${install.name}" was edited after it was hired: choose keep (keep your text) or take (use the market's text; yours is backed up)`, 1, "conflict");
    if (action === "keep") return structuredClone({ ...config, customRoles: { ...config.customRoles, [install.name]: { ...role, origin: next } } });
    const mapped = mapMarketAgent(verified.text, install.id, install.name, verified.files.length > 0);
    const added = toolsAdded(config, install.name, mapped);
    if (added.length && !acceptNewTools) throw new CliError(`the new version adds tools: ${added.join(", ")}; accept them to update`, 1, "conflict");
    const { added: a, changed: c, removed: r } = plan.preview.codeChanged ?? { added: [], changed: [], removed: [] };
    if (plan.preview.codeConsent && !acceptCodeChange) throw new CliError(`the new version changes code that runs on your machine (${[...a, ...c, ...r].join(", ")}); accept it to update (--accept-code)`, 1, "conflict");
    if (edited) done.backup = await backupRole(config, install.name);
    const { files: _old, ...rest } = next;
    const out = replaceHiredRole(config, install.name, mapped, verified.files.length ? { ...rest, files: verified.files.map(({ path, sha256, mode }) => ({ path, sha256, mode })) } : rest);
    done.bundleBackup = await backupBundle(install.name); // last: it removes the folder, so nothing may fail after it
    return out;
  };
  return { build, done };
}
