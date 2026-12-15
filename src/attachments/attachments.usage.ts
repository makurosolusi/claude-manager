import { attachmentsDb } from "./attachments.store.ts";

// What the stored images take, for the storage views: by the live links, so an image two chats show counts once per chat
// and once in a total. A chat is a session id; a project is the list of its sessions.

/** Count and bytes of distinct images. */
export interface ImageUsage { count: number; bytes: number }

/** The blobs a live chat still references (a row in the live table): never to be deleted. */
export const liveShas = (db = attachmentsDb()): Set<string> =>
  new Set(db.query<{ sha: string }, []>("SELECT DISTINCT sha FROM message_attachments").all().map((r) => r.sha));

/** Distinct images the given sessions link to (one chat: `[id]`; a project: its sessions). */
export function usageOfSessions(sessions: readonly string[], db = attachmentsDb()): ImageUsage {
  return db.query<ImageUsage, [string]>(`SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes FROM (SELECT DISTINCT m.sha, m.bytes FROM message_attachments m
    JOIN attachment_links l ON l.uuid = m.uuid WHERE l.session_id IN (SELECT value FROM json_each(?)))`).get(JSON.stringify(sessions))!;
}

/** Distinct images per linked session, in one query. */
export function usageBySession(db = attachmentsDb()): Map<string, ImageUsage> {
  const rows = db.query<ImageUsage & { session_id: string }, []>(`SELECT session_id, COUNT(*) AS count, SUM(bytes) AS bytes FROM (SELECT DISTINCT l.session_id, m.sha, m.bytes
    FROM attachment_links l JOIN message_attachments m ON m.uuid = l.uuid) GROUP BY session_id`).all();
  return new Map(rows.map((r) => [r.session_id, { count: r.count, bytes: r.bytes }]));
}
