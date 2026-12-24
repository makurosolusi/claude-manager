import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { immediate } from "./nodes.db.ts";
import { cleanKind, cleanLine } from "./nodes.text.ts";
import { cleanLabel, cleanPart } from "../control/peer.identity.ts";
import { BODY_MAX, type Envelope, type Kind, type OutboxItem, REF_MAX, REFS_MAX, SUPPORTED_PROTOCOLS, THREAD_ID_RE, TITLE_MAX } from "./nodes.types.ts";

/** One stored report. */
export interface InboxRow { id: string; node: string; rowid: number; kind: string; title: string; body: string; refs: string; createdAt: number; receivedAt: number; ackedAt: number | null; managerId?: string | null; label?: string | null; project?: string | null; thread?: string | null }
/** What one ingest did; `skipped` counts items rejected as malformed, `received` all items the node sent. */
export interface IngestResult { added: number; cursor: number; reset: boolean; received: number; skipped: number; gap?: { after: number; before: number }; items: OutboxItem[] }

/** Most unacked reports kept per node; a node that floods past it is dropped with one alert row until the owner acks. */
export const INBOX_UNACKED_MAX = 2000;
/** Kinds that need no action: stored already read, so they never count as unread. */
const FYI_KINDS: readonly string[] = ["progress", "done"];
/** Days a handled report is kept before it is deleted. */
export const INBOX_ARCHIVE_DAYS = 30;
const DAY_MS = 86_400_000;
const ID_RE =/^[A-Za-z0-9._:-]{1,64}$/;
const MANAGER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** Largest gap the laptop believes; anything bigger is a fabricated number. */
const GAP_MAX = 1_000_000_000;
const isRowid = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 1;
const text = (v: unknown, max: number) => cleanLine(typeof v === "string" ? v : "", max);

