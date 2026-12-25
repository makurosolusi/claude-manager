import type { Database } from "bun:sqlite";
import { immediate } from "./nodes.db.ts";
import { cleanLine } from "./nodes.text.ts";
import { NODE_TURNS, RETENTION_DAYS, THREAD_TURNS, TITLE_MAX } from "./nodes.types.ts";

const DAY_MS = 86_400_000;
const ALERT_TITLE_MAX = 80;

/** One conversation between a node manager and the laptop, with its loop-guard counter. */
export interface ThreadRow {
  node: string; id: string; title: string; nodeManagerId: string | null; nodeLabel: string | null; laptopManagerId: string | null;
  autoTurns: number; needsOwnerAt: number | null; createdAt: number; lastAt: number;
}
/** What `countTurn` needs to open or update a thread. */
export interface TurnInput { thread: string; title: string; nodeManagerId?: string; nodeLabel?: string; laptopManagerId?: string }
/** One reply stored on the laptop. */
export interface ReplyInput { id: string; node: string; thread: string; nodeManagerId?: string; fromLabel: string; machine: string; text: string; byOwner: boolean; at: number }

/** The thread row, or null when none exists. */
export function getThread(db: Database, node: string, id: string): ThreadRow | null {
  return db.query<ThreadRow, [string, string]>("SELECT * FROM threads WHERE node=? AND id=?").get(node, id);
}

const nodeTurns = (db: Database, node: string): number =>
  db.query<{ n: number }, [string]>("SELECT autoTurns AS n FROM nodes WHERE name=?").get(node)?.n ?? 0;

/** Automatic turns still allowed on this thread: the smaller of the thread's and the node's remainder, never below 0. */
export function turnsLeft(db: Database, node: string, thread: string): number {
  const used = getThread(db, node, thread)?.autoTurns ?? 0;
  return Math.max(0, Math.min(THREAD_TURNS - used, NODE_TURNS - nodeTurns(db, node)));
}

/** Inserts the "needs owner" inbox row; the caller only does so when the flag goes from empty to set, so there is one row per hit. */
function needsOwner(db: Database, node: string, id: string, title: string, now: number): void {
  db.run("INSERT OR IGNORE INTO inbox (id,node,rowid,kind,title,body,refs,createdAt,receivedAt) VALUES (?,?,NULL,'alert',?,'', '[]',?,?)",
    [id, node, cleanLine(title, TITLE_MAX), now, now]);
}

/**
 * Counts one automatic turn on a thread (a node report or a manager's reply). Refused (allowed false, nothing counted) when the
 * thread already had THREAD_TURNS or the node NODE_TURNS; the first refusal of each raises its needs-owner alert, exactly once.
 */
export function countTurn(db: Database, node: string, t: TurnInput, now: number): { allowed: boolean; turns: number } {
  return immediate(db, () => {
    db.run(
      `INSERT INTO threads (node,id,title,nodeManagerId,nodeLabel,laptopManagerId,createdAt,lastAt) VALUES (?1,?2,?3,?4,?5,?6,?7,?7)
       ON CONFLICT (node,id) DO UPDATE SET lastAt=?7, nodeManagerId=COALESCE(?4,nodeManagerId), nodeLabel=COALESCE(?5,nodeLabel), laptopManagerId=COALESCE(?6,laptopManagerId)`,
      [node, t.thread, cleanLine(t.title, TITLE_MAX), t.nodeManagerId ?? null, t.nodeLabel ?? null, t.laptopManagerId ?? null, now],
    );
    const th = getThread(db, node, t.thread)!;
    const nodeUsed = nodeTurns(db, node);
    const threadFull = th.autoTurns >= THREAD_TURNS;
    const nodeFull = nodeUsed >= NODE_TURNS;
    if (!threadFull && !nodeFull) {
      db.run("UPDATE threads SET autoTurns=autoTurns+1 WHERE node=? AND id=?", [node, t.thread]);
      db.run("UPDATE nodes SET autoTurns=autoTurns+1 WHERE name=?", [node]);
      return { allowed: true, turns: th.autoTurns + 1 };
    }
    if (threadFull && th.needsOwnerAt === null) {
      db.run("UPDATE threads SET needsOwnerAt=? WHERE node=? AND id=?", [now, node, t.thread]);
      needsOwner(db, node, `needs-owner:${t.thread}:${now}`, `needs owner: "${cleanLine(th.title, ALERT_TITLE_MAX)}" reached ${THREAD_TURNS} automatic turns`, now);
    }
    if (nodeFull && !db.query<{ f: number | null }, [string]>("SELECT needsOwnerAt AS f FROM nodes WHERE name=?").get(node)?.f) {
      db.run("UPDATE nodes SET needsOwnerAt=? WHERE name=?", [now, node]);
      needsOwner(db, node, `needs-owner:node:${node}:${now}`, `needs owner: node ${cleanLine(node, ALERT_TITLE_MAX)} reached ${NODE_TURNS} automatic turns`, now);
    }
    return { allowed: false, turns: th.autoTurns };
  });
}

