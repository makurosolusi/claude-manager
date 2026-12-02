import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { CliError } from "../cli.error.ts";
import { divisionAgentName } from "../config/config.divisions.ts";
import type { Config } from "../config/config.store.ts";
import { backupPath, type Manifest, type ProjectAgentRecord, saveManifest } from "../install/install.manifest.ts";
import { writeSettingsAtomic } from "../install/settings.atomic.ts";
import { getKey, revertKey, setKey } from "../install/settings.merge.ts";
import { type FileOp, parseSettings, readText } from "../install/install.target.ts";

// A project default division also sets `"agent": "<id>-manager"` (Default: `manager`) in the project's
// `.claude/settings.local.json`: Claude Code's personal, untracked project settings. A terminal session started with
// plain `claude` (no --agent) reads it, so writing it and typing /restart switches that session (PLAN/spike.restart.md).

const AGENT_KEY = "agent";

/** `<project>/.claude/settings.local.json`, the file a project default's `agent` goes in. */
export const projectAgentPath = (project: string): string => join(project, ".claude", "settings.local.json");

/** The `agent` each project default asks for, keyed by settings path. */
export function desiredProjectAgents(config: Config): Map<string, string> {
  const out = new Map<string, string>();
  for (const [project, id] of Object.entries(config.divisions?.projectDefaults ?? {})) out.set(projectAgentPath(project), divisionAgentName(id));
  return out;
}

/** One settings file to change: `agent` to write (undefined = revert ours); `foreign` = an `agent` there we did not write. */
export interface ProjectAgentChange {
  path: string;
  agent?: string;
  foreign?: unknown;
}

/** The file's `agent`; a file that is not a JSON object reports itself as foreign, so no other config change fails on it. */
async function agentIn(path: string): Promise<unknown> {
  try {
    return getKey(parseSettings(await readText(path), path), AGENT_KEY);
  } catch (err) {
    if (!(err instanceof CliError)) throw err;
    return `(unreadable: ${err.message})`;
  }
}

/** Settings files whose `agent` differs from what `config` asks for (only what we wrote or would write; a value equal to ours is left alone). */
export async function planProjectAgents(config: Config, manifest: Pick<Manifest, "projectAgents">): Promise<ProjectAgentChange[]> {
  const want = desiredProjectAgents(config);
  const recs = manifest.projectAgents ?? {};
  const changes: ProjectAgentChange[] = [];
  for (const path of new Set([...want.keys(), ...Object.keys(recs)])) {
    const agent = want.get(path);
    const rec = recs[path];
    if (rec?.written === agent || (!agent && !rec)) continue;
    if (!agent) {
      changes.push({ path });
      continue;
    }
    const current = await agentIn(path);
    if (!rec && current === agent) continue; // the owner's own identical value: not ours to record or revert
    const foreign = current !== undefined && current !== agent && current !== rec?.written;
    changes.push({ path, agent, ...(foreign ? { foreign: current } : {}) });
  }
  return changes;
}

/** CliError (conflict) naming every file whose own `agent` a change would replace. */
export function assertNoForeignAgents(changes: ProjectAgentChange[]): void {
  const foreign = changes.filter((c) => c.foreign !== undefined);
  if (!foreign.length) return;
  const list = foreign.map((c) => `${c.path} (agent: ${JSON.stringify(c.foreign)})`).join(", ");
  throw new CliError(`${list} already sets an agent claude-manager did not write; rerun with --force to replace it (a backup is kept)`, 1, "conflict");
}

async function write(path: string, rec: ProjectAgentRecord | undefined, agent: string): Promise<ProjectAgentRecord> {
  const raw = await readText(path);
  const settings = parseSettings(raw, path);
  let backup = rec?.backup;
  if (!rec && raw !== undefined) await Bun.write((backup = backupPath("settings.local.json")), raw);
  const next: ProjectAgentRecord = { ...(backup ? { backup } : {}), prev: rec ? rec.prev : getKey(settings, AGENT_KEY), written: agent };
  setKey(settings, AGENT_KEY, agent);
  await mkdir(dirname(path), { recursive: true });
  await writeSettingsAtomic(path, `${JSON.stringify(settings, null, 2)}\n`);
  return next;
}

/** Puts back what was there before our first write: the backup bytes when the rest matches, no file when we created it. */
async function revert(path: string, rec: ProjectAgentRecord, dryRun: boolean): Promise<FileOp> {
  const raw = await readText(path);
  if (raw === undefined) return { path, op: "unchanged" };
  const settings = parseSettings(raw, path);
  revertKey(settings, AGENT_KEY, rec);
  const backupRaw = rec.backup ? await readText(rec.backup) : undefined;
  const isBackup = backupRaw !== undefined && Bun.deepEquals(settings, parseSettings(backupRaw, rec.backup!));
  const remove = !rec.backup && Object.keys(settings).length === 0;
  const text = `${JSON.stringify(settings, null, 2)}\n`;
  const op = isBackup ? "restore" : remove ? "remove" : JSON.stringify(settings) === JSON.stringify(parseSettings(raw, path)) ? "unchanged" : "update";
  if (dryRun || op === "unchanged") return { path, op };
  if (op === "remove") await rm(path, { force: true });
  else await writeSettingsAtomic(path, isBackup ? backupRaw! : text);
  return { path, op };
}

/**
 * Writes or reverts `agent` so every project default's settings file matches `config`; records each write in the manifest
 * (saved after each file). A file holding an `agent` we did not write is left alone unless its path is in `force`.
 */
export async function syncProjectAgents(config: Config, manifest: Manifest, opts: { force?: ReadonlySet<string> } = {}): Promise<FileOp[]> {
  const ops: FileOp[] = [];
  const recs = (manifest.projectAgents ??= {});
  for (const change of await planProjectAgents(config, manifest)) {
    const rec = recs[change.path];
    if (change.foreign !== undefined && !opts.force?.has(change.path)) continue;
    if (change.agent) {
      recs[change.path] = await write(change.path, rec, change.agent);
      ops.push({ path: change.path, op: "update" });
    } else {
      ops.push(await revert(change.path, rec!, false));
      delete recs[change.path];
    }
    if (Object.keys(recs).length) manifest.projectAgents = recs;
    else delete manifest.projectAgents;
    await saveManifest(manifest); // per file, so a later failure never loses the record of a write already made
  }
  if (!Object.keys(recs).length) delete manifest.projectAgents;
  return ops;
}

/** Uninstall: reverts every recorded `agent` (the caller saves the manifest). */
export async function revertProjectAgents(manifest: Manifest, opts: { dryRun?: boolean } = {}): Promise<FileOp[]> {
  const ops: FileOp[] = [];
  for (const [path, rec] of Object.entries(manifest.projectAgents ?? {})) ops.push(await revert(path, rec, !!opts.dryRun));
  if (!opts.dryRun) delete manifest.projectAgents;
  return ops;
}
