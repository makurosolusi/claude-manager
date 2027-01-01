import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { readBeats, validBeatId, workerHealth } from "../policy/heartbeat.ts";
import { readTrace, type TraceEvent } from "../supervise/worker.trace.ts";
import { uncheckedLabel } from "./verify.label.ts";
import { type CheckClass, evidenceOf, failed, inClass, passed } from "./verify.match.ts";
import { releaseClears } from "./verify.release.ts";
import { clearNeed, lookOf, otherOpen, pending, screenOpen } from "./verify.screen.ts";
import { noteOutcome } from "./verify.track.ts";
import { listRecords, readManagerTranscript, verifyDir, writeRecord } from "./verify.store.ts";
import { GATE_FEEDBACK_PREFIX, ridOf, type ReportRecord, type ResolveHow, UNVERIFIED_RE } from "./verify.types.ts";

// The gate (plan §4 "Resolution", critic items 3, 4, 17, 21): which worker reports still need the manager's own check,
// read from the manager transcript after each record's `mgrOffset`. Used by the Stop hook and the node_report done gate.

/** Blocks per record before the gate lets the turn end and tells the owner. */
export const GATE_MAX_BLOCKS = 2;
/** Longest block reason, in characters. */
export const GATE_REASON_MAX = 240;
/** A stop beat this old with no record means the check never ran (the sync hook failed or timed out). */
export const UNCHECKED_GRACE_MS = 10_000;
/** Most `readTrace` calls (4 MiB each) per scan of the manager transcript. */
const GATE_READ_MAX_READS = 8;
/** Bytes of a running worker's transcript searched for a cited rid (its brief is the first line). */
const BRIEF_HEAD_BYTES = 64 * 1024;
/** A completion claim in the manager's reply, English and Indonesian (critic item 3). */
export const COMPLETION_RE = /\b(?:done|fixed|merged|pass(?:ed|es)|complete[ds]?|selesai|beres|lulus)\b/i;
/**
 * Manager-transcript bytes one gate pass spends on whole reads (report to end) across all open records. A report further
 * back is checked against the file's last this-many bytes, read once more per pass; if that leaves it open, one stderr
 * line says so.
 */
export const GATE_READ_BUDGET_BYTES = 16 * 1024 * 1024;
const DIFF_CMD = /\bgit\s+(?:-C\s+\S+\s+)?(?:diff|show)\b/;
const UNCHECKED = "unchecked";

const fileSize = (path: string | null): number => {
  if (!path) return 0;
  try {
    return statSync(path).size;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw new Error(`stat manager transcript ${path}: ${(err as Error).message}`, { cause: err });
  }
};

/** Transcript events (manager or worker) from `offset` on, in bounded reads. */
export function traceEvents(path: string, offset: number): TraceEvent[] {
  const out: TraceEvent[] = [];
  let at = offset;
  let seq = 0;
  for (let i = 0; i < GATE_READ_MAX_READS; i++) {
    const r = readTrace(path, at, seq);
    out.push(...r.events);
    if (r.offset === at) break;
    at = r.offset;
    seq = r.seq;
  }
  return out;
}

/** How a record's files and commits show up in a command or its output: paths relative to the worker's cwd (else the basename) and short hashes. */
function refsOf(r: ReportRecord): string[] {
  const files = r.files.map((f) => {
    const rel = r.cwd ? relative(r.cwd, f) : "";
    return rel && !rel.startsWith("..") ? rel : basename(f);
  });
  return [...files, ...r.commits.map((c) => c.slice(0, 7))];
}

const CLAIM_CLASSES: Record<string, CheckClass[]> = { tests: ["tests"], build: ["build"], typecheck: ["typecheck"], lint: ["lint"], fixed: ["tests", "build", "typecheck", "lint"] };

