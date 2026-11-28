import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { findTranscript } from "../managers/transcript.read.ts";
import type { ToolUse, UiEvent } from "./chat.events.ts";
import { isUnsafeCall } from "./crash.recovery.ts";
import { hostDir } from "./host.paths.ts";
import { canResume } from "./workers.control.ts";
import type { WorkerBrief, WorkerStatus, WorkerView } from "./workers.types.ts";

// The workers (subagents) of one manager, built from its chat events (task_* lines unverified, so tool_use/tool_result
// alone also work), plus the unsafe-worker file the PreToolUse hook's unsafe-stop guard reads.

/** Max brief prompt; below USER_MESSAGE_MAX_BYTES so a re-launch message with it still fits. */
export const WORKER_PROMPT_MAX_BYTES = 16 * 1024;
/** Finished workers kept per manager; older finished ones drop. */
export const WORKERS_KEEP_FINISHED = 50;
/** Resumable workers (stopped or paused by the owner or the host, not resumed yet) a new child takes over; newest kept. */
export const WORKERS_CARRY_MAX = 20;

/** A `stopping` worker not confirmed after this long gets one more stop_task; after another interval it goes back to `running`. */
export const STOPPING_TIMEOUT_MS = 2 * 60 * 1000;
export const STOP_NOT_CONFIRMED = "stop not confirmed by the manager";

const AGENT_TOOLS =new Set(["Agent", "Task"]);
const AGENT_ID_TEXT = /agentId:\s*([\w-]+)/;
const SAFE_ID = /^[\w-]+$/;
const FINAL = new Set<WorkerStatus>(["stopped", "completed", "failed"]);
/** Still running as far as the CLI knows (`stopping` = the manager was asked to TaskStop it, not confirmed yet). */
const LIVE = new Set<WorkerStatus>(["running", "stopping"]);
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Target id of a TaskStop input (same keys as the hook guard reads), or null. */
function stopTarget(input: unknown): string | null {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const id = i.task_id ?? i.shell_id ?? i.id;
  return typeof id === "string" && id ? id : null;
}

/** `hostDir()/workers/<managerId>.json` = `{ unsafe: string[] }`: every id (task, agent, Agent tool_use) of each worker with an unsafe open Bash call. */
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
  /** A task event or a worker event proved it runs (an `async_launched` tool_result alone doesn't). */
  confirmed: boolean;
  /** Last task or worker event of it (ms). */
  activeAt: number;
  /** What a `stopping` worker becomes once its stop is confirmed. */
  stopTo: "stopped" | "paused" | null;
  /** The host sent its resume turn: a later stop of it is not offered again in the next child. */
  resumed: boolean;
  /** Why the host put it back to `running` (an unconfirmed stop); cleared by the next control or end. */
  lastNote: string | null;
}

const idOf = (r: Rec) => r.taskId ?? r.agentId ?? r.toolUseId;

export interface WorkerRegistryOptions {
  managerId: string;
  now: () => number;
  /** Replaces `writeUnsafeFile` (tests). */
  writeUnsafe?: (managerId: string, ids: string[] | null) => void;
  /** Replaces `findTranscript` for the manager's transcript (tests). */
  transcriptOf?: (sessionId: string) => string | null;
  /** Asks the manager's child to stop a task again (`ChatProcess.stopTask`); rejects when it can't. Default: no retry. */
  retryStop?: (taskId: string) => Promise<unknown>;
  /** Timer functions for the `stopping` timeout (tests); default `setTimeout`/`clearTimeout`. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Where a failed retry is logged; default silent. */
  log?: (line: string) => void;
}

/** One per manager. Feed it every chat event of that manager with `onEvent`. */
export class WorkerRegistry {
  private readonly recs = new Map<string, Rec>(); // by Agent tool_use id, oldest first
  /** The manager's TaskStop calls on `stopping` workers, by tool_use id. */
  private readonly stopCalls = new Map<string, Rec>();
  private readonly o: Required<WorkerRegistryOptions>;
  /** The pending `stopping` timeout of each worker, by tool_use id. */
  private readonly timers = new Map<string, unknown>();
  private written = "";
  private sessionDir: string | null = null;

