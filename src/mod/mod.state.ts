// The state file the claude-manager mod reads (PLAN/15 §5.2). The host writes it; the mod only reads it.
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RoutingMode, TriageMode } from "../config/config.smart.ts";
import { hostDir } from "../host/host.paths.ts";

export const MOD_DIR_MODE = 0o700;
export const MOD_FILE_MODE = 0o600;

/** Per-session switches, keyed by the claude session id (`$.session.id()` in the mod). */
export interface ModManagerState {
  saver?: boolean;
  dropPrompts?: boolean;
  /** The session's chosen model (alias or full id); the plan guard pins main-loop steps to it. */
  model?: string;
  /** Budget numbers the budget worker adds; `/cm` prints them when present. */
  spentTodayUsd?: number;
  limitTodayUsd?: number;
}

export interface ModState {
  version: 1;
  routing: RoutingMode;
  planGuard: boolean;
  /** Full model ids per tier (config `tiers`). */
  tiers: { basic: string; work: string; think: string };
  perManager: Record<string, ModManagerState>;
  /** Global spend and limit for `/cm`, when the budget worker sets them. */
  spentTodayUsd?: number;
  limitTodayUsd?: number;
  /** Shown by `/cm`; informational only. */
  triage?: TriageMode;
}

/** `appDir()/host/mod/state.json`; the mod finds it through `CLAUDE_MANAGER_MOD_STATE` (see `modSpawnExtras`). */
export const modStatePath = () => join(hostDir(), "mod", "state.json");

/** Creates `dir` (and parents) and forces it to 0700; mkdir's mode is ignored for an existing dir. */
export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: MOD_DIR_MODE });
  chmodSync(dir, MOD_DIR_MODE);
}

/** Atomic 0600 write: tmp file next to `path`, then rename, so the mod never reads half a file. */
export function writePrivateFile(path: string, text: string): void {
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    ensurePrivateDir(dirname(path));
    writeFileSync(tmp, text, { mode: MOD_FILE_MODE });
    chmodSync(tmp, MOD_FILE_MODE); // the umask can strip bits, never add them; chmod makes it exact
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** Atomically replaces the mod state file (0600, dir 0700). */
export function writeModState(state: ModState): void {
  writePrivateFile(modStatePath(), `${JSON.stringify(state)}\n`);
}

/** The current state file; undefined when missing. Throws with the path on bad JSON. */
export function readModState(): ModState | undefined {
  let text: string;
  try {
    text = readFileSync(modStatePath(), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`read ${modStatePath()}: ${(err as Error).message}`, { cause: err });
  }
  try {
    return JSON.parse(text) as ModState;
  } catch (err) {
    throw new Error(`invalid JSON in ${modStatePath()}: ${(err as Error).message}`, { cause: err });
  }
}
