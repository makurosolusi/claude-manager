import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { atomicWrite } from "../server/workspace.atomic.ts";

/** The tool names the owner has already been shown, for the "new" marks. */
export const seenPath = () => join(appDir(), "tools-seen.json");

/** The saved names; null when nothing was saved yet (or the file is broken), so nothing counts as new. */
export function loadSeenNames(): Set<string> | null {
  try {
    const file = JSON.parse(readFileSync(seenPath(), "utf8")) as { v?: unknown; names?: unknown };
    if (file.v !== 1 || !Array.isArray(file.names)) throw new Error("not a seen-tools file");
    return new Set(file.names.filter((n): n is string => typeof n === "string"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`tools: ignoring ${seenPath()}: ${(err as Error).message}`);
    return null;
  }
}

export function saveSeenNames(names: readonly string[], now = new Date()): void {
  mkdirSync(appDir(), { recursive: true });
  atomicWrite(seenPath(), Buffer.from(JSON.stringify({ v: 1, names, at: now.toISOString() })), { mode: 0o600 });
}
