import type { Database } from "bun:sqlite";

export interface Seed { kind?: string; title?: string; body?: string; project?: string; machine?: string; status?: string; labels?: string[]; count?: number; createdAt?: number; updatedAt?: number; clientId?: string | null; trashedAt?: number | null; trashedFrom?: string | null }

let n = 0;
/** Inserts one feedback row directly (the public submit is rate limited); returns its id. */
export function seed(db: Database, s: Seed = {}): number {
  n++;
  const created = s.createdAt ?? 1000 + n;
  const r = db.query(`INSERT INTO feedback (kind, title, body, cm_version, os, device, fingerprint, client_id, project, machine, status, labels, count, trashed_at, trashed_from, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(s.kind ?? "bug", s.title ?? `item ${n}`, s.body ?? "body", "1", "x", "phone", `fp-${n}-${Math.floor(Math.random() * 1e9)}`, s.clientId ?? null, s.project ?? "", s.machine ?? "", s.status ?? "new",
      JSON.stringify(s.labels ?? []), s.count ?? 1, s.trashedAt ?? null, s.trashedFrom ?? null, created, s.updatedAt ?? created);
  return Number(r.lastInsertRowid);
}
