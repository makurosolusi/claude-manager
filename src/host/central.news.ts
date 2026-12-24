import type { Database } from "bun:sqlite";
import { maskText } from "../claude/secret.mask.ts";
import { FOLLOW_WINDOW_MS } from "../telegram/telegram.follow.ts";
import { shortLine } from "./central.overview.ts";
import type { CentralNews, CentralNewsReason, CentralNewsState } from "./host.types.ts";

// #508 News that did not go straight to Telegram (docs/plans/telegram-one-voice.md): every item is kept with its state and
// reason. Text is masked before it is stored. Waiting rows are never pruned.

export const NEWS_TEXT_MAX = 500;
export const NEWS_KEEP_MS = 30 * 24 * 3_600_000;
/** Newest rows in the owner's page. */
export const NEWS_PAGE_MAX = 30;
/** Lines per project Central reads. */
export const NEWS_HEADS_MAX = 5;

const COLS = `id, at, project_key AS projectKey, project, manager_id AS managerId, kind, text, state, reason, sent_at AS sentAt`;

export interface NewNews {
  at: number; projectKey: string; project: string; managerId: string; kind: string; text: string;
  state: CentralNewsState;
  reason?: CentralNewsReason | null;
  /** The same key never makes a second row. */
  dedupe?: string | null;
}

function prune(db: Database, now: number): void {
  db.query("DELETE FROM central_news WHERE state <> 'waiting' AND COALESCE(sent_at, at) < ?").run(now - NEWS_KEEP_MS);
}

/** Stores one item; returns its id, or null when its dedupe key is stored already. */
export function addNews(db: Database, n: NewNews): number | null {
  prune(db, n.at);
  const text = maskText(n.text.trim(), { prose: true }).text.slice(0, NEWS_TEXT_MAX);
  const row = db.query<{ id: number }, [number, string, string, string, string, string, string, string | null, string | null]>(`INSERT INTO central_news
    (at, project_key, project, manager_id, kind, text, state, reason, dedupe) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(dedupe) DO NOTHING RETURNING id`)
    .get(n.at, n.projectKey, shortLine(n.project), n.managerId, n.kind, text, n.state, n.reason ?? null, n.dedupe ?? null);
  return row?.id ?? null;
}

/**
 * Waiting rows first, then the rest, each newest first: an old held row never hides fresh news. The scope is required: a manager's read names its own
 * project; only Central and the owner pass "all".
 */
export function listNews(db: Database, now: number, scope: "all" | { projectKey: string }, limit = NEWS_PAGE_MAX): CentralNews[] {
  prune(db, now);
  const where = scope === "all" ? "" : "WHERE project_key = ?";
  const binds = scope === "all" ? [] : [scope.projectKey];
  return db.query<CentralNews, (string | number)[]>(`SELECT ${COLS} FROM central_news ${where}
    ORDER BY state = 'waiting' DESC, at DESC, id DESC LIMIT ?`).all(...binds, limit);
}

/** One project's latest items as "kind: first line", newest first. */
export function newsHeads(db: Database, projectKey: string, limit = NEWS_HEADS_MAX): string[] {
  return db.query<{ kind: string; text: string }, [string, number]>("SELECT kind, text FROM central_news WHERE project_key = ? ORDER BY id DESC LIMIT ?")
    .all(projectKey, limit).map((r) => `${r.kind}: ${r.text.split("\n", 1)[0]}`);
}

/** Every waiting row of every project, oldest first (the bundle). */
export const waitingNews = (db: Database): CentralNews[] =>
  db.query<CentralNews, []>(`SELECT ${COLS} FROM central_news WHERE state = 'waiting' ORDER BY at, id`).all();

/** Moves rows to another state; "bundled" also records `at` as when they were sent. */
export function markNews(db: Database, ids: readonly number[], to: { state: CentralNewsState; reason?: CentralNewsReason | null; at: number }): void {
  db.query("UPDATE central_news SET state = ?, reason = ?, sent_at = ? WHERE id IN (SELECT value FROM json_each(?))")
    .run(to.state, to.reason ?? null, to.state === "bundled" ? to.at : null, JSON.stringify(ids));
}

/** When the last bundle went out; null when none did. Read from the table, so a restart keeps it. */
export const lastBundleAt = (db: Database): number | null =>
  db.query<{ at: number | null }, []>("SELECT MAX(sent_at) AS at FROM central_news").get()!.at;

const NEGATED = /\b(jangan|don['’]?t|do not)\b/i;

const ASKING = /\b(kirim|kirimkan|kirimi|kirimin|kabari|kabarkan|laporkan|lapor|beritahu|beri\s+tahu|bagikan|tes|coba|send|share|tell|notify|ping|post|test)\b/i;
/** Newest mentions of Telegram read per question. */
const ASKED_ROWS_MAX = 50;

/**
 * Did the owner ask this manager to send something to Telegram? A clause of his captured messages asks when it names Telegram
 * with an asking word, and refuses when it names Telegram with "jangan"/"don't". The newest message of the follow window that
 * does either decides; merely mentioning Telegram does neither.
 */
export function ownerAsked(db: Database, managerId: string, now: number): boolean {
  const rows = db.query<{ text: string }, [string, number, number]>(`SELECT text FROM task_inbox
    WHERE manager_id = ? AND at >= ? AND text LIKE '%telegram%' ORDER BY at DESC, id DESC LIMIT ?`).all(managerId, now - FOLLOW_WINDOW_MS, ASKED_ROWS_MAX);
  for (const { text } of rows) {
    const clauses = text.split(/[.,;!?\n]+/).filter((c) => /telegram/i.test(c));
    if (clauses.some((c) => ASKING.test(c) && !NEGATED.test(c))) return true;
    if (clauses.some((c) => NEGATED.test(c))) return false;
  }
  return false;
}
