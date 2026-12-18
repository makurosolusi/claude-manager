import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MANAGERS_DEFAULTS, type ManagersSettings } from "../config/config.managers.ts";
import { upgradedGlobal } from "./brain.global.store.ts";
import { summaryFor } from "./brain.inject.ts";
import { BRAIN_FILE_MODE, brainFile } from "./brain.paths.ts";
import type { Brain } from "./brain.types.ts";

export const MIRROR_FILE = "claude_manager_brain.md";
const INDEX_FILE = "MEMORY.md";
const INDEX_LINE = `- [Project brain (claude-manager)](${MIRROR_FILE}): goal, state, decisions; kept by claude-manager`;

export interface MirrorOptions {
  /** The project's `autoMemoryEnabled`; false skips the export. */
  autoMemoryEnabled?: boolean;
  settings?: Pick<ManagersSettings, "brainMirrorToAutoMemory">;
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Atomic write (tmp + rename, 0600). */
function writeAtomic(path: string, text: string): void {
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text, { mode: BRAIN_FILE_MODE });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write ${path}: ${msg(err)}`, { cause: err });
  }
}

/** MEMORY.md's text, or "" when it doesn't exist. */
function readIndex(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return "";
    throw new Error(`read ${path}: ${msg(err)}`, { cause: err });
  }
}

/**
 * Exports the brain summary to the project's auto memory dir as `claude_manager_brain.md` (overwritten every time,
 * never read back) and appends one index line to MEMORY.md when it is missing; the rest of MEMORY.md is untouched.
 * Returns false when skipped (disabled, auto memory off, or an empty brain).
 */
export function writeMirror(memoryDir: string, key: string, brain: Brain, opts: MirrorOptions = {}): boolean {
  if (opts.autoMemoryEnabled === false) return false;
  if (!(opts.settings ?? MANAGERS_DEFAULTS).brainMirrorToAutoMemory) return false;
  const path = brainFile(key);
  const summary = summaryFor(brain, { source: "startup", path, global: upgradedGlobal() });
  if (!summary) return false;
  mkdirSync(memoryDir, { recursive: true });
  const head = ["---", "name: Project brain (claude-manager)", "description: Goal, state and decisions of this project, kept by claude-manager", "type: reference", "---", ""];
  writeAtomic(join(memoryDir, MIRROR_FILE), `${head.join("\n")}\n${summary}\n`);
  const indexPath = join(memoryDir, INDEX_FILE);
  const index = readIndex(indexPath);
  if (!index.includes(`(${MIRROR_FILE})`)) writeAtomic(indexPath, `${index}${index && !index.endsWith("\n") ? "\n" : ""}${INDEX_LINE}\n`);
  return true;
}
