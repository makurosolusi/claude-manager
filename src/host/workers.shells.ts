import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import type { ToolUse, UiEvent } from "./chat.events.ts";
import { expectation, ShellHistory, type Expectation } from "./shells.expect.ts";
import { looksLikeOutput, PROGRESS_READ_BYTES, parseProgress, readTail, safeOutputPath, TAIL_MAX_BYTES } from "./shells.progress.ts";
import { findShellPid, shellAlive, type ProcRow } from "./shells.liveness.ts";
import { SHELL_LAUNCHED_RE, type ShellInfo, type ShellState } from "./shells.types.ts";

// The background shells of a manager and its helpers (Bash run_in_background, Monitor): the command comes from the call, linked
// to the CLI's task event by its toolUseId, else the event's own description. They are not workers, but the chat is not idle
// while one runs. The Bash call's result names the output file; that file's end gives the progress line and the tail.
// No captured stream shows a task event for a helper's shell, so a helper's call makes its row at once (task id = the call's id
// until the real one is known), and that row ends with the helper unless its process was seen running.

/** Longest command a shell row carries, in characters. */
export const SHELL_CMD_MAX = 120;
/** Longest command a shell's detail carries, in characters. */
export const SHELL_CMD_FULL_MAX = 4000;
/** Bash calls remembered while waiting for their task event (a call whose task never starts drops out oldest first). */
const CALLS_KEEP = 50;
/** Output files remembered while waiting for, or after, their task event. */
const OUTPUTS_KEEP = 100;
/** A late shell is past its expectation, a very late one past this many times it. */
export const VERY_LATE_FACTOR = 2;
/** A finished shell row stays this long (the owner sees "ended 5m ago"), then goes. */
export const SHELL_ENDED_KEEP_MS = 10 * 60_000;

export interface ShellRow {
  taskId: string;
  cmd: string;
  /** Epoch ms of the first event. */
  startedAt: number;
}

/** The helper (worker record, by its Agent call id) that made a call: its role (or the name its Agent call gave) and its job. */
export interface ShellHelper { id: string; name: string; job?: string }
interface Call { cmd: string; why?: string; timeoutMs?: number; helper?: ShellHelper }
/** `pid` is found in the process table (the CLI's events carry none); `endedAt` is set when that process is gone without an end event. */
interface Shell extends Call { taskId: string; toolUseId?: string; startedAt: number; at: number; expect: Expectation | null; pid?: number; endedAt?: number }
/** A tracker's state as JSON, for a host handoff. */
export interface ShellsSaved { calls: [string, Call][]; shells: Shell[]; outputs: [string, string][]; launches: string[] }

type Task = Extract<UiEvent, { type: "task" }>;
const cap = (s: string) => (s.length > SHELL_CMD_MAX ? `${s.slice(0, SHELL_CMD_MAX - 1)}…` : s);
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 500) : undefined);

/** The state of a shell that has run `ms` against its expectation. */
export function shellState(ms: number, expectedMs: number | undefined): ShellState {
  if (!expectedMs) return "ok";
  return ms >= VERY_LATE_FACTOR * expectedMs ? "very-late" : ms >= expectedMs ? "late" : "ok";
}

let sharedHistory: ShellHistory | undefined;
/** The history file of the host: one for all managers. */
const defaultHistory = () => (sharedHistory ??= new ShellHistory(join(appDir(), "shells-history.json"), (l) => process.stderr.write(`${l}\n`)));

export class ShellTracker {
  private readonly calls = new Map<string, Call>(); // Bash run_in_background: tool_use id -> the call
  private readonly shells = new Map<string, Shell>(); // by task id, until its final status
  private readonly outputs = new Map<string, string>(); // task id -> output file
  private readonly launches = new Set<string>(); // tool_use ids of the noted background calls: only their results may name an output file

  constructor(private readonly history: () => ShellHistory = defaultHistory) {}

  /**
   * Bash calls that run in the background, and Monitors (the command is what the row will show). A call of a helper
   * (`by`) makes its row at once, since its task events may never come.
   */
  noteCall(t: ToolUse, by?: ShellHelper & { now: number }): void {
    const i = (t.input ?? {}) as { command?: unknown; run_in_background?: unknown; description?: unknown; timeout?: unknown; timeout_ms?: unknown; persistent?: unknown; ws?: { url?: unknown } };
    const monitor = t.name === "Monitor";
    if (!monitor && !(t.name === "Bash" && i.run_in_background === true)) return;
    const command = i.command ?? (monitor ? i.ws?.url : undefined);
    if (typeof command !== "string") return;
    const why = text(i.description);
    const limit = monitor ? (i.persistent === true ? undefined : i.timeout_ms) : i.timeout;
    const timeoutMs = typeof limit === "number" && limit > 0 ? limit : undefined;
    const helper = by ? { id: by.id, name: by.name, ...(by.job ? { job: by.job } : {}) } : undefined;
    const call: Call = { cmd: command, ...(why ? { why } : {}), ...(timeoutMs ? { timeoutMs } : {}), ...(helper ? { helper } : {}) };
    this.launches.add(t.id);
    if (this.launches.size > CALLS_KEEP) this.launches.delete(this.launches.values().next().value as string);
    this.calls.set(t.id, call);
    if (this.calls.size > CALLS_KEEP) this.calls.delete(this.calls.keys().next().value as string);
    if (by && ![...this.shells.values()].some((s) => s.toolUseId === t.id)) this.shells.set(t.id, { ...call, taskId: t.id, toolUseId: t.id, startedAt: by.now, at: by.now, expect: null });
  }

