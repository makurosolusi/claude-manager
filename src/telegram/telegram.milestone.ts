import type { Database } from "bun:sqlite";
import { markTick } from "../host/host.lag.ts";
import { machineName } from "../host/manager.label.ts";
import { hostname } from "node:os";
import { immediate, openNodesDb } from "../nodes/nodes.db.ts";
import { readRole } from "../nodes/nodes.role.ts";
import { cleanLine } from "../nodes/nodes.text.ts";
import { sha256 } from "../storage/json.file.ts";
import { senderHeader, senderProjectOf, type SenderInfo } from "./telegram.sender.ts";
import { asMarkdown } from "./telegram.text.ts";
import { APP_SENDER, type OutItem } from "./telegram.types.ts";

// Milestone reports to the owner's Telegram (owner order 2026-12-16), sent by the machine where the report is written.
// While this host's paired owner channel polls (`markChannelReady`), `nodes report` / node_report queue a milestone (done,
// ask, blocker, alert; progress only with `--milestone`) with a short owner text in nodes.db `tgMilestones`; a node without
// one queues nothing and the laptop relays its reports as before. A queued report is flagged `tg: "node"` in the stream,
// so the laptop never relays it. The host sends the queue: a batch waits BATCH_MS from its first report, one message per
// GAP_MS at most, a text sent within DEDUPE_MS is never sent again, each report once. The queue, the last send and the
// sent hashes live in nodes.db, so a restart keeps them. A sent, repeated or stale row marks the outbox `tgSentAt`.

/** Reports arriving within this long after the first pending one go out together. */
export const MILESTONE_BATCH_MS = 60_000;
/** Shortest gap between two milestone messages. */
export const MILESTONE_GAP_MS = 120_000;
/** The same text is not sent twice within this long; a pending report older than this is dropped as stale. */
export const MILESTONE_DEDUPE_MS = 6 * 60 * 60_000;
/** How often the host looks for due milestones. */
export const MILESTONE_POLL_MS = 15_000;
/** The owner channel counts as set up while its last poll is this recent (many polls, so a slow tick never flaps). */
export const MILESTONE_CHANNEL_FRESH_MS = 5 * 60_000;
/** Report kinds that are always milestones; progress is one only when marked. */
export const MILESTONE_KINDS: readonly string[] = ["done", "ask", "blocker", "alert"];
/** Lines of one report's owner text, and the longest line. */
const TEXT_LINES_MAX = 4;
const LINE_MAX = 200;
/** Reports in one message, and its longest text (well under the Bot API's 4096); the rest go in the next one. */
const ITEMS_MAX = 5;
const MESSAGE_MAX = 3500;
/** With a Central: how many reports one poll offers. */
export const MILESTONE_OFFER_MAX = 20;
const HASH_LEN = 16;
const NAME_MAX = 64;
/** Longest identity line (line 2 of a message): name, id, machine, version and branch. */
const IDENTITY_MAX = 160;
/** The "project" of a host-level alert (all Claude connections out): it is about the connections, not one project. */
const HOST_ALERT_PROJECT = "connections";
/** Labels of the alerts the app files itself (connection.announce.ts). */
const HOST_PROJECTS: ReadonlySet<string> = new Set([HOST_ALERT_PROJECT, "host"]);
const GATE_KEY = "tgMilestoneGate";
/** meta key: when this host's owner channel last polled ready to send. */
const CHANNEL_KEY = "tgMilestoneChannelAt";

