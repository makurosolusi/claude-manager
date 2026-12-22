import type { Database } from "bun:sqlite";
import type { Contact } from "../peers/peers.contacts.ts";
import type { Envelope, Identity } from "../peers/peers.types.ts";
import { openChunk, openControl, peekFrame } from "./people.crypto.ts";
import { saveHello } from "./people.db.ts";
import { applyCancel, fileOnWire, missingOf, nextReport, noteHave, receiveChunk, resumeFiles, type FileRow, type FreeBytes } from "./people.files.ts";
import { queueControl } from "./people.out.ts";
import { applyDelete } from "./people.prune.ts";
import { applyReceipts, receiveContent } from "./people.store.ts";
import { FRAME } from "./people.types.ts";

// One envelope of the people chat, from a linked and unblocked contact: opened, stored, and answered through the queue only.
// Nothing here touches peers.db. A throw means the envelope was not taken; its message names ids and codes, never content.

/** The receiver tells the sender what is missing after this many new chunks, or when no more came for REPORT_IDLE_MS. */
const REPORT_EVERY = 20;
export const REPORT_IDLE_MS = 10_000;
/** Longer than a lost message is sealed again (three times, an hour apart), shorter than the sender goes on offering (five hours, less when the first chunks waited for us). */
export const UNKNOWN_MS = 3.5 * 3_600_000;
const CANCEL_AGAIN_MS = 3_600_000 - 60_000;
const DEAD_MAX = 200;

/** Chunks taken since the last report, per file here. Lost in a restart: `resumeReceiving` then reports every file. */
export type Unreported = Map<string, { device: string; wire: string; count: number; at: number }>;
/** `unknown`: when a chunk of a file without a message first came. `dead`: when its sender was last told to stop. Both by device and wire id. */
export interface ReceiveMemory { unreported: Unreported; unknown: Map<string, number>; dead: Map<string, number> }
export const newReceiveMemory = (): ReceiveMemory => ({ unreported: new Map(), unknown: new Map(), dead: new Map() });
export interface ReceiveCtx extends ReceiveMemory { db: Database; me: Identity; dir: string; now: number; free?: FreeBytes }
/** message: a new one is there. changed: the page shows something else. quiet: nothing to show (a chunk, a repeat). */
export type Taken = "message" | "changed" | "quiet";

/** Tells the sender how a file stands: complete, given up, or what is missing. */
function report(r: ReceiveCtx, device: string, f: FileRow): void {
  r.unreported.delete(f.id);
  if (f.state === "broken") queueControl(r.db, device, { t: "cancel", id: f.wire });
  else if (f.state === "done" || f.state === "moving") queueControl(r.db, device, { t: "have", file: f.wire, at: nextReport(r.db, f.id, r.now), missing: f.state === "done" ? [] : missingOf(f) });
}

/** Queues the reports that are due. True while some file still waits for its next one. */
export function queueReports(r: ReceiveCtx): boolean {
  for (const [id, u] of r.unreported) {
    if (u.count < REPORT_EVERY && r.now >= u.at && r.now - u.at < REPORT_IDLE_MS) continue;
    const f = fileOnWire(r.db, u.device, false, u.wire);
    if (f) report(r, u.device, f);
    else r.unreported.delete(id);
  }
  return r.unreported.size > 0;
}

/**
 * After a start (`started`), and while a file waits for disk space: checks what is on the disk. The sender hears of a file that changed
 * by this, and once after a start of every one, as chunks taken before it may not have been reported. True when a file changed.
 */
export function resumeReceiving(r: ReceiveCtx, device: string, started: boolean): boolean {
  const before = r.db.query("SELECT wire FROM files WHERE device = ? AND mine = 0 AND state IN ('moving', 'nospace')").all(device) as { wire: string }[];
  const look = (wire: string) => fileOnWire(r.db, device, false, wire)!;
  const mark = (f: FileRow) => `${f.state} ${Buffer.from(f.have).toString("hex")}`;
  const was = before.map(({ wire }) => mark(look(wire)));
  if (before.length) resumeFiles(r.db, device, r.dir, r.free);
  let changed = false;
  before.forEach(({ wire }, i) => {
    const f = look(wire), differs = mark(f) !== was[i];
    changed ||= differs;
    if (differs || started) report(r, device, f);
  });
  return changed;
}