/** How the manager cleared the record in `events` (or in its reply), or null. */
export function resolutionOf(r: ReportRecord, events: TraceEvent[], reply: string): { how: ResolveHow; ref: string } | null {
  const texts = [reply, ...events.flatMap((e) => (e.kind === "text" ? [e.text] : []))];
  if (texts.some((t) => [...t.matchAll(UNVERIFIED_RE)].some((m) => m[1]!.toLowerCase() === r.rid))) return { how: "labelled-unverified", ref: r.rid };
  const results = new Map(events.flatMap((e) => (e.kind === "result" ? [[e.id, e.text] as const] : [])));
  const refs = refsOf(r);
  const mentions = (cmd: string, text: string) => refs.some((f) => cmd.includes(f) || text.includes(f));
  const classes = new Set(r.checks.flatMap((c) => CLAIM_CLASSES[c.claim.kind] ?? []));
  const anyCheck = r.risk.reasons.includes(UNCHECKED); // nothing to match: any passing check counts
  for (const e of evidenceOf(events)) {
    const text = results.get(e.toolUseId) ?? "";
    if (e.exit === 0 && DIFF_CMD.test(e.cmd) && text.includes("@@") && mentions(e.cmd, text)) return { how: "diff", ref: e.toolUseId };
    if (!passed(e)) continue;
    if (releaseClears(r, e)) return { how: "check", ref: e.toolUseId }; // the manager's own preflight / gh run view / gh release view, scoped to this report
    const cls = (["tests", "build", "typecheck", "lint"] as const).filter((c) => inClass(e, c));
    if (cls.some((c) => classes.has(c)) || (cls.length && (anyCheck || mentions(e.cmd, text)))) return { how: "check", ref: e.toolUseId };
  }
  return null;
}

/** True when the manager's own check of a class the report claimed failed: the report was wrong (P2-D). */
export function failedCheckOf(r: ReportRecord, events: TraceEvent[]): boolean {
  const classes = new Set(r.checks.flatMap((c) => CLAIM_CLASSES[c.claim.kind] ?? []));
  return evidenceOf(events).some((e) => failed(e) && [...classes].some((c) => inClass(e, c)));
}

/** A record for a worker that stopped with no record: unchecked, so it needs verification (critic item 21). */
function uncheckedRecord(key: string, agentId: string, beat: { ts: number; type: string; cwd?: string }, mgrOffset: number): ReportRecord {
  const rid = ridOf(agentId);
  return {
    v: 1, rid, key, agentId, role: beat.type, model: "", cwd: beat.cwd ?? "", at: new Date(beat.ts).toISOString(), status: null, briefHash: "",
    files: [], commits: [], risk: { level: "low", reasons: [UNCHECKED] }, checks: [], shape: { chars: 0, reshaped: false },
    need: "verify", spot: false, blocks: 0, mgrOffset, label: uncheckedLabel(rid, beat.type),
  };
}

/**
 * `<project>/<session>/subagents` beside a main transcript `<project>/<session>.jsonl`: where Claude Code writes each
 * Agent/Task worker's own transcript. Internal agents (the compaction summarizer, which can carry the main agent's type)
 * fire SubagentStop and get a stop beat but have no file there.
 */
export const subagentsDir = (transcript: string): string => join(dirname(transcript), basename(transcript, ".jsonl"), "subagents");

/** True when `agentId` is a real worker of the session whose main transcript is `transcript` (its own transcript exists). */
export const isWorkerOf = (transcript: string, agentId: string): boolean => existsSync(join(subagentsDir(transcript), `agent-${agentId}.jsonl`));

/**
 * Records for stop beats newer than this manager's first record that have none (older workers predate the hook). Only
 * real workers count: a stop beat with no worker transcript (an internal agent), or no manager transcript to find it
 * from, never becomes an unchecked record.
 */
function addUnchecked(key: string, records: ReportRecord[], transcript: string | null, now: number): ReportRecord[] {
  if (!records.length || !transcript) return [];
  const since = Date.parse(records[0]!.at);
  const known = new Set(records.map((r) => r.agentId));
  const added: ReportRecord[] = [];
  for (const [id, b] of readBeats(key)) {
    if (b.ev !== "stop" || known.has(id) || b.ts < since || now - b.ts < UNCHECKED_GRACE_MS || !isWorkerOf(transcript, id)) continue;
    const r = uncheckedRecord(key, id, b, fileSize(transcript));
    writeRecord(r);
    added.push(r);
  }
  return added;
}