  /**
   * The result of a noted background call: a Bash launch message tells where the shell's output goes. Any other result, or a
   * path that is not the CLI's tasks-folder file of that task, is ignored, so a forged message cannot point the tail at a file.
   */
  noteResult(ev: { toolUseId: string; preview: string }): void {
    const m = this.launches.has(ev.toolUseId) ? SHELL_LAUNCHED_RE.exec(ev.preview) : null;
    if (!m || !looksLikeOutput(m[2]!, m[1]!)) return;
    this.rekey(ev.toolUseId, m[1]!);
    this.outputs.set(m[1]!, m[2]!);
    if (this.outputs.size > OUTPUTS_KEEP) this.outputs.delete(this.outputs.keys().next().value as string);
  }

  /** A helper's call that failed (denied, refused) started nothing: its row goes. */
  dropFailed(toolUseId: string): void {
    if (this.shells.get(toolUseId)?.helper) this.shells.delete(toolUseId);
  }

  /**
   * Ends the shells of helpers that no longer run (`activeAt` null), unless their process was seen (then `reconcile` ends
   * them). A running helper's shells stay as fresh as the helper.
   */
  endHelpers(now: number, activeAt: (helperId: string) => number | null): void {
    for (const s of this.shells.values()) {
      if (!s.helper || s.endedAt !== undefined) continue;
      const seen = activeAt(s.helper.id);
      if (seen !== null) s.at = Math.max(s.at, seen);
      else if (s.pid === undefined) s.endedAt = now;
    }
  }

  /** Moves a helper's row from its call id to the task id the CLI gave it. */
  private rekey(toolUseId: string, taskId: string): void {
    const row = this.shells.get(toolUseId);
    if (!row?.helper || taskId === toolUseId) return;
    this.shells.delete(toolUseId);
    this.shells.set(taskId, { ...row, taskId });
  }

  /** A task event that is not an Agent call: a final status removes the shell, any other keeps it alive. */
  onTask(ev: Task, now: number): void {
    if (ev.toolUseId) this.rekey(ev.toolUseId, ev.taskId);
    const known = this.shells.get(ev.taskId);
    if (ev.status) {
      if (known && ev.status === "completed" && known.expect?.source !== "declared") this.history().record(known.cmd, now - known.startedAt);
      this.shells.delete(ev.taskId);
      this.outputs.delete(ev.taskId);
      return;
    }
    const call = ev.toolUseId ? this.calls.get(ev.toolUseId) : undefined;
    const cmd = call?.cmd || ev.description || ev.summary || known?.cmd || ev.taskId;
    // A live event after the host judged the process gone proves it wrong: the row runs again and finds its process anew.
    const shell: Shell = known ? { ...known, at: now, endedAt: undefined, ...(known.endedAt === undefined ? {} : { pid: undefined }) } : { taskId: ev.taskId, cmd, startedAt: now, at: now, expect: null, ...call, ...(ev.toolUseId ? { toolUseId: ev.toolUseId } : {}) };
    shell.expect ??= expectation(shell.cmd, shell.timeoutMs, this.history());
    this.shells.set(ev.taskId, shell);
    if (ev.toolUseId) this.calls.delete(ev.toolUseId);
  }

  /** Everything this tracker knows, for a host handoff. */
  save(): ShellsSaved {
    return { calls: [...this.calls], shells: [...this.shells.values()], outputs: [...this.outputs], launches: [...this.launches] };
  }

  /** Loads `save()`'s output in the next host. */
  restore(s: ShellsSaved): void {
    for (const [id, c] of s.calls) this.calls.set(id, c);
    for (const sh of s.shells) this.shells.set(sh.taskId, sh);
    for (const [id, f] of s.outputs) this.outputs.set(id, f);
    for (const id of s.launches) this.launches.add(id);
  }

  /** A shell had an event within `maxMs` (its end event may be missed). */
  busy(now: number, maxMs: number): boolean {
    return this.running(now, maxMs).length > 0;
  }

  private running(now: number, maxMs: number): Shell[] {
    return [...this.shells.values()].filter((s) => s.endedAt === undefined && now - s.at < maxMs);
  }

