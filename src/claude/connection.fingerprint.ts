import { sha256 } from "../storage/json.file.ts";
import type { ConnEntry, Fingerprint } from "./connections.types.ts";

// Masked identity of a token: enough to tell two tokens apart, never enough to use one. Server side only.

/** A token shorter than this shows no tail: four characters would give away too much of it. */
export const MIN_TAIL_TOKEN_CHARS = 12;
const TAIL_CHARS = 4;
const HASH_HEX_CHARS = 8;
/** The fingerprint of a login entry: it has no token, and its health follows the account, not a value. */
export const LOGIN_FP: Fingerprint = "login";

/** "…abcd·1a2b3c4d" (tail only when the token has at least MIN_TAIL_TOKEN_CHARS characters); "·1a2b3c4d" otherwise. */
export function fingerprint(token: string): Fingerprint {
  const tail = token.length >= MIN_TAIL_TOKEN_CHARS ? `…${token.slice(-TAIL_CHARS)}` : "";
  return `${tail}·${sha256(token).slice(0, HASH_HEX_CHARS)}`;
}

/**
 * Entry id → the first earlier entry with the same identity: the full sha256 of the token (never the token itself), or
 * the login. Entries without a token have no identity and are never duplicates.
 */
export function duplicatesOf(entries: readonly ConnEntry[]): Map<string, { id: string; name: string }> {
  const first = new Map<string, ConnEntry>();
  const out = new Map<string, { id: string; name: string }>();
  for (const e of entries) {
    const key = e.kind === "login" ? LOGIN_FP : e.token ? sha256(e.token) : null;
    if (key === null) continue;
    const orig = first.get(key);
    if (orig) out.set(e.id, { id: orig.id, name: orig.name });
    else first.set(key, e);
  }
  return out;
}

/** The fingerprint health is keyed on: the token's for a token entry, LOGIN_FP for a login, null for a token entry without one. */
export function entryFp(e: Pick<ConnEntry, "kind" | "token">): Fingerprint | null {
  if (e.kind === "login") return LOGIN_FP;
  return e.token ? fingerprint(e.token) : null;
}
