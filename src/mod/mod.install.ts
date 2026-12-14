// Installs and verifies the claude-manager mod, and gives the spawn its `--plugin-dir` and env (PLAN/15 §5.2).
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import type { Tier } from "../config/config.store.ts";
import type { SmartSettings } from "../config/config.smart.ts";
import { CLAUDE_TESTED_FLOOR } from "../claude/claude.versions.ts";
import { claudeVersionAtLeast } from "../policy/policy.hook.ts";
import { sha256 } from "../storage/json.file.ts";
import { MOD_DIR_NAME, MOD_FILES } from "./mod.manifest.ts";
import { MOD_DIR_MODE, MOD_FILE_MODE, modStatePath, writePrivateFile } from "./mod.state.ts";

/** Mods load from `--plugin-dir` and `turn.step`/`agent.spawn` rewrites were verified on the tested floor (PLAN/14); the table's "mod stays off" row relies on it. */
export const MOD_MIN_CLAUDE_VERSION = CLAUDE_TESTED_FLOOR;
/** Read by `register.js` to find the state file. */
export const MOD_STATE_ENV = "CLAUDE_MANAGER_MOD_STATE";
/** Claude Code's model for the auto-mode classifier (documented >= 2.1.302, full id); a guard for the plan-mode path. */
export const AUTO_MODE_MODEL_ENV = "CLAUDE_CODE_AUTO_MODE_MODEL";

export const modRootDir = () => join(appDir(), "mod");
export const modPluginDir = () => join(modRootDir(), MOD_DIR_NAME);
const installRecordPath = () => join(modRootDir(), "install.json");

/** sha256 over each path and content, in `MOD_FILES` order. */
const hashOf = (files: ReadonlyArray<readonly [string, string]>) => sha256(files.map(([p, c]) => `${p}\0${c}\0`).join(""));
export const MOD_SHA256 = hashOf(MOD_FILES);

/** Writes the plugin (dirs 0700, files 0600, each file atomically) and records its sha256. */
export function installMod(): { dir: string; sha256: string } {
  const dir = modPluginDir();
  for (const [rel, content] of MOD_FILES) writePrivateFile(join(dir, rel), content);
  writePrivateFile(installRecordPath(), `${JSON.stringify({ sha256: MOD_SHA256, at: new Date().toISOString() })}\n`);
  return { dir, sha256: MOD_SHA256 };
}

const mode = (path: string) => statSync(path).mode & 0o777;
// Windows has no POSIX modes (stat reports 0666 whatever was chmod-ed), so only content is checked there.
const checksModes = process.platform !== "win32";

/** Why the installed plugin differs from the embedded one, or null when it matches (content and modes). */
export function checkMod(): string | null {
  const dir = modPluginDir();
  const dirs = [modRootDir(), dir, join(dir, ".claude-plugin"), join(dir, "hooks")];
  try {
    for (const d of dirs) if (checksModes && mode(d) !== MOD_DIR_MODE) return `${d} has mode ${mode(d).toString(8)}, want 700`;
    const onDisk: [string, string][] = [];
    for (const [rel] of MOD_FILES) {
      const path = join(dir, rel);
      if (checksModes && mode(path) !== MOD_FILE_MODE) return `${path} has mode ${mode(path).toString(8)}, want 600`;
      onDisk.push([rel, readFileSync(path, "utf8")]);
    }
    return hashOf(onDisk) === MOD_SHA256 ? null : `${dir} content differs from this build (sha256 mismatch)`;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return `${dir} is not installed (${(err as NodeJS.ErrnoException).path ?? dir} missing)`;
    return `check ${dir}: ${(err as Error).message}`;
  }
}

export type ModLog = (line: string) => void;
const defaultLog: ModLog = (line) => console.error(line);

/**
 * Checks the installed mod before a spawn. On a mismatch it logs, reinstalls and checks again: `ok` only when the
 * reinstalled copy verifies.
 */
export function verifyMod(log: ModLog = defaultLog): { ok: boolean; reason: string | null } {
  const reason = checkMod();
  if (reason === null) return { ok: true, reason: null };
  log(`mod: ${reason}; reinstalling`);
  try {
    installMod();
  } catch (err) {
    return { ok: false, reason: `${reason}; reinstall failed: ${(err as Error).message}` };
  }
  const after = checkMod();
  return after === null ? { ok: true, reason } : { ok: false, reason: `${reason}; after reinstall: ${after}` };
}

// ponytail: only a passing version check is cached for the process; a failing one re-runs `claude --version` per spawn.
let versionOk = false;

export interface ModSpawnDeps {
  log?: ModLog;
  /** `claude --version` stdout; injectable so tests never spawn a process. */
  runVersion?: () => Promise<string | null>;
}

export interface ModSpawnExtras {
  /** The plugin dir for `chatArgv`/`ptyArgv` `pluginDir` (the one `--plugin-dir`); undefined when the mod is off. */
  pluginDir?: string;
  env: Record<string, string>;
}

/**
 * What a manager spawn adds for the mod. `CLAUDE_CODE_AUTO_MODE_MODEL` (the basic tier) is set whenever the plan guard
 * is on. The plugin is added only on claude >= MOD_MIN_CLAUDE_VERSION and after `verifyMod`; otherwise a warning is
 * logged and the spawn goes on without it.
 */
export async function modSpawnExtras(
  settings: Pick<SmartSettings, "planGuard">,
  tiers: Record<Tier, string>,
  deps: ModSpawnDeps = {},
): Promise<ModSpawnExtras> {
  const log = deps.log ?? defaultLog;
  const env: Record<string, string> = {};
  if (settings.planGuard) env[AUTO_MODE_MODEL_ENV] = tiers.basic;
  if (!versionOk || deps.runVersion) {
    const v = await claudeVersionAtLeast(MOD_MIN_CLAUDE_VERSION, deps.runVersion);
    if (v.ok !== true) {
      log(`mod: claude ${v.version ?? "(version unknown)"} is older than ${MOD_MIN_CLAUDE_VERSION} or unknown; starting without the claude-manager mod`);
      return { env };
    }
    if (!deps.runVersion) versionOk = true;
  }
  const verified = verifyMod(log);
  if (!verified.ok) {
    log(`mod: ${verified.reason}; starting without the claude-manager mod`);
    return { env };
  }
  const dir = modPluginDir();
  env[MOD_STATE_ENV] = modStatePath();
  return { pluginDir: dir, env };
}
