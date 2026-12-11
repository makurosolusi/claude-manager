import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { type Envelope, SUPPORTED_PROTOCOLS } from "./nodes.types.ts";

/** One stored report. */
export interface InboxRow { id: string; node: string; rowid: number; kind: string; title: string; body: string; refs: string; createdAt: number; receivedAt: number; ackedAt: number | null }
/** What one ingest did. */
export interface IngestResult { added: number; cursor: number; reset: boolean; gap?: { after: number; before: number } }

/** Stores a node's envelope: items deduped by id, cursor only forward (except reset), gap recorded; one transaction. */
export function ingest(db: Database, node: string, env: Envelope, now = Date.now()): IngestResult {
  if (!SUPPORTED_PROTOCOLS.includes(env.protocol)) {
    const msg = `node ${node} speaks protocol ${env.protocol}; this claude-manager supports ${SUPPORTED_PROTOCOLS.join(", ")}. Upgrade the older side (nodes first).`;
    db.run("UPDATE nodes SET state='incompatible', protocol=?, nodeVersion=?, lastError=? WHERE name=?", [env.protocol, env.nodeVersion ?? null, msg, node]);
    throw new CliError(msg);
  }
  return db.transaction((): IngestResult => {
    const row = db.query<{ instanceId: string | null; cursor: number }, [string]>("SELECT instanceId, cursor FROM nodes WHERE name=?").get(node);
    if (!row) throw new CliError(`unknown node ${JSON.stringify(node)}`);
    const reset = env.reset === true || (row.instanceId !== null && row.instanceId !== env.instanceId);
    let added = 0;
    for (const it of env.items ?? []) {
      added += db.run("INSERT OR IGNORE INTO inbox (id,node,rowid,kind,title,body,refs,createdAt,receivedAt) VALUES (?,?,?,?,?,?,?,?,?)",
        [it.id, node, it.rowid, it.kind, it.title, it.body ?? "", JSON.stringify(it.refs ?? []), it.createdAt, now]).changes;
    }
    const max = Math.max(0, ...(env.items ?? []).map((i) => i.rowid));
    const cursor = reset ? max : Math.max(row.cursor, max);
    db.run("UPDATE nodes SET instanceId=?, cursor=?, protocol=?, nodeVersion=?, state='ok', lastSeenAt=?, lastError=NULL WHERE name=?",
      [env.instanceId, cursor, env.protocol, env.nodeVersion ?? null, now, node]);
    // the gap becomes an alert row so the digest says "N reports expired before delivery"
    if (env.gap) db.run("INSERT OR IGNORE INTO inbox (id,node,rowid,kind,title,body,refs,createdAt,receivedAt) VALUES (?,?,NULL,'alert',?,?, '[]',?,?)",
      [`gap:${node}:${env.instanceId}:${env.gap.after}:${env.gap.before}`, node, `${env.gap.before - env.gap.after - 1} reports expired before delivery`, "", now, now]);
    return { added, cursor, reset, ...(env.gap ? { gap: env.gap } : {}) };
  })();
}

/** Unacked reports, oldest first, optionally for one node. */
export function unacked(db: Database, node?: string): InboxRow[] {
  return node === undefined
    ? db.query<InboxRow, []>("SELECT * FROM inbox WHERE ackedAt IS NULL ORDER BY node, createdAt, rowid").all()
    : db.query<InboxRow, [string]>("SELECT * FROM inbox WHERE ackedAt IS NULL AND node=? ORDER BY createdAt, rowid").all(node);
}

/** Marks reports acked: by ids, or every unacked one (of one node). Returns how many changed. */
export function ack(db: Database, target: string[] | { all: true; node?: string }, now = Date.now()): number {
  if (Array.isArray(target)) {
    return db.transaction(() => target.reduce((n, id) => n + db.run("UPDATE inbox SET ackedAt=? WHERE id=? AND ackedAt IS NULL", [now, id]).changes, 0))();
  }
  return target.node === undefined
    ? db.run("UPDATE inbox SET ackedAt=? WHERE ackedAt IS NULL", [now]).changes
    : db.run("UPDATE inbox SET ackedAt=? WHERE ackedAt IS NULL AND node=?", [now, target.node]).changes;
}

const HOUR_MS = 3_600_000;
/** Records a principal→node send unless the node already got `cap` in the last hour; returns whether it may go. */
export function takeSend(db: Database, node: string, cap: number, now = Date.now()): boolean {
  return db.transaction(() => {
    db.run("DELETE FROM sends WHERE at < ?", [now - HOUR_MS]);
    const n = db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM sends WHERE node=?").get(node)!.n;
    if (n >= cap) return false;
    db.run("INSERT INTO sends (node, at) VALUES (?,?)", [node, now]);
    return true;
  })();
}
