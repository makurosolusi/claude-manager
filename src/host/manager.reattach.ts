import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { answeredRequests, checkpointPath, dropCheckpoint, handoffFileOf, writeJsonAtomic } from "./manager.checkpoint.ts";
import { withImages } from "./chat.images.ts";
import { ChatProcess, type ChatTimeouts } from "./chat.process.ts";
import { chatRoot, childIdentity, childPaths } from "./chat.stdio.ts";
import { HANDOFF_VERSION, type BootReport, type HandoffFile, type HandoffSummary } from "./host.handoff.types.ts";
import { PTY_DRAIN_MAX_MS } from "./host.busy.ts";
import type { ManagerRecord } from "./host.types.ts";
import type { TurnParts } from "../managers/turn.parts.ts";
import { APP_MARK } from "../policy/policy.orders.delivered.ts";
import { splitReply, stripRef } from "../tasks/reply.line.ts";
import type { WriterLocks } from "./host.writer.ts";
import { mcpConfigPath } from "./manager.spawn.ts";
import type { LiveChild } from "./manager.types.ts";

// The registry's side of a lossless host restart: the old host hands each chat child off (`handoff.json`, never a
// signal), the new host adopts it at boot and handles its output from the saved byte offset on.

/** How long a handoff waits for a child's queued stdin writes; one not drained by then is cut (fits the daemon's deadline). */
export const HANDOFF_WRITER_DRAIN_MS = 10_000;
/** How often a busy terminal child is re-checked for quiet during a handoff. */
export const PTY_QUIET_POLL_MS = 1_000;
/**
 * Cap of the note that carries turns a dead child never read to the next one: under the registry's note cap (`NOTE_MAX_CHARS`, which cuts
 * the start) by enough for the crash or restart note that may be appended to it.
 */
const REQUEUE_NOTE_MAX_CHARS = 7 * 1024;
/** Characters of the owner's unread message that its "Not sent" warning shows. */
const SAID_MAX_CHARS = 120;
const REQUEUE_CUT = "\n\n[claude-manager] (the rest did not fit in this note; check the conversation before redoing anything)";
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const errCode = (err: unknown) => (err as NodeJS.ErrnoException)?.code;

/** The text that hands turns a child never read (no `--replay-user-messages` echo) to the next child, appended to `note`. */
export function requeueNote(note: string | undefined, texts: string[]): string {
  const add = `[claude-manager] These messages reached your previous session but it ended before reading them:\n\n${texts.join("\n\n---\n\n")}`;
  const all = note ? `${note}\n\n${add}` : add;
  // Over the cap the end goes, never the start: the header says what these are, and the first message is the oldest.
  return all.length <= REQUEUE_NOTE_MAX_CHARS ? all : `${all.slice(0, REQUEUE_NOTE_MAX_CHARS - REQUEUE_CUT.length)}${REQUEUE_CUT}`;
}

/** The owner's own words in a written turn, without what the app put before them; null for a turn that is the app's. */
export function ownWords(text: string, parts: TurnParts | undefined): string | null {
  const said = splitReply(text.slice(parts?.at ?? parts?.brief?.[1] ?? 0)).text.trim();
  return said && (parts?.his || !said.startsWith(APP_MARK)) ? said : null;
}

/** Uuids of written turns the host looks after by itself (host.condense.ts: its own `/compact`, messages it keeps whole): a dead child's note leaves them out. */
export const hostTurns = new Set<string>();

/** What the page says about messages of `turns` that no child read: `uuids`, how many are his, and the start of the first. */
export const unreadOf = (uuids: string[], his: string[], was?: ManagerRecord["unread"]): NonNullable<ManagerRecord["unread"]> => {
  const said = was?.said ?? his[0]?.slice(0, SAID_MAX_CHARS);
  return { uuids: [...(was?.uuids ?? []), ...uuids], his: (was?.his ?? 0) + his.length, ...(said ? { said } : {}) };
};

/**
 * `requeueNote` on the record, plus what the page says about it (`unread`) and the turns' stored images: their uuids go to `noteImages`,
 * so the note's turn carries them again. `parts`: the dead child's, by uuid.
 */
