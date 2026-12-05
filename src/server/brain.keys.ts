import { readdirSync } from "node:fs";
import { worktreeOf } from "../brain/brain.names.ts";
import { BRAIN_KEY_RE, brainRoot } from "../brain/brain.paths.ts";
import { isPrivacy } from "./privacy.state.ts";

// Brain keys spell out the project path (`-Users-me-acme`), so in privacy mode the page gets an id instead: `h` and 16
// hex of the key's hash. It stays in the key alphabet (routes, URLs) and is the same in every process, so a link keeps
// working after a restart: an id this process never handed out is found by hashing the brains on disk.

const ID_RE = /^h[0-9a-f]{16}$/;
const ids = new Map<string, string>();
const hashOf = (key: string) => `h${new Bun.CryptoHasher("sha256").update(`brain:${key}`).digest("hex").slice(0, 16)}`;

/** The key as the page may see it: unchanged outside privacy mode, else its id. */
export function pageKey(key: string): string {
  if (!isPrivacy()) return key;
  const id = hashOf(key);
  ids.set(id, key);
  return id;
}

/** Brain dir names, plus the parents of worktree brains (a parent may have no brain of its own yet). */
function knownKeys(): string[] {
  let names: string[];
  try {
    names = readdirSync(brainRoot()).filter((n) => BRAIN_KEY_RE.test(n));
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    throw new Error(`resolve brain id: list ${brainRoot()}: ${(err as Error).message}`, { cause: err });
  }
  return [...names, ...names.flatMap((n) => worktreeOf(n)?.parent ?? [])];
}

/** The key a page id stands for; a raw key passes through (a tab opened before privacy mode). An unknown id stays as is, which is no brain. */
export function keyOfPage(id: string): string {
  if (!ID_RE.test(id)) return id;
  const known = ids.get(id) ?? knownKeys().find((k) => hashOf(k) === id);
  if (known) ids.set(id, known);
  return known ?? id;
}