  constructor(o: WorkerRegistryOptions) {
    if (!SAFE_ID.test(o.managerId)) throw new Error(`workers: invalid manager id ${JSON.stringify(o.managerId)}`);
    this.o = {
      writeUnsafe: writeUnsafeFile, transcriptOf: findTranscript, retryStop: async () => { throw new Error("no child to retry the stop on"); },
      log: () => {}, setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>), ...o,
    };
  }

  onEvent(ev: UiEvent): void {
    if (ev.type === "message") {
      for (const t of ev.toolUses) {
        if (AGENT_TOOLS.has(t.name) && !this.recs.has(t.id)) this.add(t);
        const target = t.name === "TaskStop" ? this.lookup(stopTarget(t.input) ?? "") : null;
        if (target?.status === "stopping") this.stopCalls.set(t.id, target);
      }
    } else if (ev.type === "tool_result") {
      const stop = this.stopCalls.get(ev.toolUseId);
      if (stop) {
        this.stopCalls.delete(ev.toolUseId);
        if (!ev.isError && stop.status === "stopping") this.finish(stop, stop.stopTo ?? "stopped");
        return this.sync("a TaskStop result");
      }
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
      Object.assign(r, { confirmed: true, activeAt: this.o.now() });
      if (ev.status === "stopped" && r.status === "stopping") this.finish(r, r.stopTo ?? "stopped");
      else if (ev.status === "completed" || ev.status === "failed" || ev.status === "stopped") this.finish(r, ev.status);
    } else if (ev.type === "worker") {
      const r = this.recs.get(ev.parentToolUseId) ?? (ev.agentId ? this.lookup(ev.agentId) : null);
      if (!r) return;
      Object.assign(r, { confirmed: true, activeAt: this.o.now() });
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

  /**
   * Records a pause, stop or resume the host did. `stopping` (the manager was asked to TaskStop it) keeps the unsafe
   * tracking and becomes `stopTo` once a task event or the TaskStop result confirms it. False when the worker is unknown.
   */
  markControlled(taskId: string, status: "paused" | "stopped" | "running" | "stopping", by: "manager" | "owner", stopTo: "stopped" | "paused" = "stopped"): boolean {
    const r = this.lookup(taskId);
    if (!r) return false;
    Object.assign(r, { status, by, stopTo: status === "stopping" ? stopTo : null, resumed: r.resumed || status === "running", lastNote: null });
    if (status === "stopped") r.openBash = null;
    this.disarm(r);
    if (status === "stopping") this.arm(r, false);
    this.sync(`marking ${taskId} ${status}`);
    return true;
  }

  /** Marks every unfinished worker stopped by the host (reap, crash or host restart: the CLI that ran them is gone). Returns how many. */
  markAllStopped(reason: string): number {
    let n = 0;
    for (const r of this.recs.values()) {
      if (!this.finish(r, "stopped")) continue;
      r.by = "host";
      n++;
    }
    this.sync(`stopping all workers (${reason})`);
    return n;
  }

  /** A worker confirmed running (task or worker event) was active within `maxMs`: its manager isn't idle. */
  busy(now: number, maxMs: number): boolean {
    return [...this.recs.values()].some((r) => LIVE.has(r.status) && r.confirmed && now - r.activeAt < maxMs);
  }

  /** Every known id of each unsafe worker, so the hook guard matches whichever one TaskStop names. */
  unsafeIds(): string[] {
    const unsafe = [...this.recs.values()].filter((r) => r.openBash && isUnsafeCall(r.openBash));
    return [...new Set(unsafe.flatMap((r) => [r.taskId, r.agentId, r.toolUseId].filter((id): id is string => !!id)))];
  }

  /**
   * Takes over `prev`'s (the manager's previous child) resumable workers nobody resumed yet, the newest
   * `WORKERS_CARRY_MAX`, so they stay listed and resumable across child restarts until resumed or forgotten.
   */
  carryFrom(prev: WorkerRegistry): void {
    const keep = [...prev.recs.values()].filter((r) => canResume(r) && !r.resumed).slice(-WORKERS_CARRY_MAX);
    for (const r of keep) this.recs.set(r.toolUseId, { ...r, openBash: null });
  }

  /** Clears the `stopping` timers and removes the unsafe file. */
  dispose(): void {
    for (const h of this.timers.values()) this.o.clearTimer(h);
    this.timers.clear();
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
      confirmed: false, activeAt: this.o.now(), stopTo: null, resumed: false, lastNote: null,
    });
    const finished = [...this.recs.values()].filter((r) => FINAL.has(r.status));
    for (const r of finished.slice(0, Math.max(0, finished.length - WORKERS_KEEP_FINISHED))) this.recs.delete(r.toolUseId);
  }

  /** A CLI-reported end; never overrides an end already recorded (the host's stop wins over the CLI's late report). */
  private finish(r: Rec, status: WorkerStatus): boolean {
    if (FINAL.has(r.status)) return false;
    Object.assign(r, { status, openBash: null, stopTo: null, lastNote: null });
    this.disarm(r);
    return true;
  }

  private disarm(r: Rec): void {
    const h = this.timers.get(r.toolUseId);
    if (h !== undefined) this.o.clearTimer(h);
    this.timers.delete(r.toolUseId);
  }

  /**
   * Waits `STOPPING_TIMEOUT_MS` for a `stopping` worker's confirmation. First expiry: stop_task once more (an ack ends it as
   * stopped). Second expiry: back to `running` with a note, so the owner can press Stop again.
   */
  private arm(r: Rec, retried: boolean): void {
    this.timers.set(r.toolUseId, this.o.setTimer(() => {
      this.timers.delete(r.toolUseId);
      if (r.status !== "stopping") return;
      if (retried) {
        Object.assign(r, { status: "running", stopTo: null, lastNote: STOP_NOT_CONFIRMED });
        return this.sync("an unconfirmed stop");
      }
      this.arm(r, true);
      this.o.retryStop(idOf(r)).then(() => {
        if (r.status === "stopping" && this.finish(r, r.stopTo ?? "stopped")) this.sync("a retried stop");
      }, (err: unknown) => this.o.log(`worker ${idOf(r)}: stop retry failed, waiting for the next timeout: ${msg(err)}`));
    }, STOPPING_TIMEOUT_MS));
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
      ...(r.lastNote ? { lastNote: r.lastNote } : {}),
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