/** One node-supplied item cut to the node-side limits, or null when its id or rowid is unusable. */
function clean(it: Partial<OutboxItem> | null): (OutboxItem & { rowid: number }) | null {
  if (!it || cleanKind(it.kind) === "unknown" || typeof it.id !== "string" || !ID_RE.test(it.id) || !isRowid(it.rowid)) return null;
  const refs = (Array.isArray(it.refs) ? it.refs : []).slice(0, REFS_MAX).map((r) => text(r, REF_MAX));
  const body = typeof it.body === "string" ? it.body.replace(/\x1b\[[0-?]*[ -/]*[@-~]|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "").slice(0, BODY_MAX) : "";
  return {
    id: it.id, v: 1, kind: cleanKind(it.kind) as Kind, title: text(it.title, TITLE_MAX), body, refs, createdAt: Number.isFinite(it.createdAt) ? it.createdAt! : 0, rowid: it.rowid,
    ...(Number.isFinite(it.tgSentAt) ? { tgSentAt: it.tgSentAt } : {}), ...(it.tg === "node" || it.tg === "central" ? { tg: it.tg } : {}), ...sender(it),
    ...(typeof it.thread === "string" && THREAD_ID_RE.test(it.thread) ? { thread: it.thread } : {}),
  };
}

/** The reporting manager as the node named it, validated and cut like node names; fields that fail are left out. */
function sender(it: Partial<OutboxItem>): Pick<OutboxItem, "managerId" | "label" | "project"> {
  const managerId = typeof it.managerId === "string" && MANAGER_ID_RE.test(it.managerId) ? it.managerId : undefined;
  const label = cleanLabel(it.label);
  // A node stores the project as an absolute path; only its folder name crosses over.
  const project = cleanPart(typeof it.project === "string" ? it.project.split(/[\\/]/).filter(Boolean).at(-1) : "");
  return { ...(managerId ? { managerId } : {}), ...(label ? { label } : {}), ...(project ? { project } : {}) };
}

/** Who wrote a stored report: its manager's label, else the node's name (an older node sends none). Never "unknown". */
export const reportFrom = (r: { node: string; label?: string | null }): string => r.label || r.node;

/** Stores a node's envelope: items validated and clamped, deduped per node, cursor only forward (except reset), gap recorded; one transaction. */
export function ingest(db: Database, node: string, env: Envelope, now = Date.now()): IngestResult {
  if (!SUPPORTED_PROTOCOLS.includes(env.protocol)) {
    const msg = `node ${node} speaks protocol ${cleanLine(String(env.protocol), 20)}; this claude-manager supports ${SUPPORTED_PROTOCOLS.join(", ")}. Upgrade the older side (nodes first).`;
    db.run("UPDATE nodes SET state='incompatible', protocol=?, nodeVersion=?, lastError=? WHERE name=?", [Number.isSafeInteger(env.protocol) ? env.protocol : null, text(env.nodeVersion, 40), msg, node]);
    throw new CliError(msg);
  }
  const raw = Array.isArray(env.items) ? env.items : [];
  // a kind this build does not know is dropped (and counted) rather than shown under a made-up label
  const items = raw.map((i) => clean(i)).filter((i): i is OutboxItem & { rowid: number } => i !== null);
  const skipped = raw.length - items.length;
  const gap = env.gap && Number.isSafeInteger(env.gap.after) && Number.isSafeInteger(env.gap.before) && env.gap.after >= 0 && env.gap.before - env.gap.after >= 2 && env.gap.before - env.gap.after <= GAP_MAX ? env.gap : undefined;
  return immediate(db, (): IngestResult => {
    const row = db.query<{ instanceId: string | null; cursor: number }, [string]>("SELECT instanceId, cursor FROM nodes WHERE name=?").get(node);
    if (!row) throw new CliError(`unknown node ${JSON.stringify(node)}`);
    const instanceId = text(env.instanceId, 64);
    const reset = env.reset === true || (row.instanceId !== null && row.instanceId !== instanceId);
    // handled reports older than the archive window go; unread ones stay until the owner acks
    db.run("DELETE FROM inbox WHERE node=? AND ackedAt IS NOT NULL AND receivedAt < ?", [node, now - INBOX_ARCHIVE_DAYS * DAY_MS]);
    let added = 0;
    let room = INBOX_UNACKED_MAX - db.query<{ c: number }, [string]>("SELECT COUNT(*) AS c FROM inbox WHERE node=? AND ackedAt IS NULL").get(node)!.c;
    let dropped = 0;
    const inserted: OutboxItem[] = [];
    for (const it of items) {
      if (room <= 0) { dropped++; continue; }
      const n = db.run("INSERT OR IGNORE INTO inbox (id,node,rowid,kind,title,body,refs,createdAt,receivedAt,managerId,label,project,thread,ackedAt) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        [it.id, node, it.rowid, it.kind, it.title, it.body, JSON.stringify(it.refs), it.createdAt, now, it.managerId ?? null, it.label ?? null, it.project ?? null, it.thread ?? null, FYI_KINDS.includes(it.kind) ? now : null]).changes;
      if (n === 1) inserted.push(it);
      added += n;
      room -= n;
    }
    // one alert per flood, not per envelope: skipped while an earlier one is still unacked
    if (dropped && !db.query("SELECT 1 FROM inbox WHERE node=? AND id LIKE 'overflow:%' AND ackedAt IS NULL").get(node)) {
      db.run("INSERT INTO inbox (id,node,rowid,kind,title,body,refs,createdAt,receivedAt) VALUES (?,?,NULL,'alert',?,?, '[]',?,?)",
        [`overflow:${node}:${now}`, node, `more than ${INBOX_UNACKED_MAX} unread reports; newer ones are being dropped until you ack`, "", now, now]);
    }
    const max = Math.max(0, ...items.map((i) => i.rowid));
    const cursor = reset ? max : Math.max(row.cursor, max);
    const err = skipped ? `ignored ${skipped} malformed item${skipped === 1 ? "" : "s"} from this node` : null;
    db.run("UPDATE nodes SET instanceId=?, cursor=?, protocol=?, nodeVersion=?, state='ok', lastSeenAt=?, lastError=? WHERE name=?",
      [instanceId, cursor, env.protocol, text(env.nodeVersion, 40), now, err, node]);
    // the gap becomes an alert row so the digest says "N reports expired before delivery"
    if (gap) db.run("INSERT OR IGNORE INTO inbox (id,node,rowid,kind,title,body,refs,createdAt,receivedAt) VALUES (?,?,NULL,'alert',?,?, '[]',?,?)",
      [`gap:${instanceId}:${gap.after}:${gap.before}`, node, `${gap.before - gap.after - 1} reports expired before delivery`, "", now, now]);
    return { added, cursor, reset, received: raw.length, skipped, ...(gap ? { gap } : {}), items: inserted };
  });
}

/** Records that this machine's news list holds these handed-over rows of `node`. */
export function markFiled(db: Database, node: string, ids: readonly string[], now = Date.now()): void {
  db.run("UPDATE inbox SET tookAt=? WHERE node=? AND id IN (SELECT value FROM json_each(?))", [now, node, JSON.stringify(ids)]);
}

/** The ids of `node`'s rows filed after `since`, newest first. */
export function filedSince(db: Database, node: string, since: number): string[] {
  return db.query<{ id: string }, [string, number]>("SELECT id FROM inbox WHERE node=? AND tookAt > ? ORDER BY tookAt DESC, rowid DESC").all(node, since).map((r) => r.id);
}

/** Unacked reports, oldest first, optionally for one node. */
export function unacked(db: Database, node?: string): InboxRow[] {
  return node === undefined
    ? db.query<InboxRow, []>("SELECT * FROM inbox WHERE ackedAt IS NULL ORDER BY node, createdAt, rowid").all()
    : db.query<InboxRow, [string]>("SELECT * FROM inbox WHERE ackedAt IS NULL AND node=? ORDER BY createdAt, rowid").all(node);
}

/** Marks reports acked: by ids (ids repeat across nodes, so `node` narrows them), or every unacked one (of one node). Returns how many changed. */
export function ack(db: Database, target: string[] | { all: true; node?: string }, now = Date.now(), node?: string): number {
  if (Array.isArray(target)) {
    return db.transaction(() => target.reduce((n, id) => n + db.run("UPDATE inbox SET ackedAt=? WHERE id=? AND ackedAt IS NULL AND (? IS NULL OR node=?)", [now, id, node ?? null, node ?? null]).changes, 0))();
  }
  return target.node === undefined
    ? db.run("UPDATE inbox SET ackedAt=? WHERE ackedAt IS NULL", [now]).changes
    : db.run("UPDATE inbox SET ackedAt=? WHERE ackedAt IS NULL AND node=?", [now, target.node]).changes;
}

const HOUR_MS = 3_600_000;
/** Records a principal→node send (a send that later fails still counts) unless the node already got `cap` in the last hour; returns whether it may go. */
export function takeSend(db: Database, node: string, cap: number, now = Date.now()): boolean {
  return immediate(db, () => {
    db.run("DELETE FROM sends WHERE at < ?", [now - HOUR_MS]);
    const n = db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM sends WHERE node=?").get(node)!.n;
    if (n >= cap) return false;
    db.run("INSERT INTO sends (node, at) VALUES (?,?)", [node, now]);
    return true;
  });
}
