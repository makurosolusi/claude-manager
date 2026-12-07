import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { writeJson } from "../storage/json.file.ts";
import type { HookEvent } from "./settings.hooks.ts";

export type Scope = "user" | "project";

export interface FileRecord {
  sha256: string;
  /** Pre-existing file we replaced; restored on uninstall. */
  backup?: string;
}

export interface KeyRecord {
  /** Value before install; absent = key did not exist. */
  prev?: unknown;
  written: unknown;
}

export interface InstallRecord {
  scope: Scope;
  agentsDir: string;
  settingsPath: string;
  mainAgent?: string;
  /** Brain lifecycle hook groups appended to this settings file; absent = none, so older manifests stay valid. */
  hooks?: { event: HookEvent; group: unknown }[];
  files: Record<string, FileRecord>;
  /** Presets not installed because the owner's own agent file has that name; absent = none, so older manifests stay valid. */
  skipped?: string[];
  /** The Claude Code skill file written (user scope); absent = none, so older manifests stay valid. */
  skill?: import("../guide/guide.skill.ts").SkillRecord;
  /** The /division command file written (user scope); absent = none, so older manifests stay valid. */
  slash?: import("./install.owned.ts").OwnedFileRecord;
  /** Skill folders written for hired agents with a bundle (user scope), by role name; absent = none, so older manifests stay valid. */
  bundles?: Record<string, import("./install.bundles.ts").BundleRecord>;
  /** backup absent = settings file did not exist before the first install. */
  settings: { backup?: string; keys: Record<string, KeyRecord> };
  installedAt: string;
}

export type PolicyList = "permissions.allow" | "permissions.ask" | "permissions.deny";

export interface PolicyEntry {
  list: PolicyList;
  value: string;
}

/** What the permission policy wrote into one settings file; reverted before the install on uninstall. */
export interface PolicyRecord {
  settingsPath: string;
  /** Copy taken before the first policy write; absent = file did not exist. */
  backup?: string;
  /** Only entries claude-manager added; ones the user already had are never recorded. */
  entries: PolicyEntry[];
  /** The exact PreToolUse group appended; null = none (or the user already had an identical one). */
  hook: { group: unknown } | null;
  /** Extra hook groups appended (other events, or a second PreToolUse group); absent = none, so older manifests stay valid. */
  extraHooks?: { event: HookEvent; group: unknown }[];
  /** Scalar keys, e.g. "permissions.defaultMode". */
  keys: Record<string, KeyRecord>;
  compiledPath: string;
  appliedAt: string;
}

/** The `agent` a project default wrote into a project's settings.local.json; reverted when the default goes or on uninstall. */
export interface ProjectAgentRecord extends KeyRecord {
  /** Copy taken before the first write; absent = the file did not exist. */
  backup?: string;
}

export interface Manifest {
  version: 1;
  installs: Record<string, InstallRecord>;
  /** Absent = no policy applied. Optional so v0.3.0 manifests stay valid. */
  policy?: PolicyRecord;
  /** settings.local.json path -> the `agent` a project default wrote there; absent = none, so older manifests stay valid. */
  projectAgents?: Record<string, ProjectAgentRecord>;
}

/** Preset names any install skipped in favour of the owner's own agent file. */
export const skippedPresets = (m?: Pick<Manifest, "installs">): string[] => [...new Set(Object.values(m?.installs ?? {}).flatMap((r) => r.skipped ?? []))];

const manifestPath = () => join(appDir(), "manifest.json");

/** The install manifest; empty when missing. Malformed = our own state is broken: CliError reason "server" (API 500, not 400). */
export async function loadManifest(): Promise<Manifest> {
  const path = manifestPath();
  const file = Bun.file(path);
  if (!(await file.exists())) return { version: 1, installs: {} };
  try {
    return JSON.parse(await file.text()) as Manifest;
  } catch (err) {
    throw new CliError(`manifest.json is not valid JSON: ${(err as Error).message} (${path})`, 1, "server");
  }
}

export const saveManifest = (m: Manifest) => writeJson(manifestPath(), m);

export function backupPath(name: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return join(appDir(), "backups", `${stamp}-${crypto.randomUUID().slice(0, 8)}-${name}`);
}
