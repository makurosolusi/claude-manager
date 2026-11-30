import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureHostDir, hostDir } from "./host.paths.ts";

// Managers the owner forgot: session id -> ISO time. Their transcripts stay and still look recent, so without this the
// page would list them as managers running in a terminal. Newest kept; only recent sessions are ever listed.

export const FORGOTTEN_MAX = 200;
let warned = "";
const forgottenPath = () => join(hostDir(), "forgotten.json");

/** The forgotten managers; none when the file is missing or unreadable (it only hides rows; the same problem is logged once, the list is polled). */
export function readForgotten(): Record<string, string> {
  try {
    const v: unknown = JSON.parse(readFileSync(forgottenPath(), "utf8"));
    return Object.fromEntries(Object.entries(v && typeof v === "object" ? v : {}).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch (err) {
    const text = `forgotten managers ${forgottenPath()}: ${(err as Error).message}`;
    if ((err as NodeJS.ErrnoException).code !== "ENOENT" && text !== warned) console.warn((warned = text));
    return {};
  }
}

/** Records that `id` was forgotten at `at`. */
export function markForgotten(id: string, at = new Date()): void {
  const { [id]: _old, ...rest } = readForgotten();
  ensureHostDir();
  const tmp = `${forgottenPath()}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(Object.fromEntries([...Object.entries(rest), [id, at.toISOString()]].slice(-FORGOTTEN_MAX)))}\n`, { mode: 0o600 });
  renameSync(tmp, forgottenPath());
}
