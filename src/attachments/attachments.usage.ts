import { readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { CliError } from "../cli.error.ts";
import { walkSize } from "../machine/disk.walk.ts";
import { TRASH_KEEP_DAYS } from "../server/workspace.chats.trash.ts";
import { attachmentsDb, attachmentsDir, blobsDir } from "./attachments.store.ts";
import { thumbTotals } from "./attachments.thumbs.ts";
import { SHA256_KEY } from "./attachments.types.ts";
import { ORPHAN_KEEP_DAYS, type FileTotals, type Page, type StorageGroup, type StorageItem, type StorageSummary } from "./storage.types.ts";

// What the stored images take, for the storage views: by the live links, so an image two chats show counts once per chat
// and once in a total. A chat is a session id; a project is the list of its sessions.

/** Count and bytes of distinct images. */
export interface ImageUsage { count: number; bytes: number }
type GroupUsage = ImageUsage & { lastAt: number };

/** What the caller knows of a chat (session): its project folder, title and dashboard chat id. */
export interface SessionInfo { root: string | null; title: string; managerId?: string }
/** Looks up many sessions at once (one query on the caller's side); a session it does not know is left out. */
export type SessionLookup = (sessionIds: readonly string[]) => Map<string, SessionInfo>;

/** Default and largest page of the storage lists. */
export const STORAGE_PAGE = 50;
export const STORAGE_PAGE_MAX = 100;
/** The group key of chats whose project is unknown. */
export const UNKNOWN_PROJECT = "unknown";

/** The blobs a live chat still references (a row in the live table): never to be deleted. */
export const liveShas = (db = attachmentsDb()): Set<string> =>
  new Set(db.query<{ sha: string }, []>("SELECT DISTINCT sha FROM message_attachments").all().map((r) => r.sha));

/** Distinct images the given sessions link to (one chat: `[id]`; a project: its sessions). */
export function usageOfSessions(sessions: readonly string[], db = attachmentsDb()): ImageUsage {
  return db.query<ImageUsage, [string]>(`SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes FROM (SELECT DISTINCT m.sha, m.bytes FROM message_attachments m
    JOIN attachment_links l ON l.uuid = m.uuid WHERE l.session_id IN (SELECT value FROM json_each(?)))`).get(JSON.stringify(sessions))!;
}

/** Distinct images per group of sessions (`pairs`: [session, group]), with the newest image's time, in one query. */
function usageByGroup(pairs: readonly [string, string][], db = attachmentsDb()): Map<string, GroupUsage> {
  const rows = db.query<GroupUsage & { grp: string }, [string]>(`WITH p AS (SELECT json_extract(value, '$[0]') AS sid, json_extract(value, '$[1]') AS grp FROM json_each(?))
    SELECT grp, COUNT(*) AS count, SUM(bytes) AS bytes, MAX(lastAt) AS lastAt FROM (SELECT p.grp, m.sha, MAX(m.bytes) AS bytes, MAX(m.at) AS lastAt
    FROM attachment_links l JOIN p ON p.sid = l.session_id JOIN message_attachments m ON m.uuid = l.uuid GROUP BY p.grp, m.sha) GROUP BY grp`).all(JSON.stringify(pairs));
  return new Map(rows.map((r) => [r.grp, { count: r.count, bytes: r.bytes, lastAt: r.lastAt }]));
}

/** Distinct images per linked session, in one query. */
export const usageBySession = (db = attachmentsDb()): Map<string, ImageUsage> =>
  new Map([...usageByGroup(linkedSessions(db).map((s) => [s, s]), db)].map(([s, u]) => [s, { count: u.count, bytes: u.bytes }]));

/** Sessions linked to at least one live image. */
const linkedSessions = (db = attachmentsDb()): string[] =>
  db.query<{ s: string }, []>("SELECT DISTINCT l.session_id AS s FROM attachment_links l JOIN message_attachments m ON m.uuid = l.uuid").all().map((r) => r.s);

/** `<bytes>:<key>`: where a list sorted by bytes (largest first), then key, stopped. */
const cursorOf = (bytes: number, key: string): string => `${bytes}:${key}`;
function parseSizeCursor(text: string | undefined): { bytes: number; key: string } | null {
  if (text === undefined || text === "") return null;
  const m = /^(\d{1,16}):(.{1,4096})$/.exec(text);
  if (!m) throw new CliError(`cursor: expected <bytes>:<key>, got ${JSON.stringify(text.slice(0, 80))}`, 1, "invalid");
  return { bytes: Number(m[1]), key: m[2]! };
}
function limitOf(limit: number | undefined): number {
  if (limit === undefined) return STORAGE_PAGE;
  if (!Number.isInteger(limit) || limit < 1 || limit > STORAGE_PAGE_MAX) throw new CliError(`limit: expected 1 to ${STORAGE_PAGE_MAX}, got ${limit}`, 1, "invalid");
  return limit;
}

/** One page of `all` sorted by bytes (largest first) then key, after `cursor`. */
function pageOf<T extends { bytes: number }>(all: T[], key: (t: T) => string, cursor: string | undefined, limit: number | undefined): Page<T> {
  const c = parseSizeCursor(cursor);
  const n = limitOf(limit);
  const sorted = all.sort((a, b) => b.bytes - a.bytes || (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  const rest = c ? sorted.filter((t) => t.bytes < c.bytes || (t.bytes === c.bytes && key(t) > c.key)) : sorted;
  const items = rest.slice(0, n);
  const last = items.at(-1);
  return { items, next: rest.length > n && last ? cursorOf(last.bytes, key(last)) : null };
}

/** The query of the group list: by project or chat; `project` narrows chats to one project (a root, or UNKNOWN_PROJECT). */
export interface GroupQuery { by: "project" | "chat"; project?: string; cursor?: string; limit?: number }

/** One page of projects or chats with the images they show, largest first. */
export function storageGroups(q: GroupQuery, sessionInfo: SessionLookup, db = attachmentsDb()): Page<StorageGroup> {
  const sids = linkedSessions(db);
  const info = sessionInfo(sids);
  const projectOf = (sid: string): string => info.get(sid)?.root ?? UNKNOWN_PROJECT;
  if (q.by === "project") {
    const usage = usageByGroup(sids.map((s) => [s, projectOf(s)]), db);
    const groups = [...usage].map(([key, u]): StorageGroup => ({
      key, kind: "project", root: key === UNKNOWN_PROJECT ? null : key, title: key === UNKNOWN_PROJECT ? "Unknown project" : basename(key), files: u.count, bytes: u.bytes, lastAt: u.lastAt,
    }));
    return pageOf(groups, (g) => g.key, q.cursor, q.limit);
  }
  const mine = q.project === undefined ? sids : sids.filter((s) => projectOf(s) === q.project);
  const usage = usageByGroup(mine.map((s) => [s, s]), db);
  const groups = [...usage].map(([key, u]): StorageGroup => {
    const i = info.get(key);
    return { key, kind: "chat", root: i?.root ?? null, title: i?.title ?? "Unknown chat", ...(i?.managerId ? { managerId: i.managerId } : {}), files: u.count, bytes: u.bytes, lastAt: u.lastAt };
  });
  return pageOf(groups, (g) => g.key, q.cursor, q.limit);
}

/** The query of the image list: one chat (session id), one project (root or UNKNOWN_PROJECT), or every live image. */
export interface ItemQuery { chat?: string; project?: string; cursor?: string; limit?: number }

type Grouped = { sha: string; bytes: number; mime: string; name: string | null; at: number; refCount: number };
type Shown = { sha: string; uuid: string; kind: "user" | "tool"; manager_id: string; session: string | null };

/** One page of the stored images (each file once), largest first, with the newest message that shows each. */
export function biggestImages(q: ItemQuery, sessionInfo: SessionLookup, db = attachmentsDb()): Page<StorageItem> {
  let sessions: string[] | null = null;
  if (q.chat !== undefined) sessions = [q.chat];
  else if (q.project !== undefined) {
    const sids = linkedSessions(db);
    const info = sessionInfo(sids);
    sessions = sids.filter((s) => (info.get(s)?.root ?? UNKNOWN_PROJECT) === q.project);
  }
  const c = parseSizeCursor(q.cursor);
  const n = limitOf(q.limit);
  const scope = sessions ? "WHERE uuid IN (SELECT uuid FROM attachment_links WHERE session_id IN (SELECT value FROM json_each($s)))" : "";
  const rows = db.query<Grouped, Record<string, string | number>>(`SELECT sha, bytes, mime, name, at, (SELECT COUNT(*) FROM message_attachments x WHERE x.sha = g.sha) AS refCount
    FROM (SELECT sha, MAX(bytes) AS bytes, MAX(mime) AS mime, MAX(name) AS name, MAX(at) AS at FROM message_attachments ${scope} GROUP BY sha) g
    WHERE bytes < $b OR (bytes = $b AND sha > $k) ORDER BY bytes DESC, sha LIMIT $n`)
    .all({ ...(sessions ? { s: JSON.stringify(sessions) } : {}), b: c?.bytes ?? Number.MAX_SAFE_INTEGER, k: c?.key ?? "", n: n + 1 });
  const page = rows.slice(0, n);
  const shown = db.query<Shown, [string]>(`SELECT m.sha, m.uuid, m.kind, m.manager_id, l.session_id AS session FROM message_attachments m
    LEFT JOIN attachment_links l ON l.uuid = m.uuid WHERE m.sha IN (SELECT value FROM json_each(?)) ORDER BY m.at DESC, m.uuid, l.session_id`).all(JSON.stringify(page.map((r) => r.sha)));
  const pick = new Map<string, Shown>();
  for (const s of shown) if (s.session && (!pick.has(s.sha) || (sessions?.includes(s.session) && !sessions.includes(pick.get(s.sha)!.session!)))) pick.set(s.sha, s);
  const info = sessionInfo([...new Set([...pick.values()].map((s) => s.session!))]);
  const items = page.map((r): StorageItem => {
    const s = pick.get(r.sha);
    const i = s ? info.get(s.session!) : undefined;
    return { sha: r.sha, bytes: r.bytes, mime: r.mime, ...(r.name ? { name: r.name } : {}), at: r.at, refCount: r.refCount,
      ref: s ? { managerId: i?.managerId ?? s.manager_id, uuid: s.uuid, kind: s.kind, root: i?.root ?? "", title: i?.title ?? "Unknown chat" } : null };
  });
  const last = page.at(-1);
  return { items, next: rows.length > n && last ? cursorOf(last.bytes, last.sha) : null };
}

const totals = (db: ReturnType<typeof attachmentsDb>, sql: string): FileTotals =>
  db.query<FileTotals, []>(`SELECT COUNT(*) AS files, COALESCE(SUM(bytes), 0) AS bytes FROM (${sql})`).get()!;

/** Stored files no row names (live or trashed), with their size and last write. */
export function unreferencedBlobs(db = attachmentsDb()): { sha: string; bytes: number; mtimeMs: number }[] {
  const named = new Set(db.query<{ sha: string }, []>("SELECT sha FROM message_attachments UNION SELECT sha FROM trashed_rows UNION SELECT sha FROM trashed_attachments").all().map((r) => r.sha));
  let names: string[];
  try {
    names = readdirSync(blobsDir());
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`attachments: cannot list the blob store: ${(err as Error).message}`, { cause: err });
  }
  return names.filter((n) => SHA256_KEY.test(n) && !named.has(n)).map((sha) => {
    const st = statSync(join(blobsDir(), sha));
    return { sha, bytes: st.size, mtimeMs: st.mtimeMs };
  });
}
const unreferenced = (db: ReturnType<typeof attachmentsDb>): FileTotals =>
  unreferencedBlobs(db).reduce((t, b) => ({ files: t.files + 1, bytes: t.bytes + b.bytes }), { files: 0, bytes: 0 });

/** Images only chats in the trash hold (no live row names them): a storage clean never removes these; purging those chats frees them. */
export const heldByTrashedChats = (db = attachmentsDb()): FileTotals => totals(db, `SELECT sha, MAX(bytes) AS bytes FROM
  (SELECT sha, bytes, batch FROM trashed_rows UNION ALL SELECT sha, bytes, batch FROM trashed_attachments)
  WHERE batch NOT IN (SELECT batch FROM deleted_attachments) AND sha NOT IN (SELECT sha FROM message_attachments) GROUP BY sha`);

/** What chat images take: live, in the trash (chats' and deleted images'), orphaned, unreferenced, thumbnails, and the whole folder on disk. */
export async function storageSummary(db = attachmentsDb()): Promise<StorageSummary> {
  const live = "SELECT sha, MAX(bytes) AS bytes FROM message_attachments GROUP BY sha";
  const trashed = `SELECT sha, MAX(bytes) AS bytes FROM (SELECT sha, bytes FROM trashed_rows UNION ALL SELECT sha, bytes FROM trashed_attachments)
    WHERE sha NOT IN (SELECT sha FROM message_attachments) GROUP BY sha`;
  const batches = db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM (SELECT batch FROM trashed_rows UNION SELECT batch FROM trashed_attachments)").get()!.n;
  const orphans = "SELECT m.sha, MAX(m.bytes) AS bytes FROM attachment_orphans o JOIN message_attachments m ON m.uuid = o.uuid AND m.idx = o.idx GROUP BY m.sha";
  const disk = await walkSize(attachmentsDir());
  return {
    live: totals(db, live), trash: { ...totals(db, trashed), batches }, heldByTrashedChats: heldByTrashedChats(db), orphans: totals(db, orphans), unreferenced: unreferenced(db),
    thumbs: thumbTotals(), disk: { files: disk.files, bytes: disk.bytes }, trashKeepDays: TRASH_KEEP_DAYS as StorageSummary["trashKeepDays"], orphanKeepDays: ORPHAN_KEEP_DAYS,
  };
}
