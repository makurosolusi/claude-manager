import type { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { LAST_USED_GRANULARITY_MS } from "./config.ts";
import { hashToken } from "./devices.ts";

/** 32 random bytes: 43 base64url characters. */
const TOKEN_BYTES = 32;
/** Prefix so a leaked token is recognisable in a scan. */
const TOKEN_PREFIX = "cmr_";

export interface ReaderToken { id: number; name: string; projects: string[] }

export interface TokenInfo extends ReaderToken { createdAt: number; lastUsedAt: number | null; revokedAt: number | null }

/** The active reader token holding `token` (looked up by hash), stamping its last use at most once a minute. */
export function findReader(db: Database, token: string, now = Date.now()): ReaderToken | null {
  const row = db.query("SELECT id, name, projects, last_used_at FROM reader_token WHERE token_hash = ? AND revoked_at IS NULL").get(hashToken(token)) as { id: number; name: string; projects: string; last_used_at: number | null } | null;
  if (!row) return null;
  if (row.last_used_at === null || now - row.last_used_at >= LAST_USED_GRANULARITY_MS) db.query("UPDATE reader_token SET last_used_at = ? WHERE id = ?").run(now, row.id);
  return { id: row.id, name: row.name, projects: JSON.parse(row.projects) as string[] };
}

/** Makes a reader token; only its hash is stored, so the returned token is the one and only copy. Null when the name exists. */
export function createReaderToken(db: Database, name: string, projects: string[], now = Date.now()): { id: number; token: string } | null {
  if (db.query("SELECT 1 FROM reader_token WHERE name = ?").get(name)) return null;
  const token = TOKEN_PREFIX + randomBytes(TOKEN_BYTES).toString("base64url");
  const r = db.query("INSERT INTO reader_token (name, token_hash, projects, created_at) VALUES (?,?,?,?)").run(name, hashToken(token), JSON.stringify(projects), now);
  return { id: Number(r.lastInsertRowid), token };
}

/** All tokens, newest first, without any secret. */
export function listReaderTokens(db: Database): TokenInfo[] {
  const rows = db.query("SELECT id, name, projects, created_at, last_used_at, revoked_at FROM reader_token ORDER BY id DESC").all() as { id: number; name: string; projects: string; created_at: number; last_used_at: number | null; revoked_at: number | null }[];
  return rows.map((r) => ({ id: r.id, name: r.name, projects: JSON.parse(r.projects) as string[], createdAt: r.created_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at }));
}

/** Revokes a token, releases the items it claimed and drops its ownerships, all or nothing. False when unknown or already revoked. */
export function revokeReaderToken(db: Database, id: number, now = Date.now()): boolean {
  return db.transaction(() => {
    const row = db.query("SELECT name FROM reader_token WHERE id = ? AND revoked_at IS NULL").get(id) as { name: string } | null;
    if (!row) return false;
    db.query("UPDATE reader_token SET revoked_at = ? WHERE id = ?").run(now, id);
    db.query("UPDATE feedback SET status = 'new', claimed_by = NULL, claimed_at = NULL, updated_at = ? WHERE status = 'claimed' AND claimed_by = ?").run(now, row.name);
    db.query("DELETE FROM project_owner WHERE token_name = ?").run(row.name);
    return true;
  })();
}

/** Token names that own `project`. */
export function ownersOf(db: Database, project: string): string[] {
  return (db.query("SELECT token_name FROM project_owner WHERE project = ? ORDER BY token_name").all(project) as { token_name: string }[]).map((r) => r.token_name);
}

/** Every project with owners, as a project to token names map. */
export function ownerMap(db: Database): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const r of db.query("SELECT project, token_name FROM project_owner ORDER BY project, token_name").all() as { project: string; token_name: string }[]) (out[r.project] ??= []).push(r.token_name);
  return out;
}

/** Replaces the owners of a project. Returns the unknown token names (nothing is written then). */
export function setOwners(db: Database, project: string, names: string[], now = Date.now()): string[] {
  return db.transaction(() => {
    const known = new Set((db.query("SELECT name FROM reader_token WHERE revoked_at IS NULL").all() as { name: string }[]).map((r) => r.name));
    const unknown = names.filter((n) => !known.has(n));
    if (unknown.length) return unknown;
    db.query("DELETE FROM project_owner WHERE project = ?").run(project);
    for (const n of names) db.query("INSERT INTO project_owner (project, token_name, created_at) VALUES (?,?,?)").run(project, n, now);
    return [];
  })();
}
