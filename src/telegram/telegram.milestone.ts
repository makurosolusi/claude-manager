import type { Database } from "bun:sqlite";
import { hostname } from "node:os";
import { immediate, openNodesDb } from "../nodes/nodes.db.ts";
import { readRole } from "../nodes/nodes.role.ts";
import { cleanLine } from "../nodes/nodes.text.ts";
import { sha256 } from "../storage/json.file.ts";
import { asMarkdown } from "./telegram.text.ts";

// Milestone reports to the owner's Telegram (owner order 2026-12-16), sent by the machine where the report is written.
// `nodes report` / node_report queue a milestone (done, ask, blocker, alert; progress only with `--milestone`) with a short
// owner text in nodes.db `tgMilestones`. The host with a paired Telegram owner channel sends them: a batch waits BATCH_MS
// from its first report, one message per GAP_MS at most, a text sent within DEDUPE_MS is never sent again, each report
// once (its row). The queue, the last send and the sent hashes live in nodes.db, so a host restart keeps them. A sent row
// marks the outbox `tgSentAt`, so the laptop relay and the node's offline fallback skip it; while the channel is ready,
// a queued one is flagged `tg: "node"` in the envelope, so the laptop does not relay it before it went out either.

/** Reports arriving within this long after the first pending one go out together. */
export const MILESTONE_BATCH_MS = 60_000;
/** Shortest gap between two milestone messages. */
export const MILESTONE_GAP_MS = 120_000;
/** The same text is not sent twice within this long; a pending report older than this is dropped as stale. */
export const MILESTONE_DEDUPE_MS = 6 * 60 * 60_000;
/** How often the host looks for due milestones. */
export const MILESTONE_POLL_MS = 15_000;
/** Report kinds that are always milestones; progress is one only when marked. */
export const MILESTONE_KINDS: readonly string[] = ["done", "ask", "blocker", "alert"];
/** Lines of one report's owner text, and the longest line. */
const TEXT_LINES_MAX = 4;
const LINE_MAX = 200;
/** Reports in one message; the rest go in the next one. */
const ITEMS_MAX = 5;
const HASH_LEN = 16;
const NAME_MAX = 64;
const GATE_KEY = "tgMilestoneGate";
/** meta key: when the host last saw its owner channel ready to send milestones. */
const CHANNEL_KEY = "tgMilestoneChannelAt";
/** The owner channel counts as set up while its last sighting is this recent (many polls, so a slow tick never flaps). */
export const MILESTONE_CHANNEL_FRESH_MS = 5 * 60_000;

