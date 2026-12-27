import { closeBeats, readBeats, validBeatId, workerHealth } from "../policy/heartbeat.ts";
import { findTranscript } from "../managers/transcript.read.ts";
import type { ToolUse, UiEvent } from "./chat.events.ts";
import { isUnsafeCall } from "./crash.recovery.ts";
import { WORKER_PROMPT_MAX_BYTES, WORKERS_CARRY_MAX, capBytes } from "./workers.carry.ts";
import { STOP_NOT_CONFIRMED, StopTimeouts, canResume } from "./workers.control.ts";
import { subagentTranscripts, transcriptTokens } from "./workers.ledger.ts";
import { outageDue, outageWorkersNote } from "./workers.outage.ts";
import { RunningFileSync } from "./workers.running.ts";
import { ShellTracker } from "./workers.shells.ts";
import { sizeOf, sizeWarnings, trackEdit } from "./workers.size.ts";
import { REFUSED_STATUSES } from "./connection.failure.ts";
import { carriedRec, fresh, idOf, refusedEnd, stopTarget, supersedes, workerResult, type Rec, type WorkersSaved } from "./workers.rec.ts";
export { WORKER_RESULT_MAX, workerResult } from "./workers.rec.ts";
import type { CarriedWorker, WorkerBrief, WorkerStatus, WorkerView } from "./workers.types.ts";
import { WorkersFileSync, writeUnsafeFile, writeWorkersJson, type WorkersFile } from "./workers.unsafe.ts";
// The workers (subagents) of one manager, built from its chat events (tool_use/tool_result alone also work), plus the
// workers file the hooks read (`workers.unsafe.ts`): unsafe workers for the stop guard, `stopping` ones to drain.
export { workersUnsafePath, writeUnsafeFile } from "./workers.unsafe.ts"; // for manager.lifecycle.ts

/** Finished workers kept per manager; older finished ones drop. */
export const WORKERS_KEEP_FINISHED = 50;
/** A host-stopped worker is carried for 7 days at most. */
const CARRY_HOST_MAX_MS = 7 * 24 * 3600_000;
const AGENT_TOOLS = new Set(["Agent", "Task"]);
const AGENT_ID_TEXT = /agentId:\s*([\w-]+)/;
/**
 * The receipt of an Agent call that runs in the background. Claude Code backgrounds a call without `run_in_background` too, and
 * then the text is "Async agent launched successfully." (the word `async_launched` is only in the structured result): matching
 * the word alone read that receipt as the worker's report, so it showed "done" with a 0s run the moment it started.
 */
const LAUNCHED = /Async agent launched|async_launched/;
const SAFE_ID = /^[\w-]+$/;
const FINAL = new Set<WorkerStatus>(["stopped", "completed", "failed"]);
/** Still running as far as the CLI knows (`stopping` = a stop was asked for, not confirmed yet). */
const LIVE = new Set<WorkerStatus>(["running", "stopping"]);
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
export interface WorkerRegistryOptions {
  managerId: string;
  now: () => number;
  /** Test seams for `writeUnsafeFile` and for `findTranscript` (the manager's transcript). */
  writeUnsafe?: (managerId: string, file: WorkersFile | null) => void;
  transcriptOf?: (sessionId: string) => string | null;
  writeRunning?: (path: string, data: unknown) => void; // test seam for the running-workers file; silent when `writeUnsafe` is given alone
  /** Asks the manager's child to stop a task again (`ChatProcess.stopTask`). Default: no retry. */
  retryStop?: (taskId: string) => Promise<unknown>;
  /** The `stopping` timeout's timers (tests; default `setTimeout`/`clearTimeout`) and its log (default silent). */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  log?: (line: string) => void;
}

/** One per manager. Feed it every chat event of that manager with `onEvent`. */
export class WorkerRegistry {
  private readonly recs = new Map<string, Rec>(); // by Agent tool_use id, oldest first
  readonly shells = new ShellTracker(); // background tasks that are not Agent calls
  private readonly stopCalls = new Map<string, Rec>(); // the manager's TaskStop calls on `stopping` workers, by tool_use id
  private readonly timeouts: StopTimeouts; // the pending `stopping` timeout of each worker, by tool_use id
  private readonly o: Required<WorkerRegistryOptions>;
  private readonly transcriptOf: (agentId: string) => string | null;
  private readonly file: WorkersFileSync;
  private readonly running: RunningFileSync;
  private readonly carriedIds = new Set<string>(); // tool_use ids of records imported from a previous host
  private readonly beatClosed = new Set<string>(); // agent ids whose beat already says stop