/** Tells the sender of a dead file to stop, at most once an hour per file: its last `cancel` got lost. */
function answerDead(r: ReceiveCtx, device: string, wire: string): void {
  const key = `${device} ${wire}`, last = r.dead.get(key);
  if (last !== undefined && last <= r.now && r.now - last < CANCEL_AGAIN_MS) return;
  if (last === undefined && r.dead.size >= DEAD_MAX) return;
  r.dead.set(key, r.now);
  queueControl(r.db, device, { t: "cancel", id: wire });
}

/**
 * A chunk of a file nobody here knows. Its message may still be on its way: a lost one is sealed again for hours (people.out.ts), and the
 * sender offers the chunks again. After UNKNOWN_MS it won't come any more (deleted here, or never understood).
 */
function takeUnknown(r: ReceiveCtx, device: string, wire: string): void {
  const key = `${device} ${wire}`, first = r.unknown.get(key);
  if (first !== undefined && r.now - first >= UNKNOWN_MS) return answerDead(r, device, wire);
  if (first === undefined && r.unknown.size < DEAD_MAX) r.unknown.set(key, r.now); // the header is not proven: made-up ids must not fill the memory
}
export const waitsForSpace = (db: Database, device: string): boolean => db.query("SELECT 1 FROM files WHERE device = ? AND mine = 0 AND state = 'nospace'").get(device) !== null;

async function takeChunk(r: ReceiveCtx, c: Contact, env: Envelope, file: string): Promise<Taken> {
  const f = fileOnWire(r.db, c.deviceId, false, file);
  if (!f) return takeUnknown(r, c.deviceId, file), "quiet";
  const count = (row: FileRow) => {
    r.unreported.set(row.id, { device: c.deviceId, wire: row.wire, count: (r.unreported.get(row.id)?.count ?? 0) + 1, at: r.now });
    return "quiet" as const;
  };
  if (f.state === "done") return count(f); // our "complete" got lost
  if (f.state === "nospace") return "quiet"; // told when there is room
  if (f.state !== "moving" || f.key === null) return answerDead(r, c.deviceId, file), "quiet";
  const chunk = await openChunk(r.me, c, env, f.key);
  const now = receiveChunk(r.db, c.deviceId, file, chunk.index, chunk.bytes, r.dir, r.free);
  if (!now || now.state === "moving") return now ? count(now) : "quiet";
  report(r, c.deviceId, now);
  return "changed";
}

async function takeControl(r: ReceiveCtx, c: Contact, env: Envelope, log: (line: string) => void): Promise<Taken> {
  const k = await openControl(r.me, c, env);
  const device = c.deviceId;
  if (k === null) return "quiet"; // from a newer version
  if (k.t === "hello") {
    const saved = saveHello(r.db, device, k, r.now);
    if (saved === "clock") log(`people chat: the hello of ${device} was refused: its time is over a day ahead, the clock of one of the two computers is wrong`);
    return saved === "old" ? "quiet" : "changed";
  }
  if (k.t === "rcpt") applyReceipts(r.db, device, k.items);
  else if (k.t === "have") noteHave(r.db, device, k.file, k.at, k.missing);
  else if (k.t === "delete") applyDelete(r.db, device, k.id, r.now, r.dir);
  else applyCancel(r.db, device, k.id, r.dir);
  return "changed";
}

export async function takeEnvelope(r: ReceiveCtx, c: Contact, env: Envelope, log: (line: string) => void): Promise<Taken> {
  const f = peekFrame(env);
  if (f.kind === FRAME.chunk) return takeChunk(r, c, env, f.file);
  if (f.kind === FRAME.control) return takeControl(r, c, env, log);
  return (await receiveContent(r.db, r.me, c, env, r.now, { dir: r.dir, ...(r.free ? { free: r.free } : {}) })) === "new" ? "message" : "quiet";
}