/**
 * The records of manager `key` that still need its verification. Stop beats without a record become unchecked records;
 * records the transcript (from their `mgrOffset`) or `reply` clears are marked resolved on disk.
 */
export function openRecords(key: string, o: { transcript: string | null; reply: string; now?: number; budget?: number }): ReportRecord[] {
  const now = o.now ?? Date.now();
  const all = listRecords(key);
  const waiting = [...all, ...addUnchecked(key, all, o.transcript, now)].filter(pending);
  if (!waiting.length) return [];
  const size = fileSize(o.transcript);
  const byOffset = new Map<number, TraceEvent[]>();
  const whole = o.budget ?? GATE_READ_BUDGET_BYTES;
  let budget = whole;
  let skipped = 0;
  const readAt = (from: number): TraceEvent[] => {
    if (!byOffset.has(from)) byOffset.set(from, traceEvents(o.transcript!, from));
    return byOffset.get(from)!;
  };
  /** Events after `offset`, never before it; `partial` when what lies between `offset` and them was not read. */
  const eventsFrom = (offset: number): { events: TraceEvent[]; partial: boolean } => {
    if (!o.transcript || size <= offset) return { events: [], partial: false };
    if (byOffset.has(offset)) return { events: readAt(offset), partial: false };
    if (size - offset <= budget) {
      budget -= size - offset;
      return { events: readAt(offset), partial: false };
    }
    if (offset < size - whole) return { events: readAt(size - whole), partial: true };
    // Within reach of the end but the budget is spent: the file's end would start before the report, so take the
    // furthest-back read that starts after it.
    const later = Math.min(...[...byOffset.keys()].filter((from) => from > offset));
    return { events: byOffset.get(later) ?? [], partial: true };
  };
  // Open ones before given-up ones, each newest first (largest offset = shortest read), so the read budget covers as
  // many open records as it can. A picture opened after a report was also opened after every older one.
  const updated = new Map<string, ReportRecord>();
  const at = new Date(now).toISOString();
  let look: { ref: string; offset: number } | null = null;
  for (const r of [...waiting].sort((a, b) => Number(!!a.resolved) - Number(!!b.resolved) || b.mgrOffset - a.mgrOffset)) {
    const { events, partial } = eventsFrom(r.mgrOffset);
    const ref = lookOf(events);
    if (ref && (!look || r.mgrOffset > look.offset)) look = { ref, offset: r.mgrOffset };
    const res = resolutionOf(r, events, o.reply);
    if (!res && !r.resolved && failedCheckOf(r, events)) noteOutcome(r, "wrong", "check", at);
    let next = r;
    if (res?.how === "labelled-unverified") next = r.resolved ? r : { ...r, resolved: { ...res, at } };
    else {
      if (res && otherOpen(r)) next = clearNeed(next, "other", { ...res, at });
      if (look && r.mgrOffset <= look.offset && screenOpen(next)) next = clearNeed(next, "screen", { how: "check", ref: look.ref, at });
    }
    if (partial && !next.resolved) skipped++;
    if (next === r) continue;
    writeRecord(next);
    updated.set(r.rid, next);
  }
  if (skipped) process.stderr.write(`claude-manager verify: gate for ${key} read its ${GATE_READ_BUDGET_BYTES} byte budget; ${skipped} older report(s) not checked against the transcript stay open\n`);
  return waiting.map((r) => updated.get(r.rid) ?? r).filter((r) => !r.resolved);
}

