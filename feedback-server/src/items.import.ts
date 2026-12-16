import type { Database } from "bun:sqlite";
import { parseImportItem, type ImportItem } from "./validate.items.ts";

export interface ImportCounts { added: number; skipped: number; invalid: number }

/** Splits an import body into entries: a JSON array, or one JSON value per non-blank line (NDJSON). A bad line becomes `undefined`. Null when the body is not an array and has no lines. */
export function splitImport(text: string): unknown[] | null {
  const t = text.trim();
  if (!t) return null;
  if (t.startsWith("[")) {
    try {
      const v = JSON.parse(t) as unknown;
      return Array.isArray(v) ? v : null;
    } catch {
      return null;
    }
  }
  return t.split("\n").filter((l) => l.trim()).map((l) => {
    try { return JSON.parse(l) as unknown; } catch { return undefined; }
  });
}

/** True when `x` is already stored: the same clientId, or (without one) the same exported id with the same title and creation time. */
function stored(db: Database, x: ImportItem): boolean {
  if (x.clientId) return db.query("SELECT 1 FROM feedback WHERE client_id = ?").get(x.clientId) !== null;
  return x.exportId !== null && x.createdAt !== null && db.query("SELECT 1 FROM feedback WHERE id = ? AND title = ? AND created_at = ?").get(x.exportId, x.title, x.createdAt) !== null;
}

/** Imports the entries in one transaction (the caller enforces IMPORT_MAX). Items always get a new id; duplicates are skipped, bad entries counted. */
export function importItems(db: Database, entries: unknown[], now = Date.now()): ImportCounts {
  const counts: ImportCounts = { added: 0, skipped: 0, invalid: 0 };
  const insert = db.query(`INSERT INTO feedback (kind, title, body, cm_version, os, device, fingerprint, client_id, project, machine, status, note, count, labels,
    claimed_by, claimed_at, trashed_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  db.transaction(() => {
    for (const entry of entries) {
      const p = parseImportItem(entry);
      if (!p.ok) { counts.invalid++; continue; }
      const x = p.value;
      if (stored(db, x)) { counts.skipped++; continue; }
      const created = x.createdAt ?? now;
      insert.run(x.kind, x.title, x.body, x.cmVersion, x.os, x.device, x.fingerprint, x.clientId, x.project, x.machine, x.status, x.note, x.count, JSON.stringify(x.labels),
        x.claimedBy, x.claimedAt ?? (x.claimedBy ? created : null), x.status === "trashed" ? (x.trashedAt ?? now) : null, created, x.updatedAt ?? created);
      counts.added++;
    }
  })();
  return counts;
}
