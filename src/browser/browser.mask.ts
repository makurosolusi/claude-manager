import { createHash, randomBytes } from "node:crypto";
import { MASK } from "./browser.secret.ts";
import type { StoredSession } from "./browser.registry.ts";

// Secrets typed in a session (--secret-env/--secret-stdin, or any text into a password field) stay masked in every
// later output of it. A CLI call is its own process, so what survives between calls is a salted hash and the length of
// each value, never the value: output is scanned for a window of that length with that hash. Nothing else goes to disk.

/** Shorter values are not remembered: they would shred ordinary output (the call that typed one still masks it). */
const MIN_REMEMBERED = 4;
const MAX_REMEMBERED = 20;
const SALT_BYTES = 16;
const HASH_LEN = 32;

/** What the session file keeps of typed secrets. */
export interface SecretVault {
  salt: string;
  items: { len: number; h: string }[];
}

const hashOf = (salt: string, value: string): string => createHash("sha256").update(salt).update("\0").update(value).digest("hex").slice(0, HASH_LEN);
/** The value as printed plain and as printed inside JSON text. */
const forms = (value: string): string[] => [...new Set([value, JSON.stringify(value).slice(1, -1)])];

/** Adds the values to the session record (under its lock), as salted hashes. */
export function rememberSecrets(s: StoredSession, values: string[]): void {
  const vault = s.secrets ?? { salt: randomBytes(SALT_BYTES).toString("hex"), items: [] };
  for (const f of values.filter((v) => v.length >= MIN_REMEMBERED).flatMap(forms)) {
    const h = hashOf(vault.salt, f);
    if (!vault.items.some((i) => i.h === h)) vault.items.push({ len: f.length, h });
  }
  vault.items = vault.items.slice(-MAX_REMEMBERED);
  s.secrets = vault;
}

/** The text with every remembered secret replaced by the mask; the text itself when the session has none. */
export function maskRemembered(vault: SecretVault | null | undefined, text: string): string {
  if (!vault?.items.length || !text) return text;
  const hashes = new Set(vault.items.map((i) => i.h));
  const hits: [number, number][] = [];
  for (const len of new Set(vault.items.map((i) => i.len))) {
    for (let at = 0; at + len <= text.length; at++) if (hashes.has(hashOf(vault.salt, text.slice(at, at + len)))) hits.push([at, at + len]);
  }
  if (!hits.length) return text;
  hits.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let out = "";
  let pos = 0;
  for (const [from, to] of hits) {
    if (from < pos) continue;
    out += text.slice(pos, from) + MASK;
    pos = to;
  }
  return out + text.slice(pos);
}
