import { mapUpstream, toolRisk, type ToolRisk } from "../agents/agents.hire.ts";
import { toolsAdded } from "../agents/agents.upstream.ts";
import { CliError } from "../cli.error.ts";
import type { ConfigBuild } from "../config/config.apply.ts";
import { type Config, loadConfig } from "../config/config.store.ts";
import { replaceHiredRole } from "../roles/roles.service.ts";
import { fetchVerifiedVersion, type VerifiedVersion } from "./market.client.ts";
import { listMarkets } from "./market.config.ts";
import { asCliError } from "./market.error.ts";
import { backupRole, requireMarketRole } from "./market.fire.ts";
import { latestVersion } from "./market.hire.ts";
import { installOf, isEdited, type MarketInstall } from "./market.installed.ts";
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
}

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
  const mapped = mapUpstream(verified.text);
  const preview: UpdatePreview = {
    name, from: install.version, to, edited: await isEdited(config, name),
    tools: mapped.tools?.map(toolRisk) ?? null, toolsAdded: toolsAdded(config, name, mapped),
    dropped: mapped.dropped, droppedTools: mapped.droppedTools, prompt: { current: role.prompt ?? null, next: mapped.prompt ?? null },
  };
  return { install, verified, preview };
}

/**
 * Config transform of an update, checked again under the lock. An unedited copy takes the new version; an edited one needs
 * `action` (take backs the copy up first, `done.backup`). Growing the tools needs `acceptNewTools`.
 */
export function marketUpdateBuild(plan: UpdatePlan, action: UpdateAction | undefined, acceptNewTools: boolean): { build: ConfigBuild; done: { backup?: string } } {
  const done: { backup?: string } = {};
  const { install, verified } = plan;
  const build: ConfigBuild = async (config: Config) => {
    const role = requireMarketRole(config, install.name);
    const origin = role.origin!;
    if (origin.version !== install.version) throw new CliError(`"${install.name}" changed to ${origin.version} meanwhile; review the update again`, 1, "conflict");
    const next = { ...origin, version: plan.preview.to, upstreamSha256: verified.manifest.sha256 };
    const edited = await isEdited(config, install.name);
    if (edited && !action) throw new CliError(`"${install.name}" was edited after it was hired: choose keep (keep your text) or take (use the market's text; yours is backed up)`, 1, "conflict");
    if (action === "keep") return structuredClone({ ...config, customRoles: { ...config.customRoles, [install.name]: { ...role, origin: next } } });
    const mapped = mapUpstream(verified.text);
    const added = toolsAdded(config, install.name, mapped);
    if (added.length && !acceptNewTools) throw new CliError(`the new version adds tools: ${added.join(", ")}; accept them to update`, 1, "conflict");
    if (edited) done.backup = await backupRole(config, install.name);
    return replaceHiredRole(config, install.name, mapped, next);
  };
  return { build, done };
}
