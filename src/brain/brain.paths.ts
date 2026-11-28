import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";

/** Project keys as `projectKeyOf` makes them: letters, digits and `-` only, so no `/` or `..` can reach the path. */
export const BRAIN_KEY_RE = /^[A-Za-z0-9-]{1,240}$/;
export const BRAIN_DIR_MODE = 0o700;
export const BRAIN_FILE_MODE = 0o600;

/** Throws a 400-style CliError unless `key` is a safe project key. */
export function checkBrainKey(key: string): string {
  if (typeof key !== "string" || !BRAIN_KEY_RE.test(key)) {
    throw new CliError(`invalid brain key ${JSON.stringify(String(key).slice(0, 60))}: expected letters, digits or '-'`);
  }
  return key;
}

/** `~/.claude-manager/brain` (§7.4). */
export const brainRoot = () => join(appDir(), "brain");
export const brainDir = (key: string) => join(brainRoot(), checkBrainKey(key));
export const brainFile = (key: string) => join(brainDir(key), "brain.md");
export const brainHistoryFile = (key: string) => join(brainDir(key), "history.jsonl");
export const brainMetaFile = (key: string) => join(brainDir(key), "meta.json");
/** Hook queue used while the host is down (§7.4 "Lifecycle hooks"). */
export const brainQueueFile = () => join(brainRoot(), "queue.jsonl");

function ensureDir(dir: string): string {
  try {
    mkdirSync(dir, { recursive: true, mode: BRAIN_DIR_MODE });
    chmodSync(dir, BRAIN_DIR_MODE); // mkdir's mode is ignored for an existing dir
  } catch (err) {
    throw new Error(`create brain dir ${dir}: ${(err as Error).message}`, { cause: err });
  }
  return dir;
}

/** Creates the brain root (0700) and returns it. */
export const ensureBrainRoot = () => ensureDir(brainRoot());

/** Creates the brain root and one project's dir (both 0700) and returns the project dir. */
export function ensureBrainDir(key: string): string {
  const dir = brainDir(key);
  ensureBrainRoot();
  return ensureDir(dir);
}