  constructor(o: WorkerRegistryOptions) {
    if (!SAFE_ID.test(o.managerId)) throw new Error(`workers: invalid manager id ${JSON.stringify(o.managerId)}`);
    this.o = {
      writeUnsafe: writeUnsafeFile, writeRunning: o.writeUnsafe ? () => {} : writeWorkersJson, transcriptOf: findTranscript, retryStop: async () => { throw new Error("no child to retry the stop on"); },
      log: () => {}, setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>), ...o,
    };
    this.timeouts = new StopTimeouts(this.o);
    this.file = new WorkersFileSync(o.managerId, this.o.writeUnsafe);
    this.running = new RunningFileSync(o.managerId, this.o.writeRunning);
    this.transcriptOf = subagentTranscripts(this.o.transcriptOf, o.managerId);
  }

  onEvent(ev: UiEvent): void {
    if (ev.type === "message") {
      for (const t of ev.toolUses) {
        this.shells.noteCall(t);
        if (AGENT_TOOLS.has(t.name) && !this.recs.has(t.id)) this.add(t);
        if (t.name === "SendMessage") this.noteSaid(t.input);
        const target = t.name === "TaskStop" ? this.lookup(stopTarget(t.input)) : null;
        if (target?.status === "stopping") this.stopCalls.set(t.id, target);
      }
    } else if (ev.type === "tool_result") {
      this.shells.noteResult(ev);
      const stop = this.stopCalls.get(ev.toolUseId);
      if (stop) {
        this.stopCalls.delete(ev.toolUseId);
        if (!ev.isError && stop.status === "stopping") this.finish(stop, stop.stopTo ?? "stopped");
        return this.sync("a TaskStop result");
      }
      const r = this.recs.get(ev.toolUseId);
      if (!r) return;
      r.agentId ??= AGENT_ID_TEXT.exec(ev.preview)?.[1] ?? null;
      if (ev.isError) this.ended(r, "failed", ev.preview);
      else if (!r.background && !LAUNCHED.test(ev.preview)) this.ended(r, "completed");
      if (FINAL.has(r.status) && (ev.isError || !r.background)) r.result = workerResult(ev.preview) ?? r.result;
    } else if (ev.type === "task") {
      const r = (ev.toolUseId && this.recs.get(ev.toolUseId)) || this.lookup(ev.taskId) || (ev.agentId ? this.lookup(ev.agentId) : null);
      if (!r) {
        // A task that is not an Agent call (a background shell): not a worker, but the chat isn't idle while it runs.
        this.shells.onTask(ev, this.o.now());
        return;
      }
      r.taskId ??= ev.taskId;
      if (ev.agentId && SAFE_ID.test(ev.agentId)) r.agentId ??= ev.agentId;
      if (ev.runId && ev.runId !== r.runId) {
        // A new run of an ended worker (SendMessage revived it): running again, and carried again once stopped.
        if ((r.runId || ev.phase === "started") && !LIVE.has(r.status)) Object.assign(r, { status: "running", stopTo: null, lastNote: null, resumed: false, resumedAt: this.nowIso(), endedAt: null, result: null });
        r.runId = ev.runId;
      }
      r.activeAt = this.o.now();
      // The stop_task ack confirms nothing (spike W-F2); this event, about 1 ms later, does.
      if (ev.status === "stopped" && r.status === "stopping") this.finish(r, r.stopTo ?? "stopped");
      else if (ev.status === "completed" || ev.status === "failed" || ev.status === "stopped") this.ended(r, ev.status, ev.summary);
      // A run that reported nothing repeats its description as the summary.
      if (ev.status && FINAL.has(r.status) && ev.summary && ev.summary !== r.description) r.result ??= workerResult(ev.summary);
    } else if (ev.type === "worker") {
      // A worker's own Agent calls start nested workers: tracked like the manager's, under their parent (the CLI streams
      // their lines with `parent_tool_use_id` = the nested call), so a running grandchild keeps the manager busy.
      for (const t of ev.toolUses ?? []) if (AGENT_TOOLS.has(t.name) && !this.recs.has(t.id)) this.add({ ...t, input: t.input ?? null }, ev.parentToolUseId);
      for (const id of ev.toolResults ?? []) {
        const nested = this.recs.get(id);
        if (nested?.parent && !nested.background) this.finish(nested, "completed");
      }
      const r = this.recs.get(ev.parentToolUseId) ?? (ev.agentId ? this.lookup(ev.agentId) : null);
      if (!r) return this.sync("a nested worker event");
      r.activeAt = this.o.now();
      r.refused = ev.apiStatus !== undefined && REFUSED_STATUSES.has(ev.apiStatus);
      if (ev.agentId && SAFE_ID.test(ev.agentId)) r.agentId ??= ev.agentId;
      for (const t of ev.toolUses ?? []) {
        this.shells.noteCall({ ...t, input: t.input ?? null }, { id: r.toolUseId, name: r.name || r.type, job: r.description, now: this.o.now() });
        r.lastTool = t.name;
        trackEdit(r, t.name, t.input, this.o.now());
        if (t.name === "Bash") r.openBash = { id: t.id, name: t.name, input: t.input ?? null };
      }
      if (r.openBash && ev.toolResults?.includes(r.openBash.id)) r.openBash = null;
      for (const launch of ev.shellLaunches ?? []) this.shells.noteResult(launch);
      for (const id of ev.toolErrors ?? []) this.shells.dropFailed(id);
    } else return;
    this.sync("an event");
  }

  list(): WorkerView[] {
    return [...this.recs.values()].map((r) => this.view(r));
  }

  /** By task id, the files each worker changed lately and when. Host-only: not in the view. */
  edits(): ReadonlyMap<string, Readonly<Record<string, number>>> {
    return new Map([...this.recs.values()].flatMap((r) => (r.edits ? [[idOf(r), r.edits] as const] : [])));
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

  /** What the manager last sent this worker (SendMessage), or null; a host restart without a handoff loses it. */
  said(taskId: string): string | null {
    return this.lookup(taskId)?.said ?? null;
  }

  /** Keeps a SendMessage of the manager whose `to` is a known worker: its agent id, or its name (the newest of that name). */
  private noteSaid(input: unknown): void {
    const { to, message } = (input ?? {}) as Record<string, unknown>;
    if (typeof to !== "string" || !to || typeof message !== "string") return;
    const r = this.lookup(to) ?? [...this.recs.values()].findLast((x) => !x.parent && x.name === to);
    if (r) r.said = capBytes(message, WORKER_PROMPT_MAX_BYTES);
  }

  /**
   * Records a pause, stop or resume the host did. `stopping` keeps the unsafe tracking, lists the worker in `drain` and
   * becomes `stopTo` once a task event or the TaskStop result confirms it. False when the worker is unknown.
   */
  markControlled(taskId: string, status: "paused" | "stopped" | "completed" | "running" | "stopping", by: "manager" | "owner" | "host", stopTo: "stopped" | "paused" = "stopped"): boolean {
    const r = this.lookup(taskId);
    if (!r) return false;
    const resumed = r.resumed || (status === "running" && canResume(r));
    if (status === "running" && !LIVE.has(r.status)) r.resumedAt = this.nowIso();
    Object.assign(r, { status, by, stopTo: status === "stopping" ? stopTo : null, resumed, lastNote: null });
    if (status === "stopped" || status === "completed") Object.assign(r, { openBash: null, endedAt: r.endedAt ?? this.nowIso() });
    if (status === "running") Object.assign(r, { endedAt: null, result: null });
    this.timeouts.disarm(r.toolUseId);
    if (status === "stopping") this.armStop(r);
    this.sync(`marking ${taskId} ${status}`);
    return true;
  }

  /** Everything known about this child's workers, as JSON, for a host handoff (`restore` loads it in the next host). */
  save(): WorkersSaved {
    return { recs: [...this.recs.values()].map((r) => ({ ...r })), stopCalls: [...this.stopCalls].map(([call, r]) => [call, r.toolUseId]), shells: this.shells.save() };
  }

  /** Loads `save()`'s output: running workers keep counting as busy, a `stopping` one gets its timeout again. */
  restore(saved: WorkersSaved): void {
    for (const r of saved.recs) this.recs.set(r.toolUseId, { ...r });
    for (const [call, id] of saved.stopCalls) if (this.recs.has(id)) this.stopCalls.set(call, this.recs.get(id)!);
    this.shells.restore(saved.shells);
    for (const r of this.recs.values()) if (r.status === "stopping") this.armStop(r);
    this.sync("restoring handed-off workers");
  }

  /** Arms the `stopping` timeout: a retry, then back to running with a note when no confirmation came. */
  private armStop(r: Rec): void {
    const giveUp = () => {
      Object.assign(r, { status: "running", stopTo: null, lastNote: STOP_NOT_CONFIRMED });
      this.sync("an unconfirmed stop");
    };
    this.timeouts.arm(r.toolUseId, () => idOf(r), () => r.status === "stopping", giveUp);
  }

  /** Marks every unfinished worker stopped by the host (reap, crash or host restart: the CLI that ran them is gone). Returns how many. */
  markAllStopped(reason: string): number {
    const ended = [...this.recs.values()].filter((r) => this.finish(r, "stopped"));
    for (const r of ended) r.by = "host";
    this.sync(`stopping all workers (${reason})`);
    return ended.length;
  }

  /**
   * A running worker (nested ones included) was launched or active within `maxMs`: its manager isn't idle. A background
   * launch counts before any task event (its Agent call returns `async_launched` at once); `maxMs` bounds a missed end.
   */
  busy(now: number, maxMs: number): boolean {
    const beats = readBeats(this.o.managerId);
    // A worker whose beat says working or waiting-shell is busy though its events went quiet (a long shell command).
    const beating = (r: Rec) => {
      const b = r.agentId ? beats.get(r.agentId) : undefined;
      return !!b && ["working", "waiting-shell"].includes(workerHealth(b, now).state);
    };
    // A running background shell counts too, bounded by the same window (its end event may be missed).
    return this.shells.busy(now, maxMs) || [...this.recs.values()].some((r) => LIVE.has(r.status) && (now - r.activeAt < maxMs || beating(r)));
  }

  /** Every known id of each unsafe worker, so the hook guard matches whichever one TaskStop names. */
  unsafeIds(): string[] {
    const unsafe = [...this.recs.values()].filter((r) => r.openBash && isUnsafeCall(r.openBash));
    return [...new Set(unsafe.flatMap((r) => [r.taskId, r.agentId, r.toolUseId].filter((id): id is string => !!id)))];
  }

  /** The resumable workers nobody resumed yet (newest `WORKERS_CARRY_MAX`), for the next child or `saveCarried`. */
  exportCarried(): CarriedWorker[] {
    const old = this.o.now() - CARRY_HOST_MAX_MS; // a host-stopped worker that ended before this is dropped
    const keep = [...this.recs.values()].filter((r) => canResume(r) && !r.resumed && !(r.by === "host" && r.endedAt && Date.parse(r.endedAt) < old)).slice(-WORKERS_CARRY_MAX);
    return keep.map((r) => ({ view: this.view(r), brief: this.brief(idOf(r))!, ...(r.noted ? { noted: true } : {}) }));
  }

  /** The outage note for host-stopped workers not named yet (stopped in the last 24 h); names each once. "" when none. */
  outageNote(now: number): string {
    const due = this.exportCarried().filter((w) => outageDue(w, now));
    const ids = new Set(due.map((w) => w.view.taskId));
    for (const r of this.recs.values()) if (ids.has(idOf(r))) r.noted = true;
    return outageWorkersNote(due, now);
  }

  /** Lists `carried` workers (resumable ones not known yet), so they stay listed and resumable in this child. */
  importCarried(carried: CarriedWorker[]): void {
    for (const { view: v, brief: b, noted } of carried.slice(-WORKERS_CARRY_MAX)) {
      if (!canResume(v) || !SAFE_ID.test(v.taskId) || this.lookup(v.taskId)) continue;
      this.recs.set(v.taskId, carriedRec(v, b, this.o.now(), noted));
      this.carriedIds.add(v.taskId);
    }
    this.closeBeats();
  }

  /**
   * Writes a stop beat for every worker the host has as ended, so its heartbeat stops reading as stalled or running (the
   * dashboard counts workers from beats). `recheck` also redoes the ones done before (a late tool beat can overwrite it).
   * A failed write is logged, not thrown: it must not break the event stream.
   */
  closeBeats(recheck = false): void {
    const ids: string[] = [];
    for (const r of this.recs.values()) {
      if (!r.agentId) continue;
      if (!FINAL.has(r.status)) this.beatClosed.delete(r.agentId);
      else if (recheck || !this.beatClosed.has(r.agentId)) ids.push(r.agentId);
    }
    if (!ids.length || !validBeatId(this.o.managerId)) return;
    try {
      closeBeats(this.o.managerId, ids);
      for (const id of ids) this.beatClosed.add(id);
    } catch (err) {
      this.o.log(`workers of manager ${this.o.managerId}: closing the heartbeats of ended workers failed: ${msg(err)}`);
    }
  }

  /** Takes over `prev`'s (the manager's previous child) resumable workers nobody resumed yet. */
  carryFrom(prev: WorkerRegistry): void { this.importCarried(prev.exportCarried()); }

  /** Clears the `stopping` timers and removes the workers file. */
  dispose(): void {
    this.timeouts.clear();
    this.file.remove();
    this.running.remove();
  }

  private add(t: ToolUse, parent: string | null = null): void {
    const input = (t.input && typeof t.input === "object" ? t.input : {}) as Record<string, unknown>;
    const s = (v: unknown, d: string) => (typeof v === "string" && v ? v : d);
    const rec: Rec = {
      ...fresh(this.o.now()), toolUseId: t.id, callId: t.id, taskId: null, agentId: null, type: s(input.subagent_type, "general-purpose"),
      description: s(input.description, ""), prompt: s(input.prompt, ""), background: input.run_in_background === true,
      status: "running", by: null, startedAt: this.nowIso(), lastTool: null, parent, name: s(input.name, ""), sized: sizeOf(s(input.prompt, "")),
    };
    this.recs.set(t.id, rec);
    if (!parent) for (const r of this.recs.values()) if (r !== rec && this.carriedIds.has(r.toolUseId) && canResume(r) && supersedes(rec, r)) r.resumed = true; // a carried one relaunched by hand
    const finished = [...this.recs.values()].filter((r) => FINAL.has(r.status));
    for (const r of finished.slice(0, Math.max(0, finished.length - WORKERS_KEEP_FINISHED))) this.recs.delete(r.toolUseId);
  }

  /** A CLI-reported end; never overrides an end already recorded (the host's stop wins over the CLI's late report). */
  private finish(r: Rec, status: WorkerStatus): boolean {
    if (FINAL.has(r.status)) return false;
    Object.assign(r, { status, openBash: null, stopTo: null, lastNote: null, ...(FINAL.has(status) ? { endedAt: this.nowIso() } : {}) });
    this.timeouts.disarm(r.toolUseId);
    return true;
  }

  /**
   * The CLI says `r` ended. One the connection ended (no balance, a limit, a refused token) did not do its work: it counts
   * as stopped by the host, like every worker an outage stops, so the resume note names it and it can be resumed.
   */
  private ended(r: Rec, status: WorkerStatus, summary?: string): void {
    const refused = r.status === "running" && refusedEnd(r, status, summary);
    if (this.finish(r, refused ? "stopped" : status) && refused) r.by = "host";
  }

  private nowIso(): string { return new Date(this.o.now()).toISOString(); }

  private lookup(id: string): Rec | null {
    for (const r of this.recs.values()) if (r.toolUseId === id || r.taskId === id || r.agentId === id) return r;
    return null;
  }

  private view(r: Rec): WorkerView {
    const transcriptPath = r.agentId ? this.transcriptOf(r.agentId) : null;
    const tokens = transcriptTokens(transcriptPath, this.o.log);
    const warnings = sizeWarnings(r.sized, r.outside, Date.parse(r.resumedAt ?? r.startedAt), this.o.now(), LIVE.has(r.status));
    return {
      taskId: idOf(r), agentId: r.agentId, type: r.type, description: r.description, status: r.status, by: r.by, startedAt: r.startedAt,
      ...(r.resumedAt ? { resumedAt: r.resumedAt } : {}), lastTool: r.lastTool, unsafe: r.openBash !== null && isUnsafeCall(r.openBash), transcriptPath, ...(tokens !== null ? { tokens } : {}),
      ...(r.lastNote ? { lastNote: r.lastNote } : {}), ...(r.callId ? { toolUseId: r.callId } : {}),
      ...(r.endedAt ? { endedAt: r.endedAt } : {}), ...(r.result ? { result: r.result } : {}),
      ...(r.parent ? { parentToolUseId: r.parent } : {}), ...(r.name ? { name: r.name } : {}),
      ...(warnings.length ? { warnings } : {}),
    };
  }

  /** Writes the workers file (unsafe ids, `stopping` agent ids to drain) when it changed; `op` names the cause, for the error. */
  private sync(op: string): void {
    this.closeBeats();
    this.shells.endHelpers(this.o.now(), (id) => {
      const r = this.recs.get(id);
      return r && LIVE.has(r.status) ? r.activeAt : null;
    });
    const stopping = [...this.recs.values()].filter((r) => r.status === "stopping" && (r.agentId ?? r.taskId));
    try {
      this.file.sync(this.unsafeIds(), stopping.map((r) => ({ id: (r.agentId ?? r.taskId)!, stopTo: r.stopTo })));
      this.running.sync(this.recs.values(), this.o.now());
    } catch (err) {
      throw new Error(`workers of manager ${this.o.managerId}: after ${op}: ${msg(err)}`, { cause: err });
    }
  }
}
