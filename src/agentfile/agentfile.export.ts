import { CliError } from "../cli.error.ts";
import type { Config } from "../config/config.store.ts";
import { sha256Hex } from "../market/contract/contract.signature.ts";
import type { SignedManifest } from "../market/contract/contract.types.ts";
import { readBlob, readManifest } from "../market/market.cache.ts";
import { fetchVerifiedVersion } from "../market/market.client.ts";
import { listMarkets } from "../market/market.config.ts";
import { installOf, isEdited } from "../market/market.installed.ts";
import { bundlesOwnSkill, collectSkillFiles, type PublishFile } from "../market/market.publish.files.ts";
import { describeRefusals, type MachineNames, refuses, scrubCode, scrubText } from "../market/market.publish.scrub.ts";
import type { MarketDeps } from "../market/market.types.ts";
import { allRoles, BUILTIN_AGENTS } from "../roles/roles.registry.ts";
import { renderRole } from "../roles/roles.render.ts";
import { notIncludedNote } from "./agentfile.skills.ts";
import { AGENT_FILE_FORMAT, AGENT_FILE_MIN_CLIENT, AGENT_FILE_VERSION, type AgentFile } from "./agentfile.parse.ts";

/** What export hands the caller: the file name to save as, its text, and a note to show (e.g. edits left out). */
export interface AgentFileExport { filename: string; text: string; note?: string }
export interface ExportDeps extends MarketDeps { who?: MachineNames }

const dec = new TextDecoder();
const entryOf = (content: string) => ({ size: new TextEncoder().encode(content).byteLength, sha256: sha256Hex(content), content });

/** The pristine market version of `name`: cached manifest and blobs, else fetched and verified again. */
async function marketParts(config: Config, name: string, deps: MarketDeps): Promise<Pick<AgentFile, "agent" | "files" | "market">> {
  const install = installOf(name, config.customRoles[name]!.origin!, await listMarkets());
  const url = install.market?.url ?? `https://${install.ref.split("/")[0]}`;
  const cached = async (m: SignedManifest | undefined) => {
    if (!m) return undefined;
    const agent = await readBlob(m.sha256);
    const files = await Promise.all((m.files ?? []).map(async (f) => ({ f, bytes: await readBlob(f.sha256) })));
    if (!agent || files.some((x) => !x.bytes)) return undefined;
    return { manifest: m, text: dec.decode(agent), files: files.map(({ f, bytes }) => ({ ...f, bytes: bytes! })) };
  };
  let v = await cached(await readManifest(url, install.id, install.version));
  if (!v) {
    if (!install.market) throw new CliError(`cannot export "${name}": its market (${url}) is no longer added and the cached copy of ${install.version} is incomplete; add the market again`, 1, "not_found");
    v = await fetchVerifiedVersion(install.market, install.id, install.version, deps).catch((err) => {
      throw new CliError(`cannot export "${name}": fetching ${install.id}@${install.version} failed: ${(err as Error).message}`, 1, "conflict");
    });
  }
  const files: PublishFile[] = v.files.map(({ path, size, sha256, mode, bytes }) => ({ path, size, sha256, mode, content: dec.decode(bytes) }));
  return { agent: entryOf(v.text), files, market: { url, manifest: v.manifest } };
}

/** The agent as this machine runs it, plus its own skill folder; refused when anything in it looks like a secret or a personal path. */
function localParts(config: Config, name: string, who?: MachineNames): Pick<AgentFile, "agent" | "files"> & { skipped?: string } {
  const role = allRoles(config).find((r) => r.name === name)!;
  const { disabled: _disabled, ...plain } = role;
  // The receiver runs it on its own tier: the alias, never a model id pinned here.
  const agentMd = renderRole({ ...plain, model: undefined, icon: undefined }, [], { care: false });
  const files = bundlesOwnSkill(role.extra?.skills, name) ? collectSkillFiles(name, name) : [];
  const findings = [...scrubText(agentMd, "agent.md", who), ...files.flatMap((f) => scrubCode(f.content, f.path, who))];
  if (refuses(findings)) throw new CliError(`cannot export "${name}": it holds something that must not leave this machine: ${describeRefusals(findings)}`, 1, "invalid", "export-scrub");
  return { agent: entryOf(agentMd), files, skipped: notIncludedNote(role.extra?.skills, name, files.length > 0) };
}

/**
 * Renders agent `name` as a `.agent` file. A market agent exports its pristine signed version (an edited copy's edits are
 * left out, said in `note`); any other agent (own, plugin, file or agent-file hire) is rendered as it runs here, unsigned.
 */
export async function exportAgentFile(config: Config, name: string, deps: ExportDeps = {}): Promise<AgentFileExport> {
  if (BUILTIN_AGENTS.includes(name)) throw new CliError(`"${name}" is a built-in Claude Code agent; there is nothing to export`);
  if (!allRoles(config).some((r) => r.name === name)) throw new CliError(`agent "${name}" not found`, 1, "not_found");
  const origin = Object.hasOwn(config.customRoles, name) ? config.customRoles[name]!.origin : undefined;
  const isMarket = origin?.source === "market";
  const { skipped, ...parts }: Awaited<ReturnType<typeof marketParts>> & { skipped?: string } = isMarket ? await marketParts(config, name, deps) : localParts(config, name, deps.who);
  const edits = isMarket && (await isEdited(config, name)) ? `Your edits to ${name} are left out: the file carries the market's signed version ${origin!.version}.` : undefined;
  const note = [edits, skipped].filter(Boolean).join(" ") || undefined;
  const file: AgentFile = {
    format: AGENT_FILE_FORMAT, formatVersion: AGENT_FILE_VERSION, minClientVersion: AGENT_FILE_MIN_CLIENT,
    exportedAt: (deps.now?.() ?? new Date()).toISOString(), name, ...parts,
  };
  return { filename: `${name}.agent`, text: `${JSON.stringify(file, null, 2)}\n`, ...(note ? { note } : {}) };
}