  /**
   * Checks the shells against the process table: one whose process is gone has ended (its end event was missed), now. A shell
   * without a pid yet gets the one of the process that runs its command under `cliPid`. Rows ended long ago are dropped.
   * Returns how many shells ended just now. Reads only: nothing is signalled.
   */
  reconcile(now: number, scan: () => readonly ProcRow[], cliPid: number): number {
    const claimed = new Set([...this.shells.values()].flatMap((s) => (s.pid !== undefined && s.endedAt === undefined ? [s.pid] : [])));
    let procs: readonly ProcRow[] | undefined; // listed once, and only when a shell is open
    let ended = 0;
    for (const s of this.shells.values()) {
      if (s.endedAt !== undefined) { if (now - s.endedAt >= SHELL_ENDED_KEEP_MS) this.remove(s.taskId); continue; }
      procs ??= scan();
      if (s.pid === undefined) {
        const pid = findShellPid(s.cmd, cliPid, procs, claimed);
        if (pid !== null) { s.pid = pid; claimed.add(pid); }
      } else if (!shellAlive(s.cmd, s.pid, procs)) { s.endedAt = now; ended++; }
    }
    return ended;
  }

  /** The manager's process is gone, so every shell it ran is. Returns how many ended just now; old finished rows are dropped. */
  endAll(now: number): number {
    let ended = 0;
    for (const s of this.shells.values()) {
      if (s.endedAt === undefined) { s.endedAt = now; ended++; } else if (now - s.endedAt >= SHELL_ENDED_KEEP_MS) this.remove(s.taskId);
    }
    return ended;
  }

  /** The owner dismisses one row; false when this tracker has no such shell. */
  dismiss(taskId: string): boolean {
    return this.remove(taskId);
  }

  private remove(taskId: string): boolean {
    this.outputs.delete(taskId);
    return this.shells.delete(taskId);
  }

  /** Shells running within `maxMs`, oldest first. */
  list(now: number, maxMs: number): ShellRow[] {
    return this.running(now, maxMs).map((s) => ({ taskId: s.taskId, cmd: cap(s.cmd), startedAt: s.startedAt }));
  }

  /** Whether `taskId` is a shell this tracker knows. */
  has(taskId: string): boolean {
    return this.shells.has(taskId);
  }

  /** Full detail of the shells of one manager (running ones, and finished ones until they age out): masked command, expectation, state, progress from the output's end. `task` is the host's to fill. */
  info(now: number, maxMs: number, who: { managerId: string; cwd: string }): ShellInfo[] {
    const shown = [...this.shells.values()].filter((s) => s.endedAt !== undefined || now - s.at < maxMs);
    return shown.map((s) => {
      const outputFile = this.outputs.get(s.taskId);
      const progress = outputFile ? this.progressOf(s.taskId, outputFile) : undefined;
      return {
        taskId: s.taskId, ...(s.toolUseId ? { toolUseId: s.toolUseId } : {}), cmd: redactSecrets(s.cmd.slice(0, SHELL_CMD_FULL_MAX)), cwd: who.cwd, startedBy: s.helper ? "worker" : "manager", ...(s.helper ? { helper: redactSecrets(s.helper.name) } : {}), ...(s.helper?.job ? { helperJob: redactSecrets(s.helper.job) } : {}), managerId: who.managerId,
        ...(s.why ? { why: redactSecrets(s.why) } : {}), startedAt: s.startedAt,
        ...(s.expect ? { expectedMs: s.expect.expectedMs, expectSource: s.expect.source } : {}), ...(progress ? { progress } : {}),
        state: s.endedAt === undefined ? shellState(now - s.startedAt, s.expect?.expectedMs) : "ok", ...(s.endedAt === undefined ? {} : { endedAt: s.endedAt }), ...(outputFile ? { outputFile } : {}),
      };
    });
  }

  /** The progress line of an output file; one that cannot be read has none (advisory: the tail API reports the failure). */
  private progressOf(taskId: string, file: string): ShellInfo["progress"] {
    try {
      const real = safeOutputPath(file, taskId);
      return real ? parseProgress(readTail(real, PROGRESS_READ_BYTES).text) : undefined;
    } catch (err) {
      process.stderr.write(`shells: progress of ${taskId}: ${err instanceof Error ? err.message : String(err)}\n`);
      return undefined;
    }
  }

  /** The masked end (at most TAIL_MAX_BYTES) of a shell's output and the file's size; empty while its file is unknown. */
  tail(taskId: string): { text: string; size: number } {
    const file = this.outputs.get(taskId);
    if (!file) return { text: "", size: 0 };
    const real = safeOutputPath(file, taskId);
    if (!real) return { text: "", size: 0 };
    const t = readTail(real, TAIL_MAX_BYTES);
    return { text: redactSecrets(t.text), size: t.size };
  }
}
