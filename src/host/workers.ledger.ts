import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { dirname, join } from "node:path";
import { lastTokens } from "../managers/subagent.read.ts";
import { findTranscript } from "../managers/transcript.read.ts";
import { readBeats, workerHealth } from "../policy/heartbeat.ts";
import { termLedgerPath } from "./term.paths.ts";
import { WORKER_PROMPT_MAX_BYTES, capBytes } from "./workers.carry.ts";
import { STOP_NOT_CONFIRMED, StopTimeouts } from "./workers.control.ts";
// Circular with workers.registry.ts (it imports `subagentTranscripts`); safe, the constant is read only at call time.
import { WORKERS_KEEP_FINISHED } from "./workers.registry.ts";
import type { WorkerBrief, WorkerStatus, WorkerView } from "./workers.types.ts";
import { WorkersFileSync, writeUnsafeFile, type WorkersFile } from "./workers.unsafe.ts";

// The workers of a terminal-mode manager, from the hook ledger `hostDir()/term/<managerId>.jsonl` (written by
// `src/commands/hook*.ts`). Same surface as the chat `WorkerRegistry`. The host can't reach a TUI's control channel, so
// a stop or pause lists the worker in the drain file and the hook stops it; it stays `stopping` until its SubagentStop
// (or, unconfirmed, until the same timeout as chat mode puts it back to running).

/** One ledger line. */
export interface LedgerLine {
  ts: string | number;
  ev: "subagent_start" | "subagent_stop" | "prompt" | "stop" | "notify";
  agent_id?: string;
  agent_type?: string;
  transcript?: string;
  kind?: string;
}

/** A ledger line's time in ms (0 when unparseable). */
export const ledgerTime = (l: LedgerLine) => (typeof l.ts === "number" ? l.ts : Date.parse(l.ts) || 0);

const SAFE_ID = /^[\w-]+$/;
const LIVE = new Set<WorkerStatus>(["running", "stopping"]);
const FINAL = new Set<WorkerStatus>(["stopped", "completed", "failed"]);
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The main transcript is looked up on every call for this long after the first miss... */
export const TRANSCRIPT_EAGER_MS = 10_000;
/** ...then at most this often (the lookup scans the projects dir; views are built on every 1 s ledger tick). */
export const TRANSCRIPT_RETRY_MS = 5_000;

/** `agentId => <project>/<sessionId>/subagents/agent-<id>.jsonl` next to the session's main transcript, when it exists. */
export function subagentTranscripts(
  transcriptOf: (sessionId: string) => string | null, sessionId: string, now: () => number = Date.now,
): (agentId: string) => string | null {
  let dir: string | null = null;
  let firstMiss: number | null = null;
  let lastTry = 0;
  return (agentId) => {
    if (!dir) {
      const t = now();
      if (firstMiss !== null && t - firstMiss >= TRANSCRIPT_EAGER_MS && t - lastTry < TRANSCRIPT_RETRY_MS) return null;
      lastTry = t;
      const main = transcriptOf(sessionId);
      if (!main) {
        firstMiss ??= t;
        return null;
      }
      dir = join(dirname(main), sessionId, "subagents");
    }
    const path = join(dir, `agent-${agentId}.jsonl`);
    return existsSync(path) ? path : null;
  };
}

/** The tokens of a worker transcript's latest request (`lastTokens`), or null without a path or usage; a failed read is logged. */
export function transcriptTokens(path: string | null, log: (line: string) => void): number | null {
  if (!path) return null;
  try {
    return lastTokens(path);
  } catch (err) {
    log(`worker tokens unavailable: ${msg(err)}`);
    return null;
  }
}

/** The text of the first user line of a subagent transcript (its brief), or null when there is no file or no such line. */
export function firstUserText(path: string): string | null {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`read subagent transcript ${path}: ${msg(err)}`, { cause: err });
  }
  for (const line of text.split("\n")) {
    if (!line.includes('"user"')) continue;
    let j: { type?: string; message?: { content?: unknown } };
    try {
      j = JSON.parse(line) as typeof j;
    } catch {
      continue; // a line the CLI is still writing; the next user line (if any) is read instead
    }
    if (j.type !== "user") continue;
    const c = j.message?.content;
    if (typeof c === "string") return c;
    const block = Array.isArray(c) ? (c as { type?: string; text?: unknown }[]).find((b) => b.type === "text" && typeof b.text === "string") : undefined;
    if (block) return block.text as string;
  }
  return null;
}

