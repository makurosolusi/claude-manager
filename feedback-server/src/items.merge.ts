import type { Database } from "bun:sqlite";
import { writeAudit } from "./triage.audit.ts";

interface Source { id: number; project: string; status: string; title: string; body: string; count: number; created_at: number; cm_version: string; os: string; device: string }

export type MergeResult = { ok: true; merged: number; count: number } | { ok: false; code: "not-found" | "other-project"; error: string };

/** Thrown when an admin action would take a merged source out of the trash: its reports live on the target now. */
export class MergedSourceError extends Error {
  constructor(readonly ids: number[]) {
    super(`items ${ids.join(", ")} were merged into another item and cannot be restored`);
  }
}

/** Throws MergedSourceError when any of `ids` is a trashed merge source. Call before an update that would leave the trash. */
export function assertNotMerged(db: Database, ids: number[]): void {
  const marks = ids.map(() => "?").join(",");
  const hit = (db.query(`SELECT id FROM feedback WHERE status = 'trashed' AND merged_into IS NOT NULL AND id IN (${marks})`).all(...ids) as { id: number }[]).map((r) => r.id);
  if (hit.length) throw new MergedSourceError(hit);
}

/**
 * Folds `ids` into `into`: counts add up, the sources' own reports and occurrences become occurrences of `into`, the newest
 * title and body win (the target's replaced text is kept as an occurrence, so no text is lost), and the sources go to the trash
 * marked `merged_into` (they cannot be restored). One transaction; audited once.
 * Items missing, already trashed or in another project are refused (nothing changes then).
 */
export function mergeItems(db: Database, into: number, ids: number[], now = Date.now()): MergeResult {
  return db.transaction((): MergeResult => {
    const target = db.query("SELECT id, project, status, title, body, count, created_at, cm_version, os, device FROM feedback WHERE id = ?").get(into) as Source | null;
    if (!target || target.status === "trashed") return { ok: false, code: "not-found", error: "the item to merge into was not found" };
    const marks = ids.map(() => "?").join(",");
    const sources = db.query(`SELECT id, project, status, title, body, count, created_at, cm_version, os, device FROM feedback WHERE status <> 'trashed' AND id IN (${marks}) ORDER BY created_at`).all(...ids) as Source[];
    if (sources.length !== ids.length) return { ok: false, code: "not-found", error: "some items were not found or are in the trash" };
    if (sources.some((s) => s.project !== target.project)) return { ok: false, code: "other-project", error: "items of different projects cannot be merged" };

    const newest = sources.reduce((a, s) => (s.created_at > a.created_at ? s : a), target);
    const total = target.count + sources.reduce((n, s) => n + s.count, 0);
    // The sources' reports stay visible as occurrences (without a client id, so retries of the originals still dedupe on the old rows).
    const addOcc = db.query("INSERT INTO occurrence (feedback_id, body, cm_version, os, device, created_at) VALUES (?,?,?,?,?,?)");
    for (const s of sources) addOcc.run(into, s.body, s.cm_version, s.os, s.device, s.created_at);
    // The target's own text is about to be replaced: keep it, title included, as an occurrence.
    if (newest.id !== target.id) addOcc.run(into, `${target.title}\n\n${target.body}`.trim(), target.cm_version, target.os, target.device, target.created_at);
    db.query(`UPDATE occurrence SET feedback_id = ? WHERE feedback_id IN (${marks})`).run(into, ...ids);
    db.query("UPDATE feedback SET title = ?, body = ?, count = ?, group_id = COALESCE(group_id, id), updated_at = ? WHERE id = ?").run(newest.title, newest.body, total, now, into);
    db.query(`UPDATE feedback SET group_id = (SELECT group_id FROM feedback WHERE id = ?), merged_into = ?, trashed_from = status, status = 'trashed', trashed_at = ?, claimed_by = NULL, claimed_at = NULL, updated_at = ? WHERE id IN (${marks})`).run(into, into, now, now, ...ids);
    writeAudit(db, "admin", into, "merge", { ids, count: total, titleFrom: newest.id }, now);
    return { ok: true, merged: sources.length, count: total };
  })();
}
