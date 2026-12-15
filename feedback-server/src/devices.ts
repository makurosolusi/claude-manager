import type { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";

// Devices an admin enrolled over the API (POST /v1/devices). Only a sha256 hash of each token is stored; the token itself is
// answered once, at enrollment. Devices listed in FEEDBACK_DEVICE_TOKENS keep working alongside these.

/** 32 random bytes: 43 base64url characters, far above MIN_TOKEN_LENGTH. */
const TOKEN_BYTES = 32;
/** Device names as config.ts accepts them in FEEDBACK_DEVICE_TOKENS. */
export const DEVICE_NAME_RE = /^[A-Za-z0-9._-]{1,40}$/;

export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

/** Makes a new token for `name` and stores its hash; enrolling a name again replaces its old token. Answers the token once. */
export function enrollDevice(db: Database, name: string, now = Date.now()): string {
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  db.query("INSERT INTO device (name, token_hash, created_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET token_hash = excluded.token_hash, created_at = excluded.created_at")
    .run(name, hashToken(token), now);
  return token;
}

/** The enrolled device name holding `token`, or null. The lookup is by hash, so timing reveals nothing about the token. */
export function enrolledDevice(db: Database, token: string): string | null {
  const row = db.query("SELECT name FROM device WHERE token_hash = ?").get(hashToken(token)) as { name: string } | null;
  return row?.name ?? null;
}