/** Clears the counters (and the needs-owner flags) after the owner stepped in: one thread (and its node), or every thread of a laptop manager. Returns how many threads were reset. */
export function resetTurns(db: Database, by: { node: string; thread: string } | { laptopManagerId: string }): number {
  return immediate(db, () => {
    const hits = "node" in by
      ? db.query<{ node: string; id: string }, [string, string]>("SELECT node, id FROM threads WHERE node=? AND id=? AND (autoTurns>0 OR needsOwnerAt IS NOT NULL)").all(by.node, by.thread)
      : db.query<{ node: string; id: string }, [string]>("SELECT node, id FROM threads WHERE laptopManagerId=? AND (autoTurns>0 OR needsOwnerAt IS NOT NULL)").all(by.laptopManagerId);
    for (const h of hits) db.run("UPDATE threads SET autoTurns=0, needsOwnerAt=NULL WHERE node=? AND id=?", [h.node, h.id]);
    const nodes = new Set(hits.map((h) => h.node));
    if ("node" in by) nodes.add(by.node);
    for (const n of nodes) db.run("UPDATE nodes SET autoTurns=0, needsOwnerAt=NULL WHERE name=?", [n]);
    return hits.length;
  });
}

/** Remembers which laptop manager answers on this thread (the reset of a manager's own conversation looks it up). */
export function setLaptopManager(db: Database, node: string, thread: string, id: string): void {
  db.run("UPDATE threads SET laptopManagerId=? WHERE node=? AND id=?", [id, node, thread]);
}

/** Binds the threads of every handed-over laptop manager to the one that goes on for it (`goesOn` gives the id itself otherwise). */
export function moveThreads(db: Database, goesOn: (id: string) => string): void {
  for (const { id } of db.query<{ id: string }, []>("SELECT DISTINCT laptopManagerId AS id FROM threads WHERE laptopManagerId IS NOT NULL").all()) {
    const to = goesOn(id);
    if (to !== id) db.run("UPDATE threads SET laptopManagerId=? WHERE laptopManagerId=?", [to, id]);
  }
}

/** Stores a reply (a repeated id is ignored) and drops replies older than the retention. */
export function recordReply(db: Database, r: ReplyInput): void {
  immediate(db, () => {
    db.run("INSERT OR IGNORE INTO replies (id,node,thread,nodeManagerId,fromLabel,machine,text,byOwner,at) VALUES (?,?,?,?,?,?,?,?,?)",
      [r.id, r.node, r.thread, r.nodeManagerId ?? null, r.fromLabel, r.machine, r.text, r.byOwner ? 1 : 0, r.at]);
    db.run("DELETE FROM replies WHERE at < ?", [r.at - RETENTION_DAYS * DAY_MS]);
  });
}