const SCHEMA = `CREATE TABLE IF NOT EXISTS tgMilestones (
  rowid INTEGER PRIMARY KEY, id TEXT NOT NULL, text TEXT NOT NULL, createdAt INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending', doneAt INTEGER
)`;
/** Lines that make no sense in a short chat message: table rows, code fences, rules. */
const NOISE_RE = /^(\|.*|```.*|[-=*_]{3,}|:?-{3,}:?(\s*\|.*)?)$/;
const LINK_RE = /\[([^\]\n]*)\]\(([^)\s]*)\)/g;

interface Gate { last: number | null; recent: Record<string, number> }
interface Pending { rowid: number; id: string; text: string; createdAt: number }
/** A message that may go now: its text and the queue rows it carries. */
export interface MilestoneBatch { rowids: number[]; hashes: string[]; text: string }

/** True when a report of `kind` (progress only when `milestone`) goes to the owner's Telegram. */
export const isMilestone = (kind: string, milestone?: boolean): boolean => MILESTONE_KINDS.includes(kind) || (kind === "progress" && milestone === true);

/**
 * The 2–4 line owner text: the manager's `telegram` text, else the title and the first body lines. Tables, code fences
 * and rules are dropped, headings lose their marks, a link shows its URL (a label never hides it), each line is cut.
 */
export function ownerText(title: string, body: string, telegram?: string): string {
  const src = telegram?.trim() ? telegram : `${title}\n${body}`;
  return src.split("\n").map((l) => l.trim()).filter((l) => l && !NOISE_RE.test(l))
    .map((l) => cleanLine(l.replace(/^#+\s*/, "").replace(LINK_RE, "$1 ($2)"), LINE_MAX)).filter(Boolean)
    .slice(0, TEXT_LINES_MAX).join("\n");
}

/** Queues report `rowid` for the owner's Telegram; call inside the report's write transaction. */
export function queueMilestone(db: Database, rowid: number, id: string, text: string, now: number): void {
  db.run(SCHEMA);
  db.run("INSERT OR IGNORE INTO tgMilestones (rowid, id, text, createdAt) VALUES (?, ?, ?, ?)", [rowid, id, text, now]);
}

/** Same text up to case and spacing; digits count (unlike follow-ups): "wave 3 merged" and "wave 4 merged" are two milestones. */
const hashOf = (text: string): string => sha256(text.replace(/\s+/g, " ").trim().toLowerCase()).slice(0, HASH_LEN);

function readGate(db: Database, now: number): Gate {
  const raw = db.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key = ?").get(GATE_KEY)?.value;
  const j = (raw ? JSON.parse(raw) : {}) as Partial<Gate>;
  const recent = Object.fromEntries(Object.entries(j.recent ?? {}).filter(([, at]) => typeof at === "number" && now - at < MILESTONE_DEDUPE_MS));
  return { last: typeof j.last === "number" ? j.last : null, recent };
}

const writeGate = (db: Database, g: Gate): void =>
  void db.run("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [GATE_KEY, JSON.stringify(g)]);

/** The message text: the machine in bold, then one report as written, or a bullet per report. */
export function milestoneText(node: string, texts: string[]): string {
  const name = `**${cleanLine(node, NAME_MAX).replace(/\*/g, "")}**`;
  if (texts.length === 1) return asMarkdown(`${name} · ${texts[0]}`);
  return asMarkdown(`${name} · ${texts.length} update:\n${texts.map((t) => `• ${t.replace(/\n/g, "\n  ")}`).join("\n")}`);
}

/**
 * The batch that may go now, or null: stale and repeated reports are dropped first; then the oldest pending one must have
 * waited MILESTONE_BATCH_MS and the last message be MILESTONE_GAP_MS ago.
 */
export function dueMilestones(db: Database, node: string, now: number): MilestoneBatch | null {
  return immediate(db, () => {
    db.run(SCHEMA);
    db.run("DELETE FROM tgMilestones WHERE state != 'pending' AND doneAt < ?", [now - MILESTONE_DEDUPE_MS]);
    db.run("UPDATE tgMilestones SET state = 'stale', doneAt = ? WHERE state = 'pending' AND createdAt < ?", [now, now - MILESTONE_DEDUPE_MS]);
    const gate = readGate(db, now);
    const fresh: (Pending & { hash: string })[] = [];
    for (const r of db.query<Pending, []>("SELECT rowid, id, text, createdAt FROM tgMilestones WHERE state = 'pending' ORDER BY rowid").all()) {
      const hash = hashOf(r.text);
      if (hash in gate.recent || fresh.some((f) => f.hash === hash)) db.run("UPDATE tgMilestones SET state = 'repeat', doneAt = ? WHERE rowid = ?", [now, r.rowid]);
      else fresh.push({ ...r, hash });
    }
    if (!fresh.length || now < fresh[0]!.createdAt + MILESTONE_BATCH_MS) return null;
    if (gate.last !== null && now < gate.last + MILESTONE_GAP_MS) return null;
    const take = fresh.slice(0, ITEMS_MAX);
    return { rowids: take.map((r) => r.rowid), hashes: take.map((r) => r.hash), text: milestoneText(node, take.map((r) => r.text)) };
  });
}

/** Records that this host's owner channel can send milestones now (each poll while it can). */
export const markChannelReady = (db: Database, now: number): void =>
  void db.run("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [CHANNEL_KEY, String(now)]);

/**
 * The rowids among `rowids` this node sends to Telegram itself: queued milestones, while its owner channel was seen ready
 * within MILESTONE_CHANNEL_FRESH_MS. The laptop skips them (`tg: "node"`); a node without a paired owner flags nothing.
 */
export function nodeSendsMilestones(db: Database, rowids: number[], now: number): Set<number> {
  const at = Number(db.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key = ?").get(CHANNEL_KEY)?.value);
  if (!rowids.length || !Number.isFinite(at) || now - at >= MILESTONE_CHANNEL_FRESH_MS) return new Set();
  db.run(SCHEMA);
  return new Set(db.query<{ rowid: number }, [string]>("SELECT rowid FROM tgMilestones WHERE rowid IN (SELECT value FROM json_each(?)) AND state IN ('pending', 'sent')").all(JSON.stringify(rowids)).map((r) => r.rowid));
}

/** The batch went out: its rows are sent (and marked `tgSentAt` in the outbox), its texts remembered, the gap starts. */
export function markMilestonesSent(db: Database, b: MilestoneBatch, now: number): void {
  immediate(db, () => {
    const ids = JSON.stringify(b.rowids);
    db.run("UPDATE tgMilestones SET state = 'sent', doneAt = ? WHERE rowid IN (SELECT value FROM json_each(?))", [now, ids]);
    db.run("UPDATE outbox SET tgSentAt = ? WHERE rowid IN (SELECT value FROM json_each(?)) AND tgSentAt IS NULL", [now, ids]);
    const gate = readGate(db, now);
    for (const h of b.hashes) gate.recent[h] = now;
    writeGate(db, { last: now, recent: gate.recent });
  });
}

export interface MilestoneDeps {
  /** The owner channel is set up here (token, switched on, paired); false: nothing is sent and nothing is said. */
  sendable: () => boolean;
  /** Queues the message in the Telegram outbox; false when it was not taken (tried again next poll). */
  push: (text: string, dedupe: string) => boolean;
  now: () => number;
  log: (line: string) => void;
  /** This machine's nodes.db, or null when it is not a node (default). test-only override. */
  openDb?: () => Database | null;
  /** Default: the node name, else the host name. */
  nodeName?: () => string;
  /** Default MILESTONE_POLL_MS; 0 starts no timer (tests call `tick`). */
  pollMs?: number;
}

export interface Milestones { tick(): void; dispose(): void }

/** Polls the node's milestone queue and sends what is due through the owner channel. Never throws. */
export function startMilestones(d: MilestoneDeps): Milestones {
  const open = d.openDb ?? (() => (readRole() ? openNodesDb() : null));
  const nodeName = d.nodeName ?? (() => readRole()?.nodeName ?? hostname());
  function tick(): void {
    try {
      if (!d.sendable()) return;
      const db = open();
      if (!db) return;
      try {
        const now = d.now();
        markChannelReady(db, now);
        const b = dueMilestones(db, nodeName(), now);
        if (b && d.push(b.text, `milestone:${b.rowids.join(",")}`)) markMilestonesSent(db, b, now);
      } finally {
        db.close();
      }
    } catch (err) {
      d.log(`telegram: milestone reports not sent this round: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const ms = d.pollMs ?? MILESTONE_POLL_MS;
  const timer = ms > 0 ? setInterval(tick, ms) : null;
  timer?.unref?.();
  return { tick, dispose: () => void (timer && clearInterval(timer)) };
}