interface Rec {
  agentId: string; type: string; startedAt: string; status: WorkerStatus; by: WorkerView["by"];
  stopTo: "stopped" | "paused" | null; transcript: string | null; lastNote: string | null;
  endedAt: string | null;
}

export interface TerminalWorkersOptions {
  managerId: string;
  /** Replaces `termLedgerPath(managerId)` (tests). */
  ledgerPath?: string;
  /** Replaces `findTranscript` for the manager's transcript (tests). */
  transcriptOf?: (sessionId: string) => string | null;
  /** Replaces `writeUnsafeFile` (tests). */
  writeFile?: (managerId: string, file: WorkersFile | null) => void;
  /** Where a malformed ledger line is logged; default silent. */
  log?: (line: string) => void;
  /** The `stopping` timeout's timers (tests; default `setTimeout`/`clearTimeout`). */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/** One per terminal-mode manager. Each read takes only the ledger bytes after the last complete line it applied. */
export class TerminalWorkers {
  private readonly recs = new Map<string, Rec>(); // by agent id, oldest first
  private readonly o: Required<TerminalWorkersOptions>;
  private readonly transcriptOf: (agentId: string) => string | null;
  private readonly file: WorkersFileSync;
  private readonly timeouts: StopTimeouts;
  private offset = 0; // ledger bytes applied (always at a line end)
  private unseen: LedgerLine[] = []; // lines read but not yet handed to `poll`

  constructor(o: TerminalWorkersOptions) {
    if (!SAFE_ID.test(o.managerId)) throw new Error(`terminal workers: invalid manager id ${JSON.stringify(o.managerId)}`);
    this.o = {
      ledgerPath: termLedgerPath(o.managerId), transcriptOf: findTranscript, writeFile: writeUnsafeFile, log: () => {},
      setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>), ...o,
    };
    this.transcriptOf = subagentTranscripts(this.o.transcriptOf, o.managerId);
    this.file = new WorkersFileSync(o.managerId, this.o.writeFile);
    // A retry rewrites the drain file (the hook's only channel), in case it was lost.
    this.timeouts = new StopTimeouts({ ...this.o, retryStop: async () => (this.file.remove(), this.sync()) });
  }

  /** One ledger read: applies the worker lines and returns every line new since the last `poll` (the registry's tick). */
  poll(): LedgerLine[] {
    this.refresh();
    return this.unseen.splice(0);
  }

  list(): WorkerView[] {
    this.refresh();
    return this.cached();
  }

  /** The workers as of the last read, without reading the ledger. */
  cached(): WorkerView[] {
    return [...this.recs.values()].map((r) => this.view(r));
  }

  /**
   * A worker still runs as of the last read and either started within `maxMs` or its beat says it works (a long run
   * stays busy while its hooks beat; a record whose stop was missed stops counting after `maxMs`). Same rule as chat mode.
   */
  busy(now: number, maxMs: number): boolean {
    const live = [...this.recs.values()].filter((r) => LIVE.has(r.status));
    if (live.length === 0) return false;
    const beats = readBeats(this.o.managerId);
    return live.some((r) => {
      const b = beats.get(r.agentId);
      return now - Date.parse(r.startedAt) < maxMs || (!!b && ["working", "waiting-shell"].includes(workerHealth(b, now).state));
    });
  }

  find(id: string): WorkerView | null {
    this.refresh();
    const r = this.recs.get(id);
    return r ? this.view(r) : null;
  }

  /** What the worker was asked: the first user line of its transcript, capped. Null without a transcript. Host-only. */
  brief(id: string): WorkerBrief | null {
    const r = (this.refresh(), this.recs.get(id));
    const path = r && (r.transcript ?? this.transcriptOf(r.agentId));
    const prompt = path ? firstUserText(path) : null;
    return r && prompt !== null ? { type: r.type, description: "", prompt: capBytes(prompt, WORKER_PROMPT_MAX_BYTES) } : null;
  }

  /** Records a host control; `stopping` lists it in the drain file until its SubagentStop makes it `stopTo`. False when unknown. */
  markControlled(id: string, status: "paused" | "stopped" | "running" | "stopping", by: "manager" | "owner" | "host", stopTo: "stopped" | "paused" = "stopped"): boolean {
    const r = (this.refresh(), this.recs.get(id));
    if (!r) return false;
    Object.assign(r, { status, by, stopTo: status === "stopping" ? stopTo : null, lastNote: null });
    if (status === "stopped") r.endedAt ??= new Date().toISOString();
    if (status === "running") r.endedAt = null;
    this.timeouts.disarm(id);
    const giveUp = () => {
      Object.assign(r, { status: "running", stopTo: null, lastNote: STOP_NOT_CONFIRMED });
      this.sync();
    };
    if (status === "stopping") this.timeouts.arm(id, () => id, () => r.status === "stopping", giveUp);
    this.sync();
    return true;
  }

