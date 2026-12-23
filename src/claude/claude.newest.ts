import { readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";

// Several Claude Code versions on this computer: which one the host picked over PATH's, or that the owner undid that.
// Kept on disk so every process (host, server, CLI) runs the same one. PATH and the installs are never changed.

/**
 * `path` runs instead of `from`, the one on PATH, since `at` (ISO; missing in files written before it was kept);
 * `off`: the owner wants PATH's and nothing is picked again.
 */
export type ClaudeNewest = { path: string; from: string; fromVersion: string | null; at?: string } | { off: true };

const file = () => join(appDir(), "claude-newest.json");

export function readNewest(): ClaudeNewest | null {
  try {
    const v = JSON.parse(readFileSync(file(), "utf8")) as ClaudeNewest;
    return "off" in v || typeof v.path === "string" ? v : null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.error(`claude-manager: reading ${file()} failed, using PATH's Claude Code: ${(err as Error).message}`);
    return null;
  }
}

export function writeNewest(choice: ClaudeNewest | null): void {
  if (!choice) return rmSync(file(), { force: true });
  mkdirSync(appDir(), { recursive: true });
  writeFileSync(file(), JSON.stringify(choice));
}
