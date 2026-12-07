import { basename, dirname, isAbsolute, resolve } from "node:path";
import { CliError } from "../cli.error.ts";
import type { ConfigBuild } from "../config/config.apply.ts";
import type { Config, RoleOrigin } from "../config/config.store.ts";
import { assignToDivisions } from "../divisions/divisions.service.ts";
import { ownValue } from "../roles/roles.registry.ts";
import { addHiredRole, replaceHiredRole } from "../roles/roles.service.ts";
import { sha256 } from "../storage/json.file.ts";
import { type HiredMapping, mapUpstream, originOf, previewHire } from "./agents.hire.ts";
import type { PluginAgent } from "./agents.origin.ts";

// Reading the upstream of a hired agent, comparing it with the baseline kept in `origin`, and the two ways to settle a change.

const MAX_FILE_BYTES = 256 * 1024;
const AGENTS_DIR = "agents";

/** Ref prefix of an agent installed from a `.agent` file: its upstream is the file, not a path to read, so it is never tracked here. */
export const AGENT_FILE_REF = "agent-file:";
export const isAgentFileRef = (ref: string): boolean => ref.startsWith(AGENT_FILE_REF);

export type UpstreamRef = Pick<RoleOrigin, "source" | "ref">;
export type UpstreamState = "same" | "changed" | "gone";
export type UpstreamAction = "keep" | "take";
export const UPSTREAM_ACTIONS: UpstreamAction[] = ["keep", "take"];

/** `plugin:agent` or a path to an agent `.md` file (inside an `agents` folder) -> the source and the ref stored in `origin`. */
export function parseRef(raw: unknown): UpstreamRef {
  if (typeof raw !== "string" || !raw.trim()) throw new CliError("ref: required (plugin:agent or the path of an agent .md file)");
  const ref = raw.trim();
  if (/[\\/]/.test(ref) || ref.endsWith(".md")) {
    if (!isAbsolute(ref) && !ref.startsWith(".")) throw new CliError(`ref: "${ref}" is neither plugin:agent nor a path (start a relative path with ./)`);
    return { source: "file", ref: resolve(ref) };
  }
  if (!/^[^:\s]+:[^:\s]+$/.test(ref)) throw new CliError(`ref: "${ref}" must look like plugin:agent`);
  return { source: "plugin", ref };
}

async function readAgentFile(path: string): Promise<string | undefined> {
  // Only agent files: the dashboard must not become a way to read any .md on the disk.
  if (!path.endsWith(".md") || basename(dirname(path)) !== AGENTS_DIR) throw new CliError(`ref: ${path} is not in an "agents" folder`);
  const file = Bun.file(path);
  if (!(await file.exists())) return undefined;
  if (file.size > MAX_FILE_BYTES) throw new CliError(`ref: ${path} is larger than ${MAX_FILE_BYTES / 1024} KiB`);
  return file.text();
}

/** Text of the upstream file, or undefined when it is gone (file deleted, plugin removed or disabled). `plugins` = `pluginAgents()`. */
export async function readUpstream(origin: UpstreamRef, plugins: PluginAgent[]): Promise<string | undefined> {
  if (isAgentFileRef(origin.ref)) return undefined;
  if (origin.source === "file") return readAgentFile(origin.ref);
  const found = origin.source === "plugin" ? plugins.find((p) => p.name === origin.ref) : undefined;
  return found ? readAgentFile(found.path) : undefined;
}

/** State of every hired plugin/file role against its baseline; market and agent-file roles are not tracked here. */
export async function upstreamStates(config: Config, plugins: PluginAgent[]): Promise<Map<string, UpstreamState>> {
  const out = new Map<string, UpstreamState>();
  for (const [name, role] of Object.entries(config.customRoles)) {
    const origin = role.origin;
    if (!origin || origin.source === "market" || isAgentFileRef(origin.ref)) continue;
    try {
      const text = await readUpstream(origin, plugins);
      out.set(name, text === undefined ? "gone" : sha256(text) === origin.upstreamSha256 ? "same" : "changed");
    } catch (err) {
      // An unreadable upstream must not break the whole Agents list; it reads as gone, the copy keeps working.
      console.warn(`hire: cannot read the upstream of "${name}" (${origin.ref}): ${(err as Error).message}`);
      out.set(name, "gone");
    }
  }
  return out;
}

function hiredOrigin(config: Config, name: string): RoleOrigin {
  const origin = ownValue(config.customRoles, name)?.origin;
  if (!origin) throw new CliError(`"${name}" was not hired; there is no upstream to compare`, 1, "not_found");
  return origin;
}

/** "Keep mine": the copy stays as it is and the current upstream becomes the new baseline. */
export function keepMine(config: Config, name: string, text: string): Config {
  const origin = hiredOrigin(config, name);
  const next = structuredClone(config);
  next.customRoles[name]!.origin = { ...origin, upstreamSha256: sha256(text) };
  return next;
}

/** "Take upstream": re-maps the current upstream over the copy (description, prompt, tools, extras) and re-baselines. */
export function takeUpstream(config: Config, name: string, text: string, mapped: HiredMapping = mapUpstream(text)): Config {
  return replaceHiredRole(config, name, mapped, { ...hiredOrigin(config, name), upstreamSha256: sha256(text) });
}

/** Tools the upstream would add to the copy (the confirm dialog repeats their risk badges); all of them when the copy had no list. */
export function toolsAdded(config: Config, name: string, mapped: HiredMapping): string[] {
  const have = ownValue(config.customRoles, name)?.tools;
  return have ? (mapped.tools ?? ["(all tools)"]).filter((t) => !have.includes(t)) : [];
}

/** The text a settle action works on; refuses when the upstream is gone. */
export async function upstreamText(config: Config, name: string, plugins: PluginAgent[]): Promise<string> {
  const origin = hiredOrigin(config, name);
  const text = await readUpstream(origin, plugins);
  if (text === undefined) throw new CliError(`the upstream of "${name}" (${origin.ref}) is gone; your copy keeps working`, 1, "conflict");
  return text;
}

/** Config transform of an upstream action, reading the upstream under the config lock. */
export const upstreamBuild = (name: string, action: UpstreamAction, plugins: () => Promise<PluginAgent[]>): ConfigBuild => async (config) => {
  const text = await upstreamText(config, name, await plugins());
  return action === "keep" ? keepMine(config, name, text) : takeUpstream(config, name, text);
};

/** The upstream text of `ref`; not_found (404) when there is none. */
export async function requireUpstream(ref: UpstreamRef, plugins: PluginAgent[]): Promise<string> {
  const text = await readUpstream(ref, plugins);
  if (text === undefined) throw new CliError(`ref: ${ref.ref} not found`, 1, "not_found");
  return text;
}

/**
 * Config transform of a hire, also putting the agent on `divisions` (ids; none = no team). The upstream is read under the lock,
 * so the stored hash is of the text that was mapped; `done` is filled when it ran.
 */
export function hireBuild(ref: UpstreamRef, asName: string | undefined, plugins: () => Promise<PluginAgent[]>, divisions?: unknown): { build: ConfigBuild; done: { name: string; mapped?: HiredMapping } } {
  const done: { name: string; mapped?: HiredMapping } = { name: "" };
  const build: ConfigBuild = async (config) => {
    const text = await requireUpstream(ref, await plugins());
    done.name = previewHire(config, ref, text, asName).name;
    done.mapped = mapUpstream(text);
    return assignToDivisions(addHiredRole(config, done.name, done.mapped, originOf(ref, text)), done.name, divisions);
  };
  return { build, done };
}
