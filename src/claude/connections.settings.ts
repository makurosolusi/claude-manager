import { readFileSync } from "node:fs";
import { CONNECTION_ENV_NAMES } from "./connection.env.names.ts";
import { settingsFiles } from "./claude.paths.ts";
import type { SettingsEnvFinding } from "./connections.types.ts";

// Claude settings files that set a connection variable under `env`. Claude Code applies settings env inside the child
// over the env claude-manager passes, so such a value silently defeats the connection list and its failover.

const ABSENT = new Set(["ENOENT", "ENOTDIR"]);

/** Every user/project/local settings file (for `cwd`, or user only when null) that defines a connection variable; names only. */
export function settingsEnvFindings(cwd: string | null): SettingsEnvFinding[] {
  const out: SettingsEnvFinding[] = [];
  for (const f of settingsFiles(cwd, () => [])) {
    if (f.scope === "managed") continue;
    let text: string;
    try {
      text = readFileSync(f.path, "utf8");
    } catch (err) {
      if (ABSENT.has((err as NodeJS.ErrnoException).code ?? "")) continue;
      throw new Error(`cannot read ${f.path} to check for connection overrides: ${(err as Error).message}`, { cause: err });
    }
    let env: unknown;
    try {
      env = (JSON.parse(text) as { env?: unknown }).env;
    } catch {
      continue; // broken JSON: Claude Code reports a broken settings file itself and applies nothing from it
    }
    if (typeof env !== "object" || env === null) continue;
    const names = CONNECTION_ENV_NAMES.filter((k) => Object.hasOwn(env, k));
    if (names.length) out.push({ scope: f.scope, path: f.path, names });
  }
  return out;
}
