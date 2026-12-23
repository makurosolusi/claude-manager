import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { SESSION_STATUS_MIN } from "../server/dashboard.types.ts";
import { keepSpend } from "./budget.repository.ts";

/** Most session ids one archive / forget call may name. */
export const MAX_SESSION_IDS = 500;
/** Longest accepted session id, in characters. */
export const MAX_SESSION_ID_CHARS = 200;

/**
 * Tables whose rows belong to one session through `session_id`; forget deletes from each (sessions itself is keyed by `id`).
 * policy_decisions is left out on purpose: it is the owner's audit trail of hook decisions, with its own retention
 * (POLICY_AUDIT_DAYS / max rows), and forgetting usage history must not erase what the policy allowed or blocked.
 */
const SESSION_TABLES = ["requests", "agents", "tool_calls", "prompts", "compactions"] as const;
const MINUTE_MS = 60_000;

const IDS = "SELECT value FROM json_each($ids)";
const HAS_REQUESTS = (alias: string) => `EXISTS (SELECT 1 FROM requests rq WHERE rq.session_id = ${alias}.id)`;
/** 1 when session `alias` is archived by hand and has had no activity since: new activity after `archived_at` brings it back. */
export const MANUAL_SQL = (alias: string) => `(${alias}.archived_at IS NOT NULL AND ${alias}.archived_at >= COALESCE(${alias}.last_ts, ''))`;
/** 1 when session `alias` counts as archived: archived by hand (and quiet since), or empty while `$archiveEmpty` is 1. */
export const ARCHIVED_SQL = (alias: string) => `(${MANUAL_SQL(alias)} OR ($archiveEmpty AND NOT ${HAS_REQUESTS(alias)}))`;
/** Forget refused: some ids are not archived (or unknown); nothing was deleted. */
export class NotArchivedError extends CliError {
  constructor(readonly ids: string[], message = `only archived sessions can be forgotten; not archived: ${ids.join(", ")}`) {
    super(message, 1, "conflict");
  }
}

/** Forget refused: some ids are archived only because they are empty, yet active within the idle window, so they may still be starting. */
export class StillActiveError extends NotArchivedError {
  constructor(ids: string[]) {
    super(ids, `empty sessions active in the last ${SESSION_STATUS_MIN.idle} minutes may still be starting; archive them by hand first to forget them: ${ids.join(", ")}`);
  }
}

/** Validates a list of session ids (non-empty strings up to MAX_SESSION_ID_CHARS); deduplicated. */
export function sessionIds(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new CliError(`${label}: expected an array of session ids`);
  for (const id of value) {
    if (typeof id !== "string" || id === "" || id.length > MAX_SESSION_ID_CHARS) {
      throw new CliError(`${label}: each session id must be a non-empty string of at most ${MAX_SESSION_ID_CHARS} characters`);
    }
  }
  return [...new Set(value as string[])];
}

/** Throws unless `count` ids fit the per-call cap. */
export function assertIdCount(count: number): void {
  if (count > MAX_SESSION_IDS) throw new CliError(`at most ${MAX_SESSION_IDS} session ids per call (got ${count})`);
}

const run = (db: Database, sql: string, params: Record<string, string | number | null>) => db.query(sql).run(params).changes;

/** Marks sessions not archived by hand archived; returns how many changed (unknown ids and ones already archived by hand count 0). A stale mark (activity since) is renewed. */
export function archiveSessions(db: Database, ids: readonly string[], now = new Date()): number {
  return run(db, `UPDATE sessions SET archived_at = $at WHERE NOT ${MANUAL_SQL("sessions")} AND id IN (${IDS})`, { ids: JSON.stringify(ids), at: now.toISOString() });
}

/** Clears the manual archive mark; returns how many changed. An empty session stays archived while the empty rule is on. */
export function unarchiveSessions(db: Database, ids: readonly string[]): number {
  return run(db, `UPDATE sessions SET archived_at = NULL WHERE archived_at IS NOT NULL AND id IN (${IDS})`, { ids: JSON.stringify(ids) });
}

/** Ids from `ids` that are not currently archived, unknown ids included, in input order. */
export function notArchived(db: Database, ids: readonly string[], archiveEmpty: boolean): string[] {
  const archived = new Set(
    db
      .query<{ id: string }, Record<string, string | number>>(`SELECT s.id FROM sessions s WHERE s.id IN (${IDS}) AND ${ARCHIVED_SQL("s")}`)
      .all({ ids: JSON.stringify(ids), archiveEmpty: archiveEmpty ? 1 : 0 })
      .map((r) => r.id),
  );
  return ids.filter((id) => !archived.has(id));
}

/**
 * Deletes archived sessions and every row keyed by them, then records the ids in forgotten_sessions so sync skips them;
 * one transaction, all or nothing. Transcript files are never touched. Throws NotArchivedError when any id is not archived.
 */
export function forgetSessions(db: Database, ids: readonly string[], archiveEmpty: boolean, now = new Date()): number {
  return db.transaction(() => {
    const refused = notArchived(db, ids, archiveEmpty);
    if (refused.length) throw new NotArchivedError(refused);
    const params = { ids: JSON.stringify(ids) };
    // Archived but not by hand = archived by the empty rule. A session in its first turn has no requests yet; forgetting
    // it would drop all of its later activity for good.
    const active = db
      .query<{ id: string }, Record<string, string>>(`SELECT s.id FROM sessions s WHERE s.id IN (${IDS}) AND NOT ${MANUAL_SQL("s")} AND s.last_ts >= $cut`)
      .all({ ...params, cut: new Date(now.getTime() - SESSION_STATUS_MIN.idle * MINUTE_MS).toISOString() })
      .map((r) => r.id);
    if (active.length) throw new StillActiveError(active);
    keepSpend(db, ids, now); // what it cost stays in the totals the limits are held against
    for (const table of SESSION_TABLES) run(db, `DELETE FROM ${table} WHERE session_id IN (${IDS})`, params);
    const forgotten = run(db, `DELETE FROM sessions WHERE id IN (${IDS})`, params);
    run(db, `INSERT OR IGNORE INTO forgotten_sessions (id, forgotten_at) SELECT value, $at FROM json_each($ids)`, { ...params, at: now.toISOString() });
    return forgotten;
  })();
}

/** Every forgotten session id; sync reloads it inside each file's transaction. */
export const forgottenIds = (db: Database): Set<string> =>
  new Set(db.query<{ id: string }, []>("SELECT id FROM forgotten_sessions").all().map((r) => r.id));
