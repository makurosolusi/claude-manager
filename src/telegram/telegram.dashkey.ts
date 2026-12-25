import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { telegramDir } from "./telegram.db.ts";

// The dashboard key (H3): a random value the host writes at every boot into the telegram folder (0600), which agents
// cannot read. The dashboard server reads it and passes it with the dashboard-only verbs (pair, confirm, unpair, token),
// so a raw socket call from an agent cannot pair or swap the token even though it can reach the socket.
// Limit: agents run as the same OS user, so the file mode alone does not stop them; the key holds only as long as the
// agent gate (policy deny on the telegram folder) keeps agents from reading it. A same-user process outside Claude Code
// can read it, as it can the dashboard token (src/policy/policy.owner.ts).

const KEY_BYTES = 32;

/** Where the host writes the key. */
export const dashboardKeyPath = () => join(telegramDir(), "dashboard.key");

/** Writes a fresh random key (dir 0700, file 0600, atomic rename) and returns it. */
export function writeDashboardKey(path = dashboardKeyPath()): string {
  assertTestWriteSafe(path);
  const key = randomBytes(KEY_BYTES).toString("base64url");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  chmodSync(dirname(path), 0o700);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, key, { mode: 0o600 });
  renameSync(tmp, path);
  return key;
}

/** The key a host wrote last; null when there is none (no host ran yet, or it could not write one). */
export async function readDashboardKey(path = dashboardKeyPath()): Promise<string | null> {
  const f = Bun.file(path);
  if (!(await f.exists())) return null;
  return (await f.text()).trim() || null;
}

const digest = (v: string) => createHash("sha256").update(v).digest();

/** Constant-time match of `given` against the key; anything that is not a non-empty string fails. */
export function keyMatches(key: string, given: unknown): boolean {
  return typeof given === "string" && given.length > 0 && timingSafeEqual(digest(key), digest(given));
}

/** Socket status of a dashboard-only verb called without the dashboard key. */
const DASHBOARD_ONLY_STATUS = 403;

/** Dashboard-only verbs (H3): 403 unless the call carries this boot's dashboard key; the key is never echoed. */
export function requireDashboardKey(dashKey: string, args: { key?: unknown } | undefined): void {
  if (!keyMatches(dashKey, args?.key)) throw new CliError("only the dashboard can do this (Settings > Telegram)", DASHBOARD_ONLY_STATUS, "invalid", "dashboard-only");
}

/** This boot's dashboard key: `given` (one the host already made, or a test's) or a fresh one in `dashboard.key`; when that write fails, one nobody holds. */
export function bootDashboardKey(log: (line: string) => void, given?: string): string {
  if (given) return given;
  try {
    return writeDashboardKey();
  } catch (err) {
    // Without a key file no caller passes `requireDashboardKey`: the dashboard-only verbs answer 403 until the next boot.
    log(`telegram: writing the dashboard key failed; pairing and token changes are refused: ${err instanceof Error ? err.message : String(err)}`);
    return randomUUID();
  }
}
