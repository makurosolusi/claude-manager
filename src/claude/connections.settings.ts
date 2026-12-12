import { readFileSync } from "node:fs";
import { CONNECTION_ENV_NAMES } from "./connection.env.names.ts";
import { settingsFiles } from "./claude.paths.ts";
import type { SettingsEnvFinding } from "./connections.types.ts";

// Claude settings files that set a connection variable under `env`. Claude Code applies settings env inside the child
// over the env claude-manager passes, so such a value silently defeats the connection list and its failover.

/** Every user/project/local settings file (for `cwd`, or user only when null) that defines a connection variable; names only. */
export function settingsEnvFindings(cwd: string | null): SettingsEnvFinding[] {
  const out: SettingsEnvFinding[] = [];
  for (const f of settingsFiles(cwd, () => [])) {
    if (f.scope === "managed") continue;
    let env: unknown;
    try {
      env = (JSON.parse(readFileSync(f.path, "utf8")) as { env?: unknown }).env;
    } catch {
      continue; // missing or broken file: Claude Code reports a broken settings file itself; nothing set here
    }
    if (typeof env !== "object" || env === null) continue;
    const names = CONNECTION_ENV_NAMES.filter((k) => Object.hasOwn(env, k));
    if (names.length) out.push({ scope: f.scope, path: f.path, names });
  }
  return out;
}