const SCHEMA = `CREATE TABLE IF NOT EXISTS tgMilestones (
  rowid INTEGER PRIMARY KEY, id TEXT NOT NULL, text TEXT NOT NULL, createdAt INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending', doneAt INTEGER
)`;
/** Lines that make no sense in a short chat message: table rows, code fences, rules. */
const NOISE_RE = /^(\|.*|```.*|[-=*_]{3,}|:?-{3,}:?(\s*\|.*)?)$/;
const LINK_RE = /\[([^\]\n]*)\]\(([^)\s]*)\)/g;

interface Gate { last: number | null; recent: Record<string, number> }
interface Pending { rowid: number; id: string; text: string; createdAt: number; tgSentAt: number | null; project: string | null; managerId: string | null; kind: string | null }
/** An alert no manager filed, about the host itself: an emergency. A manager's alert or blocker is news. */
export const isHostAlert = (r: { kind?: string | null; managerId?: string | null; project?: string | null }): boolean =>
  r.kind === "alert" && !r.managerId && HOST_PROJECTS.has(r.project ?? "");
/** Why a report goes to him at once even with a Central (telegram.gate.ts); undefined = news. */
const whyOf = (r: Pending): "ask" | "emergency" | undefined => (r.kind === "ask" || r.kind === "approval" ? "ask" : isHostAlert(r) ? "emergency" : undefined);
/** A message that may go now: its text, its Telegram dedupe key and the queue rows it carries. */
export interface MilestoneBatch { rowids: number[]; hashes: string[]; text: string; dedupe: string; managerId?: string; why?: "ask" | "emergency" }
/** What the outbox did with a message: took it, already has or had it (same dedupe), or refused it (retry later). */
export type PushResult = "queued" | "duplicate" | "refused";
/** One report as `appendReport` stored it (title and body masked; `telegram` masked by the caller). */
export interface MilestoneReport { rowid: number; id: string; kind: string; milestone?: boolean; title: string; body: string; telegram?: string }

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

const setMeta = (db: Database, key: string, value: string): void =>
  void db.run("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [key, value]);
const getMeta = (db: Database, key: string): string | undefined =>
  db.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key = ?").get(key)?.value;

/** Records that this host's owner channel can send milestones now (each poll while it can). */
export const markChannelReady = (db: Database, now: number): void => setMeta(db, CHANNEL_KEY, String(now));

/** Drops finished rows past the dedupe window and turns pending ones that old into stale (outbox `tgSentAt` set). */
function prune(db: Database, now: number): void {
  db.run(SCHEMA);
  db.run("DELETE FROM tgMilestones WHERE state != 'pending' AND doneAt < ?", [now - MILESTONE_DEDUPE_MS]);
  const stale = db.query<{ rowid: number }, [number]>("SELECT rowid FROM tgMilestones WHERE state = 'pending' AND createdAt < ?").all(now - MILESTONE_DEDUPE_MS);
  finish(db, stale.map((r) => r.rowid), "stale", now);
}

/** Ends rows in `state` and marks their outbox rows `tgSentAt`, so neither the laptop nor the offline fallback sends them. */
function finish(db: Database, rowids: number[], state: string, now: number): void {
  if (!rowids.length) return;
  const ids = JSON.stringify(rowids);
  db.run("UPDATE tgMilestones SET state = ?, doneAt = ? WHERE rowid IN (SELECT value FROM json_each(?))", [state, now, ids]);
  db.run("UPDATE outbox SET tgSentAt = ? WHERE rowid IN (SELECT value FROM json_each(?)) AND tgSentAt IS NULL", [now, ids]);
}

/**
 * Prunes the queue and, when `r` is a milestone and this host's owner channel polled within MILESTONE_CHANNEL_FRESH_MS,
 * queues it; true when queued. Call inside the report's write transaction.
 */
export function offerMilestone(db: Database, r: MilestoneReport, now: number): boolean {
  prune(db, now);
  const at = Number(getMeta(db, CHANNEL_KEY));
  if (!isMilestone(r.kind, r.milestone) || !Number.isFinite(at) || now - at >= MILESTONE_CHANNEL_FRESH_MS) return false;
  const text = ownerText(r.title, r.body, r.telegram);
  if (!text) return false;
  db.run("INSERT OR IGNORE INTO tgMilestones (rowid, id, text, createdAt) VALUES (?, ?, ?, ?)", [r.rowid, r.id, text, now]);
  return true;
}

/** The rowids among `rowids` queued for this node's own Telegram: the stream flags them `tg: "node"`. */
export function nodeSendsMilestones(db: Database, rowids: number[]): Set<number> {
  if (!rowids.length) return new Set();
  db.run(SCHEMA);
  return new Set(db.query<{ rowid: number }, [string]>("SELECT rowid FROM tgMilestones WHERE rowid IN (SELECT value FROM json_each(?))").all(JSON.stringify(rowids)).map((r) => r.rowid));
}

/** Same text up to case and spacing; digits count (unlike follow-ups): "wave 3 merged" and "wave 4 merged" are two milestones. */
const hashOf = (text: string): string => sha256(text.replace(/\s+/g, " ").trim().toLowerCase()).slice(0, HASH_LEN);

function readGate(db: Database, now: number): Gate {
  const raw = getMeta(db, GATE_KEY);
  const j = (raw ? JSON.parse(raw) : {}) as Partial<Gate>;
  const recent = Object.fromEntries(Object.entries(j.recent ?? {}).filter(([, at]) => typeof at === "number" && now - at < MILESTONE_DEDUPE_MS));
  return { last: typeof j.last === "number" ? j.last : null, recent };
}

/** The message text: the sender header (see `senderHeader`: "machine · project" in bold, the identity line in code), then one report as written, or a bullet per report; `more` reports follow later. */
export function milestoneText(header: { prefix: string; identity: string }, texts: string[], more = 0): string {
  const name = `**${cleanLine(header.prefix, NAME_MAX).replace(/\*/g, "")}**${header.identity ? `\n\`${cleanLine(header.identity, IDENTITY_MAX).replace(/`/g, "")}\`` : ""}`;
  const tail = more ? `\n+${more} update lagi menyusul` : "";
  if (texts.length === 1) return asMarkdown(`${name}\n${texts[0]}${tail}`);
  return asMarkdown(`${name}\n${texts.length} update:\n${texts.map((t) => `• ${t.replace(/\n/g, "\n  ")}`).join("\n")}${tail}`);
}

type Fresh = Pending & { hash: string };

/** The pending reports, oldest first; stale rows, repeats and rows the offline fallback already sent (`tgSentAt`) are ended first. */
function freshReports(db: Database, gate: Gate, now: number): Fresh[] {
  const fresh: Fresh[] = [];
  const rows = db.query<Pending, []>("SELECT m.rowid AS rowid, m.id AS id, m.text AS text, m.createdAt AS createdAt, o.tgSentAt AS tgSentAt, o.project AS project, o.managerId AS managerId, o.kind AS kind FROM tgMilestones m LEFT JOIN outbox o ON o.rowid = m.rowid WHERE m.state = 'pending' ORDER BY m.rowid").all();
  for (const r of rows) {
    const hash = hashOf(r.text);
    if (r.tgSentAt !== null) db.run("UPDATE tgMilestones SET state = 'sent', doneAt = ? WHERE rowid = ?", [now, r.rowid]);
    else if (hash in gate.recent || fresh.some((f) => f.hash === hash)) finish(db, [r.rowid], "repeat", now);
    else fresh.push({ ...r, hash });
  }
  return fresh;
}

const senderOf = (node: string, r: Pending): SenderInfo => ({ machine: node, project: r.project, managerId: r.managerId });

/** One message of `take` (never empty); `more` reports follow later. */
function batchOf(node: string, take: Fresh[], more: number, log?: (line: string) => void): MilestoneBatch {
  const from = take[0]!.managerId;
  const why = whyOf(take[0]!);
  return {
    ...(from && take.every((r) => r.managerId === from) ? { managerId: from } : {}),
    ...(why ? { why } : {}),
    rowids: take.map((r) => r.rowid), hashes: take.map((r) => r.hash),
    text: milestoneText(senderHeader(senderOf(node, take[0]!), log), take.map((r) => r.text), more),
    dedupe: `milestone:${sha256(take.map((r) => r.id).join(",")).slice(0, HASH_LEN)}`,
  };
}

/** With a Central: each pending report by itself and at once (the gate bundles news), emergencies and asks first. */
export function dueReports(db: Database, node: string, now: number, log?: (line: string) => void): MilestoneBatch[] {
  return immediate(db, () => {
    prune(db, now);
    const news = (r: Fresh) => (whyOf(r) ? 0 : 1);
    const fresh = freshReports(db, readGate(db, now), now).sort((a, b) => news(a) - news(b));
    return fresh.slice(0, MILESTONE_OFFER_MAX).map((r) => batchOf(node, [r], 0, log));
  });
}

/**
 * Without a Central: the batch that may go now, or null. The oldest pending report must have waited MILESTONE_BATCH_MS
 * and the last message be MILESTONE_GAP_MS ago.
 */
export function dueMilestones(db: Database, node: string, now: number, log?: (line: string) => void): MilestoneBatch | null {
  return immediate(db, () => {
    prune(db, now);
    const gate = readGate(db, now);
    const fresh = freshReports(db, gate, now);
    if (!fresh.length || now < fresh[0]!.createdAt + MILESTONE_BATCH_MS) return null;
    if (gate.last !== null && now < gate.last + MILESTONE_GAP_MS) return null;
    // One message names one project (its prefix), so a batch holds the reports of the first one's project only; the rest follow.
    const project = senderProjectOf(senderOf(node, fresh[0]!), log);
    const take = [fresh[0]!];
    const why = whyOf(fresh[0]!); // an ask, an emergency and news never share a message
    for (const r of fresh.slice(1).filter((f) => whyOf(f) === why && senderProjectOf(senderOf(node, f), log) === project).slice(0, ITEMS_MAX - 1)) {
      if ([...take, r].reduce((n, t) => n + t.text.length + 4, 0) > MESSAGE_MAX) break;
      take.push(r);
    }
    return batchOf(node, take, fresh.length - take.length, log);
  });
}

/** The batch went out: its rows are sent (outbox `tgSentAt` too), its texts remembered, the gap starts. */
export function markMilestonesSent(db: Database, b: MilestoneBatch, now: number): void {
  immediate(db, () => {
    finish(db, b.rowids, "sent", now);
    const gate = readGate(db, now);
    for (const h of b.hashes) gate.recent[h] = now;
    setMeta(db, GATE_KEY, JSON.stringify({ last: now, recent: gate.recent }));
  });
}

export interface MilestoneDeps {
  /** The owner channel is set up here (token, switched on, paired); false: nothing is sent and nothing is said. */
  sendable: () => boolean;
  /** Queues the message in the Telegram outbox under `dedupe`. */
  push: (text: string, dedupe: string, managerId?: string, why?: OutItem["why"]) => PushResult;
  now: () => number;
  log: (line: string) => void;
  /** This host has a Central: each report is offered by itself and at once (default: no). */
  hasCentral?: () => boolean;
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
    markTick("milestones");
    try {
      if (!d.sendable()) return;
      const db = open();
      if (!db) return;
      try {
        const now = d.now();
        markChannelReady(db, now);
        const due = d.hasCentral?.() ? dueReports(db, nodeName(), now, d.log) : [dueMilestones(db, nodeName(), now, d.log)];
        // "duplicate": this batch went out (or is queued) before and only its mark was lost, so it is marked now.
        for (const b of due) if (b && d.push(b.text, b.dedupe, b.managerId, b.why) !== "refused") markMilestonesSent(db, b, now);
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

/**
 * A host-level alert (all Claude connections out, back to normal) for the owner's Telegram: one message, the same 2–4 line
 * text as a milestone. "node": nothing is sent here, the alert goes as a report (kind alert, a milestone) that this node
 * sends itself or the laptop relays; connection events file their own, other callers go through `fileOnNode`. "off": no paired channel here.
 * `news` (a job or update notice) is no emergency: with a Central it is bundled.
 */
export function ownerAlert(d: Pick<MilestoneDeps, "sendable" | "push" | "now"> & Partial<Pick<MilestoneDeps, "log" | "nodeName">> & { isNode?: () => boolean }, title: string, body: string, news = false): PushResult | "node" | "off" {
  if ((d.isNode ?? (() => !!readRole()))()) return "node";
  const text = ownerText(title, body);
  if (!text || !d.sendable()) return "off";
  // A host alert is about no one project: it names the connections it is about.
  const header = senderHeader({ machine: (d.nodeName ?? machineName)(), project: HOST_ALERT_PROJECT, host: true }, d.log);
  return d.push(milestoneText(header, [text]), `conn:${hashOf(text)}:${Math.floor(d.now() / MILESTONE_DEDUPE_MS)}`, APP_SENDER, news ? undefined : "emergency");
}