export function requeueTurns(rec: ManagerRecord, base: string | undefined, unread: readonly { uuid: string; text: string }[], log: (m: string) => void, parts: Readonly<Record<string, TurnParts>> = {}): void {
  const turns = unread.filter((t) => !hostTurns.has(t.uuid));
  if (!turns.length) return void (base && (rec.note = base));
  // Without their ref lines: in the joined note those no longer end a message, and they name turns that are gone.
  rec.note = requeueNote(base, turns.map((t) => stripRef(t.text)));
  const his = turns.flatMap((t) => ownWords(t.text, parts[t.uuid]) ?? []);
  rec.unread = { ...unreadOf(turns.map((t) => t.uuid), his, rec.unread), ...(base ? {} : { chars: rec.note.length }) };
  try {
    const ids = withImages(turns.map((t) => t.uuid));
    if (ids.length) rec.noteImages = [...(rec.noteImages ?? []), ...ids];
  } catch (err) {
    log(`manager ${rec.id}: looking up the images of ${turns.length} unread turns failed, the note goes without them: ${msg(err)}`);
  }
}

/**
 * Boot: the valid `handoff.json` of each record, keyed by id. Every other chat dir (no record, no handoff, a bad file)
 * is removed: its child, if any, is reaped as after a crash. Windows has no handoff.
 */
export function loadHandoffs(records: Pick<ManagerRecord, "id">[], log: (line: string) => void, platform = process.platform): Map<string, HandoffFile> {
  const out = new Map<string, HandoffFile>();
  if (platform === "win32") return out;
  let names: string[];
  try {
    names = readdirSync(chatRoot());
  } catch (err) {
    if (errCode(err) !== "ENOENT") log(`boot: listing ${chatRoot()} failed, no child is reattached: ${msg(err)}`);
    return out;
  }
  const ids = new Set(records.map((r) => r.id));
  for (const id of names) {
    const p = childPaths(id);
    try {
      // No handoff.json (the old host was killed, or crashed): the checkpoint it kept current stands in for it.
      const f = ids.has(id) ? (JSON.parse(readFileSync(existsSync(p.handoff) ? p.handoff : checkpointPath(id), "utf8")) as HandoffFile) : null;
      if (f?.v === HANDOFF_VERSION && f.id === id) {
        out.set(id, f);
        continue;
      }
    } catch (err) {
      if (errCode(err) !== "ENOENT") log(`boot: manager ${id}: handoff file unreadable, its child is reaped: ${msg(err)}`);
    }
    rmSync(p.dir, { recursive: true, force: true });
  }
  return out;
}

/** What `handoffChildren` needs of the registry. */
export interface HandoffHost {
  live: ReadonlyMap<string, LiveChild>;
  terms: () => string[];
  /** Stops a terminal child if it is quiet; true when stopped. */
  stopWhenQuiet: (id: string) => Promise<boolean>;
  /** The manager's pending approvals: request id -> approval id. */
  approvalIds?: (id: string) => Record<string, string>;
  approvalClocks?: (id: string) => HandoffFile["approvalClocks"];
  log: (line: string) => void;
}