  /** Clears the `stopping` timers and removes the drain file. */
  dispose(): void {
    this.timeouts.clear();
    this.file.remove();
  }

  private refresh(): void {
    for (const line of this.readNew()) {
      let l: LedgerLine;
      try {
        l = JSON.parse(line) as LedgerLine;
      } catch (err) {
        this.o.log(`terminal ledger ${this.o.ledgerPath} line skipped: ${msg(err)}`);
        continue;
      }
      this.apply(l);
      this.unseen.push(l);
    }
    this.prune();
    this.sync();
  }

  /** Keeps the newest WORKERS_KEEP_FINISHED ended workers (chat mode's cap); running, stopping and paused ones stay. */
  private prune(): void {
    const finished = [...this.recs.values()].filter((r) => FINAL.has(r.status));
    for (const r of finished.slice(0, Math.max(0, finished.length - WORKERS_KEEP_FINISHED))) this.recs.delete(r.agentId);
  }

  /** The complete lines after `offset`; a line still being written waits for the next read. */
  private readNew(): string[] {
    let fd: number;
    try {
      fd = openSync(this.o.ledgerPath, "r");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw new Error(`read terminal ledger ${this.o.ledgerPath}: ${msg(err)}`, { cause: err });
    }
    try {
      const size = fstatSync(fd).size;
      if (size <= this.offset) return [];
      const buf = Buffer.alloc(size - this.offset);
      const n = readSync(fd, buf, 0, buf.length, this.offset);
      const end = buf.subarray(0, n).lastIndexOf(0x0a);
      if (end < 0) return [];
      this.offset += end + 1;
      return buf.subarray(0, end).toString("utf8").split("\n");
    } catch (err) {
      throw new Error(`read terminal ledger ${this.o.ledgerPath}: ${msg(err)}`, { cause: err });
    } finally {
      closeSync(fd);
    }
  }

  private apply(l: LedgerLine): void {
    const id = l.agent_id;
    if (!id || !SAFE_ID.test(id)) return;
    const r = this.recs.get(id);
    if (l.ev === "subagent_start") {
      // A start of a known, ended worker is its revival (SendMessage): running again.
      if (r && !LIVE.has(r.status)) Object.assign(r, { status: "running", stopTo: null, lastNote: null, endedAt: null });
      if (!r) {
        const startedAt = new Date(ledgerTime(l)).toISOString();
        this.recs.set(id, { agentId: id, type: l.agent_type || "general-purpose", startedAt, status: "running", by: null, stopTo: null, transcript: null, lastNote: null, endedAt: null });
      }
    } else if (l.ev === "subagent_stop") {
      // An internal agent's stop has an empty agent_type and no start (spike S6): ignored.
      if (!r || l.agent_type === "") return;
      if (typeof l.transcript === "string" && l.transcript) r.transcript = l.transcript;
      this.timeouts.disarm(id);
      if (r.status === "stopping") Object.assign(r, { status: r.stopTo ?? "stopped", stopTo: null });
      else if (r.status === "running") r.status = "completed";
      if (FINAL.has(r.status) && ledgerTime(l)) r.endedAt ??= new Date(ledgerTime(l)).toISOString();
    }
  }

  private view(r: Rec): WorkerView {
    const transcriptPath = r.transcript && existsSync(r.transcript) ? r.transcript : this.transcriptOf(r.agentId);
    const tokens = transcriptTokens(transcriptPath, this.o.log);
    return {
      taskId: r.agentId, agentId: r.agentId, type: r.type, description: "", status: r.status, by: r.by, startedAt: r.startedAt,
      lastTool: null, unsafe: false, transcriptPath, ...(tokens !== null ? { tokens } : {}), ...(r.lastNote ? { lastNote: r.lastNote } : {}), ...(r.endedAt ? { endedAt: r.endedAt } : {}),
    };
  }

  /** Writes the drain file (the `stopping` workers) when it changed. */
  private sync(): void {
    this.file.sync([], [...this.recs.values()].filter((r) => r.status === "stopping").map((r) => ({ id: r.agentId, stopTo: r.stopTo })));
  }
}
