import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureHostDir, hostDir } from "./host.paths.ts";

// Double-writer guard data (PLAN/10 §6.3). Light on purpose: the PreToolUse hook imports this on its fast path.

/** sessionId -> pid of the host that owns it. */
export type OwnedMap = Record<string, number>;

/** The env var a host child carries with its own session id. */
export const HOST_SESSION_ENV = "CLAUDE_MANAGER_HOST_SESSION";

export const ownedPath = () => join(hostDir(), "owned.json");

let cache: { path: string; key: string; map: OwnedMap } | null = null;

/**
 * Host-owned sessions; a missing file is empty. Cached by inode + mtime + size, which helps long-running callers (the
 * host, the dashboard) that read it repeatedly; each hook call is a new process, so the hook always parses once.
 */
export function readOwned(path = ownedPath()): OwnedMap {
  const st = statSync(path, { throwIfNoEntry: false });
  if (!st) return {};
  const key = `${st.ino}:${st.mtimeMs}:${st.size}`;
  if (cache?.path === path && cache.key === key) return cache.map;
  let v: unknown;
  try {
    v = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`read host-owned sessions ${path}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`invalid host-owned sessions in ${path}: expected an object`);
  const map: OwnedMap = {};
  for (const [id, pid] of Object.entries(v)) if (typeof pid === "number") map[id] = pid;
  cache = { path, key, map };
  return map;
}

/** Replaces owned.json (atomic, 0600). */
export function writeOwned(map: OwnedMap, path = ownedPath()): void {
  ensureHostDir();
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(map)}\n`, { mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write host-owned sessions ${path}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
}

/** True when the host owns `sessionId` and this process is not that host child (a terminal `claude --resume`). */
export function isHostOwnedElsewhere(sessionId: string, env: Record<string, string | undefined> = process.env, path = ownedPath()): boolean {
  if (!sessionId) return false;
  return Object.hasOwn(readOwned(path), sessionId) && env[HOST_SESSION_ENV] !== sessionId;
}

/** `isHostOwnedElsewhere` that never throws: an unreadable owned.json comes back as `error` so the caller picks fail-open or fail-closed. */
export function isHostOwnedElsewhereSafe(
  sessionId: string,
  env: Record<string, string | undefined> = process.env,
  path = ownedPath(),
): { owned: boolean; error?: string } {
  try {
    return { owned: isHostOwnedElsewhere(sessionId, env, path) };
  } catch (err) {
    return { owned: false, error: err instanceof Error ? err.message : String(err) };
  }
}