/** Test seams of `handoffChildren`. */
export interface HandoffOptions {
  writerDrainMs?: number;
  ptyDrainMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Hands every chat child to the next host: awaits its stdin writes, stops reading, writes `handoff.json`. Never signals
 * a child. A child that can't be handed off (pipes, writes not drained, no `meta.json`) is left as after a crash: the
 * next host reaps it and resumes it with the host-restart note. Terminal children get up to `ptyDrainMs` to be quiet
 * and are stopped then; the rest are cut (they die with the host, which owns their PTY).
 */
export async function handoffChildren(h: HandoffHost, o: HandoffOptions = {}): Promise<HandoffSummary> {
  const now = o.now ?? Date.now;
  const t0 = now();
  const handedOff: string[] = [];
  const cut: string[] = [];
  await Promise.all([...h.live].map(async ([id, l]) => {
    try {
      if (!existsSync(childPaths(id).meta)) throw new Error("it has no meta.json"); // checked before its reading stops
      const snap = await l.child.handoff(o.writerDrainMs ?? HANDOFF_WRITER_DRAIN_MS);
      if (!snap) throw new Error("its stdin writes did not drain in time, or it runs on pipes");
      writeJsonAtomic(childPaths(id).handoff, handoffFileOf(id, l, snap, h.approvalIds?.(id) ?? {}, h.approvalClocks?.(id)));
      handedOff.push(id);
    } catch (err) {
      h.log(`handoff: manager ${id} is cut and resumed by the next host: ${msg(err)}`);
      cut.push(id);
    }
  }));
  let terms = h.terms();
  const stopped = [...terms];
  for (const end = t0 + (o.ptyDrainMs ?? PTY_DRAIN_MAX_MS); terms.length; ) {
    const left: string[] = [];
    for (const id of terms) if (!(await h.stopWhenQuiet(id))) left.push(id);
    terms = left;
    if (!terms.length || now() >= end) break;
    await (o.sleep ?? Bun.sleep)(PTY_QUIET_POLL_MS);
  }
  for (const id of terms) h.log(`handoff: terminal manager ${id} still busy after ${o.ptyDrainMs ?? PTY_DRAIN_MAX_MS} ms; cut, resumed by the next host`);
  return { handedOff, cut: [...cut, ...terms], stopped: stopped.filter((id) => !terms.includes(id)), ms: now() - t0 };
}

/** What `reattachChildren` needs of the registry. */
export interface ReattachHost {
  handoffs: ReadonlyMap<string, HandoffFile>;
  locks: WriterLocks;
  /** The record, or null when it is gone. */
  find: (id: string) => ManagerRecord | null;
  /** Registers `child` as the manager's live child (events, approvals, exit) with the handed-off flags. */
  adopt: (rec: ManagerRecord, child: ChatProcess, f: HandoffFile) => void;
  /** An adoption failed: stop the child and leave the manager to resume as after a host-restart cut (`rec` null: its record is gone). */
  fail: (id: string, f: HandoffFile, rec: ManagerRecord | null) => void;
  log: (line: string) => void;
  timeouts?: Partial<ChatTimeouts>;
  /** Test seams: the identity check and the reattach itself. */
  identity?: (f: HandoffFile) => ReturnType<typeof childIdentity>;
  reattach?: (f: HandoffFile, alive: boolean) => ChatProcess;
}

/**
 * Boot: adopts every handed-off child. A live one (same pid, start time and `--mcp-config` in its argv) carries on; one
 * that died in the gap is drained and then goes through the normal exit path, so its last output is kept. The handoff
 * file is removed once used, so a later crash never adopts from a stale snapshot. A failed adoption stops the child and
 * counts as resumed: the manager comes back with the host-restart note (and any turn the child never read).
 */
export async function reattachChildren(h: ReattachHost): Promise<BootReport> {
  const t0 = performance.now();
  const r: BootReport = { reattached: 0, resumed: 0, replayMs: 0, lost: 0 };
  for (const [id, f] of h.handoffs) {
    await h.locks.withWriter(id, async () => {
      rmSync(childPaths(id).handoff, { force: true });
      dropCheckpoint(id);
      const rec = h.find(id);
      try {
        if (!rec) throw new Error("its record is gone");
        const who = (h.identity ?? ((x) => childIdentity({ pid: x.pid, startMs: x.startMs }, mcpConfigPath(id))))(f);
        // Ours but not the snapshot's process: never adopted on a guess, and never left running unsupervised either.
        if (who === "marked") throw new Error(`pid ${f.pid} carries this manager's --mcp-config but started at another time`);
        const alive = who === "same";
        h.adopt(rec, (h.reattach ?? ((x, a) => ChatProcess.reattach(id, x.pid, x, a, h.timeouts, answeredRequests(id))))(f, alive), f);
        if (alive) r.reattached++;
        else r.resumed++;
      } catch (err) {
        h.log(`boot: manager ${id}: reattaching pid ${f.pid} failed, so it is stopped and resumed: ${msg(err)}`);
        try {
          h.fail(id, f, rec);
          r.resumed++;
        } catch (failErr) {
          r.lost += f.unechoed.length; // its unread turns could not be carried to a note
          h.log(`boot: manager ${id}: stopping pid ${f.pid} after a failed reattach failed too: ${msg(failErr)}`);
        }
      }
    });
  }
  r.replayMs = Math.round(performance.now() - t0);
  return r;
}
