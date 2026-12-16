import { createHash, timingSafeEqual } from "node:crypto";
import type { Config } from "./config.ts";

export type Identity = { role: "admin" } | { role: "device"; name: string };

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Constant-time string equality (both sides hashed to equal length first). */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}

/** Resolves a `Bearer` header to an identity; checks every token so timing does not reveal which one matched. */
export function identify(header: string | undefined | null, cfg: Config): Identity | null {
  const m = /^Bearer (\S+)$/.exec(header ?? "");
  if (!m) return null;
  const given = m[1]!;
  let found: Identity | null = safeEqual(given, cfg.adminToken) ? { role: "admin" } : null;
  for (const [token, name] of cfg.devices) if (safeEqual(given, token) && !found) found = { role: "device", name };
  return found;
}
