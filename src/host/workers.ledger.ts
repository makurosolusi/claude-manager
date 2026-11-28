import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { findTranscript } from "../managers/transcript.read.ts";
import { hostDir } from "./host.paths.ts";
import { WORKER_PROMPT_MAX_BYTES, capBytes } from "./workers.carry.ts";
import type { WorkerBrief, WorkerStatus, WorkerView } from "./workers.types.ts";
import { WorkersFileSync, writeUnsafeFile, type WorkersFile } from "./workers.unsafe.ts";

// The workers of a terminal-mode manager, from the hook ledger `hostDir()/term/<managerId>.jsonl` (written by
// `src/commands/hook*.ts`). Same surface as the chat `WorkerRegistry`. The host can't reach a TUI's control channel, so
// a stop or pause lists the worker in the drain file and the hook stops it; it stays `stopping` until its SubagentStop.

/** One ledger line. */
export interface LedgerLine {
  ts: string | number;
  ev: "subagent_start" | "subagent_stop" | "prompt" | "stop" | "notify";
  agent_id?: string;
  agent_type?: string;
  transcript?: string;
  kind?: string;
}

export const termLedgerPath = (managerId: string) => join(hostDir(), "term", `${managerId}.jsonl`);

const SAFE_ID = /^[\w-]+$/;
const LIVE = new Set<WorkerStatus>(["running", "stopping"]);
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** `agentId => <project>/<sessionId>/subagents/agent-<id>.jsonl` next to the session's main transcript, when it exists. */
export function subagentTranscripts(transcriptOf: (sessionId: string) => string | null, sessionId: string): (agentId: string) => string | null {
  let dir: string | null = null;
  return (agentId) => {
    if (!dir) {
      const main = transcriptOf(sessionId);
      if (!main) return null;
      dir = join(dirname(main), sessionId, "subagents");
    }
    const path = join(dir, `agent-${agentId}.jsonl`);
    return existsSync(path) ? path : null;
  };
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
  stopTo: "stopped" | "paused" | null; transcript: string | null;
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
}

/** One per terminal-mode manager. Reads the ledger on each call. */
export class TerminalWorkers {
  private readonly recs = new Map<string, Rec>(); // by agent id, oldest first
  private readonly o: Required<TerminalWorkersOptions>;
  private readonly transcriptOf: (agentId: string) => string | null;
  private readonly file: WorkersFileSync;
  private applied = 0; // ledger lines applied

  constructor(o: TerminalWorkersOptions) {
    if (!SAFE_ID.test(o.managerId)) throw new Error(`terminal workers: invalid manager id ${JSON.stringify(o.managerId)}`);
    this.o = { ledgerPath: termLedgerPath(o.managerId), transcriptOf: findTranscript, writeFile: writeUnsafeFile, log: () => {}, ...o };
    this.transcriptOf = subagentTranscripts(this.o.transcriptOf, o.managerId);
    this.file = new WorkersFileSync(o.managerId, this.o.writeFile);
  }

  list(): WorkerView[] {
    this.refresh();
    return [...this.recs.values()].map((r) => this.view(r));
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
  markControlled(id: string, status: "paused" | "stopped" | "running" | "stopping", by: "manager" | "owner", stopTo: "stopped" | "paused" = "stopped"): boolean {
    const r = (this.refresh(), this.recs.get(id));
    if (!r) return false;
    Object.assign(r, { status, by, stopTo: status === "stopping" ? stopTo : null });
    this.sync();
    return true;
  }

  /** Removes the drain file. */
  dispose(): void {
    this.file.remove();
  }

  // ponytail: re-reads the whole ledger per call; read from a byte offset if ledgers grow large.
  private refresh(): void {
    let text: string;
    try {
      text = readFileSync(this.o.ledgerPath, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      throw new Error(`read terminal ledger ${this.o.ledgerPath}: ${msg(err)}`, { cause: err });
    }
    const lines = text.split("\n").slice(0, -1); // the last piece is empty or a line still being written
    for (; this.applied < lines.length; this.applied++) {
      const line = lines[this.applied]!;
      let l: LedgerLine;
      try {
        l = JSON.parse(line) as LedgerLine;
      } catch (err) {
        this.o.log(`terminal ledger ${this.o.ledgerPath} line ${this.applied + 1} skipped: ${msg(err)}`);
        continue;
      }
      this.apply(l);
    }
    this.sync();
  }

  private apply(l: LedgerLine): void {
    const id = l.agent_id;
    if (!id || !SAFE_ID.test(id)) return;
    const r = this.recs.get(id);
    if (l.ev === "subagent_start") {
      // A start of a known, ended worker is its revival (SendMessage): running again.
      if (r && !LIVE.has(r.status)) Object.assign(r, { status: "running", stopTo: null });
      if (!r) {
        const startedAt = new Date(typeof l.ts === "number" ? l.ts : Date.parse(l.ts) || 0).toISOString();
        this.recs.set(id, { agentId: id, type: l.agent_type || "general-purpose", startedAt, status: "running", by: null, stopTo: null, transcript: null });
      }
    } else if (l.ev === "subagent_stop") {
      // An internal agent's stop has an empty agent_type and no start (spike S6): ignored.
      if (!r || l.agent_type === "") return;
      if (typeof l.transcript === "string" && l.transcript) r.transcript = l.transcript;
      if (r.status === "stopping") Object.assign(r, { status: r.stopTo ?? "stopped", stopTo: null });
      else if (r.status === "running") r.status = "completed";
    }
  }

  private view(r: Rec): WorkerView {
    const transcriptPath = r.transcript && existsSync(r.transcript) ? r.transcript : this.transcriptOf(r.agentId);
    return {
      taskId: r.agentId, agentId: r.agentId, type: r.type, description: "", status: r.status, by: r.by, startedAt: r.startedAt,
      lastTool: null, unsafe: false, transcriptPath,
    };
  }

  /** Writes the drain file (the `stopping` workers) when it changed. */
  private sync(): void {
    this.file.sync([], [...this.recs.values()].filter((r) => r.status === "stopping").map((r) => ({ id: r.agentId, stopTo: r.stopTo })));
  }
}
