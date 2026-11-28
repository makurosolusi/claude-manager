import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { findTranscript } from "../managers/transcript.read.ts";
import type { ToolUse, UiEvent } from "./chat.events.ts";
import { isUnsafeCall } from "./crash.recovery.ts";
import { hostDir } from "./host.paths.ts";
import type { WorkerBrief, WorkerStatus, WorkerView } from "./workers.types.ts";

// The workers (subagents) of one manager, built from its chat events (task_* lines unverified, so tool_use/tool_result
// alone also work), plus the unsafe-worker file the PreToolUse hook's unsafe-stop guard reads.

/** Max brief prompt; below USER_MESSAGE_MAX_BYTES so a re-launch message with it still fits. */
export const WORKER_PROMPT_MAX_BYTES = 16 * 1024;
/** Finished workers kept per manager; older finished ones drop. */
export const WORKERS_KEEP_FINISHED = 50;

const AGENT_TOOLS = new Set(["Agent", "Task"]);
const AGENT_ID_TEXT = /agentId:\s*([\w-]+)/;
const SAFE_ID = /^[\w-]+$/;
const FINAL = new Set<WorkerStatus>(["stopped", "completed", "failed"]);
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** `hostDir()/workers/<managerId>.json` = `{ unsafe: string[] }`, the task ids of workers with an unsafe open Bash call. */
export const workersUnsafePath = (managerId: string) => join(hostDir(), "workers", `${managerId}.json`);

/** Writes the unsafe file atomically (dir 0700, file 0600), or removes it when `ids` is null. */
export function writeUnsafeFile(managerId: string, ids: string[] | null): void {
  const path = workersUnsafePath(managerId);
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    if (ids === null) return rmSync(path, { force: true });
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    chmodSync(dirname(path), 0o700);
    writeFileSync(tmp, `${JSON.stringify({ unsafe: ids })}\n`, { mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`${ids === null ? "remove" : "write"} unsafe workers file ${path}: ${msg(err)}`, { cause: err });
  }
}

/** Cuts `s` to at most `max` UTF-8 bytes without splitting a character. */
const capBytes = (s: string, max: number) => s.slice(0, new TextEncoder().encodeInto(s, new Uint8Array(max)).read);

interface Rec {
  toolUseId: string;
  taskId: string | null;
  agentId: string | null;
  type: string;
  description: string;
  prompt: string;
  background: boolean;
  status: WorkerStatus;
  by: WorkerView["by"];
  startedAt: string;
  lastTool: string | null;
  /** Latest Bash call of the worker without a result. */
  openBash: ToolUse | null;
}

const idOf = (r: Rec) => r.taskId ?? r.agentId ?? r.toolUseId;

export interface WorkerRegistryOptions {
  managerId: string;
  now: () => number;
  /** Replaces `writeUnsafeFile` (tests). */
  writeUnsafe?: (managerId: string, ids: string[] | null) => void;
  /** Replaces `findTranscript` for the manager's transcript (tests). */
  transcriptOf?: (sessionId: string) => string | null;
}

/** One per manager. Feed it every chat event of that manager with `onEvent`. */
export class WorkerRegistry {
  private readonly recs = new Map<string, Rec>(); // by Agent tool_use id, oldest first
  private readonly o: Required<WorkerRegistryOptions>;
  private written = "";
  private sessionDir: string | null = null;

  constructor(o: WorkerRegistryOptions) {
    if (!SAFE_ID.test(o.managerId)) throw new Error(`workers: invalid manager id ${JSON.stringify(o.managerId)}`);
    this.o = { writeUnsafe: writeUnsafeFile, transcriptOf: findTranscript, ...o };
  }

  onEvent(ev: UiEvent): void {
    if (ev.type === "message") {
      for (const t of ev.toolUses) if (AGENT_TOOLS.has(t.name) && !this.recs.has(t.id)) this.add(t);
    } else if (ev.type === "tool_result") {
      const r = this.recs.get(ev.toolUseId);
      if (!r) return;
      r.agentId ??= AGENT_ID_TEXT.exec(ev.preview)?.[1] ?? null;
      if (ev.isError) this.finish(r, "failed");
      else if (!r.background && !ev.preview.includes("async_launched")) this.finish(r, "completed");
    } else if (ev.type === "task") {
      const r = (ev.toolUseId && this.recs.get(ev.toolUseId)) || this.lookup(ev.taskId) || (ev.agentId ? this.lookup(ev.agentId) : null);
      if (!r) return; // a task that is not an Agent call (a background shell)
      r.taskId ??= ev.taskId;
      if (ev.agentId && SAFE_ID.test(ev.agentId)) r.agentId ??= ev.agentId;
      if (ev.status === "completed" || ev.status === "failed" || ev.status === "stopped") this.finish(r, ev.status);
    } else if (ev.type === "worker") {
      const r = this.recs.get(ev.parentToolUseId) ?? (ev.agentId ? this.lookup(ev.agentId) : null);
      if (!r) return;
      if (ev.agentId && SAFE_ID.test(ev.agentId)) r.agentId ??= ev.agentId;
      for (const t of ev.toolUses ?? []) {
        r.lastTool = t.name;
        if (t.name === "Bash") r.openBash = { id: t.id, name: t.name, input: t.input ?? null };
      }
      if (r.openBash && ev.toolResults?.includes(r.openBash.id)) r.openBash = null;
    } else return;
    this.sync("an event");
  }

