import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";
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

/** The key the running host wrote; null when there is none (the host is down or never started Telegram). */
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
