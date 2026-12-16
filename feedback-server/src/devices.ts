import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";

// Legacy per-device send tokens. Submit is open now, so these only fill the machine name; nothing creates them any more.
// The `device` table stays because a live database may hold rows (migration 3) and a rollback binary reads it.

/** Hex sha256 of a token; every stored token is kept as this hash only. */
export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

/** The legacy device name holding `token`, or null. The lookup is by hash, so timing reveals nothing about the token. */
export function enrolledDevice(db: Database, token: string): string | null {
  const row = db.query("SELECT name FROM device WHERE token_hash = ?").get(hashToken(token)) as { name: string } | null;
  return row?.name ?? null;
}