/** Briefs of this manager's running workers (first bytes of each transcript), to see which rid a review in flight cites. */
export function runningBriefs(key: string, transcript: string | null, sessionId: string, now = Date.now()): string {
  if (!transcript) return "";
  const dir = join(dirname(transcript), sessionId, "subagents");
  const out: string[] = [];
  for (const [id, b] of readBeats(key)) {
    const state = workerHealth(b, now).state;
    if (state === "done" || state === "ended") continue;
    const path = join(dir, `agent-${id}.jsonl`);
    let fd: number;
    try {
      fd = openSync(path, "r");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue; // started, transcript not written yet
      throw new Error(`read worker brief ${path}: ${(err as Error).message}`, { cause: err });
    }
    try {
      const buf = Buffer.alloc(BRIEF_HEAD_BYTES);
      out.push(buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).toString("utf8"));
    } finally {
      closeSync(fd);
    }
  }
  return out.join("\n");
}

const brief = (r: ReportRecord) => `${r.rid}${r.risk.level === "high" ? ` (risk high: ${r.risk.reasons.join(", ")})` : r.risk.reasons.includes(UNCHECKED) ? " (unchecked)" : ""}`;

const LOOK_TEXT = "look at the changed screen (screenshot) and compare it with the standard pattern";

/** What the manager can still do about these records. */
function gateTail(open: ReportRecord[]): string {
  if (!open.some(screenOpen)) return ". Before reporting done: read its diff, run its check, get a review by another model (rid in the brief), or write [unverified <rid>].";
  const other = open.some(otherOpen) ? "check its diff or tests, and " : "";
  return `. Before done: ${other}${LOOK_TEXT}, or write [unverified <rid>].`;
}

/** The block reason for open records, within GATE_REASON_MAX. */
export function gateReason(open: ReportRecord[]): string {
  const tail = gateTail(open);
  let list = open.map(brief).join(", ");
  const room = GATE_REASON_MAX - tail.length - GATE_FEEDBACK_PREFIX.length;
  if (list.length > room) list = `${list.slice(0, room - 1)}…`;
  return `${GATE_FEEDBACK_PREFIX}${list}${tail}`;
}

export type GateResult = { block: string; notify: ReportRecord[] } | { block: null; notify: ReportRecord[] };

/**
 * The Stop gate (critic item 3): blocks only when the reply claims completion and an open record is not cited by a
 * running worker's brief (a review in flight). After GATE_MAX_BLOCKS blocks on a record it is marked owner-notified and
 * returned in `notify`. No open record, or no completion claim: the need carries forward silently.
 */
export function stopGate(key: string, o: { transcript: string | null; reply: string; inFlight: string; now?: number }): GateResult {
  const now = o.now ?? Date.now();
  if (!COMPLETION_RE.test(o.reply)) return { block: null, notify: [] };
  const pending = openRecords(key, { ...o, now }).filter((r) => !o.inFlight.toLowerCase().includes(r.rid));
  const at = new Date(now).toISOString();
  const notify = pending.filter((r) => r.blocks >= GATE_MAX_BLOCKS).map((r) => ({ ...r, resolved: { how: "owner-notified" as const, at, ref: "stop-gate" } }));
  const block = pending.filter((r) => r.blocks < GATE_MAX_BLOCKS).map((r) => ({ ...r, blocks: r.blocks + 1 }));
  for (const r of [...notify, ...block]) writeRecord(r);
  return { block: block.length ? gateReason(block) : null, notify };
}

/** Why a `done` node report from manager `key` is refused (records still open and not cited as `[unverified r-…]` in `text`), or null. */
export function doneRefusal(key: string | null | undefined, text: string): string | null {
  if (!validBeatId(key) || !existsSync(verifyDir(key))) return null;
  const open = openRecords(key, { transcript: readManagerTranscript(key), reply: text });
  return open.length ? `Not reported: ${gateReason(open)}` : null;
}

/** `doneRefusal` that fails open: an unreadable record or transcript never blocks a report; it is one stderr line. */
export function doneGate(key: string | null | undefined, text: string): string | null {
  try {
    return doneRefusal(key, text);
  } catch (err) {
    process.stderr.write(`claude-manager verify: done gate for ${String(key).slice(0, 64)} skipped (${(err as Error).message.slice(0, 300)})\n`);
    return null;
  }
}