  list(): WorkerView[] {
    return [...this.recs.values()].map((r) => this.view(r));
  }

  find(idOrAgentId: string): WorkerView | null {
    const r = this.lookup(idOrAgentId);
    return r ? this.view(r) : null;
  }

  /** What the worker was asked, with the prompt cut to `WORKER_PROMPT_MAX_BYTES`. Host-only. */
  brief(taskId: string): WorkerBrief | null {
    const r = this.lookup(taskId);
    return r ? { type: r.type, description: r.description, prompt: capBytes(r.prompt, WORKER_PROMPT_MAX_BYTES) } : null;
  }

  /** Records a pause, stop or resume the host did. False when the worker is unknown. */
  markControlled(taskId: string, status: "paused" | "stopped" | "running", by: "manager" | "owner"): boolean {
    const r = this.lookup(taskId);
    if (!r) return false;
    r.status = status;
    r.by = by;
    if (status === "stopped") r.openBash = null;
    this.sync(`marking ${taskId} ${status}`);
    return true;
  }

  /** Marks every unfinished worker stopped (the host restarted, so the CLI that ran them is gone). Returns how many. */
  markAllStopped(reason: string): number {
    let n = 0;
    for (const r of this.recs.values()) if (!FINAL.has(r.status)) n += this.finish(r, "stopped") ? 1 : 0;
    this.sync(`stopping all workers (${reason})`);
    return n;
  }

  unsafeIds(): string[] {
    return [...this.recs.values()].filter((r) => r.openBash && isUnsafeCall(r.openBash)).map(idOf);
  }

  /** Removes the unsafe file. */
  dispose(): void {
    this.o.writeUnsafe(this.o.managerId, null);
    this.written = "";
  }

  private add(t: ToolUse): void {
    const input = (t.input && typeof t.input === "object" ? t.input : {}) as Record<string, unknown>;
    const s = (v: unknown, d: string) => (typeof v === "string" && v ? v : d);
    this.recs.set(t.id, {
      toolUseId: t.id, taskId: null, agentId: null, type: s(input.subagent_type, "general-purpose"),
      description: s(input.description, ""), prompt: s(input.prompt, ""), background: input.run_in_background === true,
      status: "running", by: null, startedAt: new Date(this.o.now()).toISOString(), lastTool: null, openBash: null,
    });
    const finished = [...this.recs.values()].filter((r) => FINAL.has(r.status));
    for (const r of finished.slice(0, Math.max(0, finished.length - WORKERS_KEEP_FINISHED))) this.recs.delete(r.toolUseId);
  }

  /** A CLI-reported end; never overrides an end already recorded (the host's stop wins over the CLI's late report). */
  private finish(r: Rec, status: WorkerStatus): boolean {
    if (FINAL.has(r.status)) return false;
    r.status = status;
    r.openBash = null;
    return true;
  }

  private lookup(id: string): Rec | null {
    for (const r of this.recs.values()) if (r.toolUseId === id || r.taskId === id || r.agentId === id) return r;
    return null;
  }

  private view(r: Rec): WorkerView {
    return {
      taskId: idOf(r), agentId: r.agentId, type: r.type, description: r.description,
      status: r.status, by: r.by, startedAt: r.startedAt, lastTool: r.lastTool,
      unsafe: r.openBash !== null && isUnsafeCall(r.openBash), transcriptPath: this.transcriptPath(r.agentId),
    };
  }

  /** `<project>/<sessionId>/subagents/agent-<id>.jsonl` next to the manager's transcript, when it exists. */
  private transcriptPath(agentId: string | null): string | null {
    if (!agentId) return null;
    if (!this.sessionDir) {
      const main = this.o.transcriptOf(this.o.managerId);
      if (!main) return null;
      this.sessionDir = join(dirname(main), this.o.managerId);
    }
    const path = join(this.sessionDir, "subagents", `agent-${agentId}.jsonl`);
    return existsSync(path) ? path : null;
  }

  /** Writes the unsafe file when the set changed; `op` names what changed it, for the error. */
  private sync(op: string): void {
    const ids = this.unsafeIds();
    const key = JSON.stringify(ids);
    if (key === this.written || (!ids.length && !this.written)) return;
    try {
      this.o.writeUnsafe(this.o.managerId, ids);
    } catch (err) {
      throw new Error(`workers of manager ${this.o.managerId}: after ${op}: ${msg(err)}`, { cause: err });
    }
    this.written = key;
  }
}
