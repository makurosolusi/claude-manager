import type { Database } from "bun:sqlite";
import { createHash, timingSafeEqual } from "node:crypto";
import type { Config } from "./config.ts";
import { enrolledDevice } from "./devices.ts";
import { findReader } from "./tokens.store.ts";

export type Identity = { role: "admin" } | { role: "reader"; name: string; projects: string[] } | { role: "device"; name: string };

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Constant-time string equality (both sides hashed to equal length first). */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}

/**
 * Resolves a `Bearer` header to an identity: the admin token, a legacy env device token (every one is compared so timing does
 * not reveal which matched), then hash lookups for reader tokens and old enrolled devices.
 */
export function identify(header: string | undefined | null, cfg: Config, db: Database): Identity | null {
  const m = /^Bearer (\S+)$/.exec(header ?? "");
  if (!m) return null;
  const given = m[1]!;
  let found: Identity | null = safeEqual(given, cfg.adminToken) ? { role: "admin" } : null;
  for (const [token, name] of cfg.devices) if (safeEqual(given, token) && !found) found = { role: "device", name };
  if (found) return found;
  const reader = findReader(db, given);
  if (reader) return { role: "reader", name: reader.name, projects: reader.projects };
  const device = enrolledDevice(db, given);
  return device ? { role: "device", name: device } : null;
}
