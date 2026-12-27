import { CliError } from "../cli.error.ts";
import { workerBusyMaxMs } from "./manager.lifecycle.ts";
import { appendNote, RegistryDelivery } from "./manager.delivery.ts";
import { readBeats, workerHealth } from "../policy/heartbeat.ts";
import { waitingOnOf, type WaitingOn } from "./waiting.on.ts";
import type { LiveWorkers } from "./workers.control.ts";
import type { WorkerView } from "./workers.types.ts";
import { expectedMs } from "../supervise/watchdog.expect.ts";
import { watchOf } from "../supervise/watchdog.tick.ts";
import type { Approval } from "./approvals.ts";
import type { ShellRow, ShellTracker } from "./workers.shells.ts";
import type { ShellInfo } from "./shells.types.ts";
import { reconcileProcesses, REAL_PROBE, type ProcessProbe } from "./process.reconcile.ts";

const MIN_MS = 60_000;

/**
 * The registry layer between delivery and the verbs: a manager's workers as `workers.control` drives them, for a chat
 * child (live or last) and for a terminal manager (ledger plus carried).
 */
export abstract class RegistryWorkers extends RegistryDelivery {
  /** Sends one user turn (`ManagerRegistry.send`). */
  abstract override send(id: string, text: string, uuid: string): Promise<void>;

  /** Chats a host restart would cut now: a live child that is not quiet (`quietChild`), with its running workers' names. */
  busyChats(): { id: string; name: string | null; workers: string[] }[] {
    return this.state.managers.flatMap((m) => ((this.live.has(m.id) || this.terms.has(m.id)) && !this.quietChild(m.id)
      ? [{ id: m.id, name: m.name ?? null, workers: this.workerList(m.id).filter((w) => w.status === "running" || w.status === "stopping").map((w) => w.name || w.type) }]
      : []));
  }

  /**
   * What the manager waits on (`waitingOnOf`), from its pending approvals, in-memory workers and crash-resume timer. Workers
   * are read only while it is `waiting`, and only those started within the busy window count, as `busy()` bounds a missed
   * stop (ponytail: the window runs from the start, not the last event; a worker older than it with live beats drops out).
   * A failure gives null and one log line: it must never fail the `list` verb.
   */
  waitingOn(id: string): WaitingOn | null {
    try {
      const rec = this.get(id);
      const since = this.now().getTime() - workerBusyMaxMs(this.d.settings);
      const workers = rec.status === "waiting" ? this.workerControl(id).workers.list().filter((w) => Date.parse(w.startedAt) > since) : [];
      return waitingOnOf({ status: rec.status, approvals: this.pendingFor(id), workers, resumeAt: rec.resumeAt });
    } catch (err) {
      this.log(`manager ${id}: what it waits on is unknown: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /**
   * Workers of the live child, or of the last one; 404 unknown manager. Each carries its heartbeat (idle, stalled) and
   * supervision: expected and elapsed minutes, and the watchdog's open alert and what it waits on.
   */
  workerList(id: string): WorkerView[] {
    const beats = readBeats(id);
    const control = this.workerControl(id).workers;
    const now = Date.now();
    return control.list().map((w) => {
      const b = w.agentId ? beats.get(w.agentId) : undefined;
      const h = b ? workerHealth(b, now) : null;
      const until = w.endedAt ? Date.parse(w.endedAt) : now;
      const watch = w.agentId ? watchOf(id, w.agentId) : undefined;
      return {
        ...w, expectedMin: Math.round(expectedMs(w.type, control.brief(w.taskId)?.prompt) / MIN_MS), elapsedMin: Math.max(0, Math.floor((until - Date.parse(w.resumedAt ?? w.startedAt)) / MIN_MS)),
        ...(b && h ? { lastActiveAt: b.ts, idleMin: Math.floor(h.idleMs / MIN_MS), stalled: h.state === "stalled" } : {}),
        ...(watch?.alert ? { alert: watch.alert, escalated: !!watch.escalated } : {}), ...(watch?.waitsOn ? { waitsOn: watch.waitsOn } : {}), ...(watch?.budget ? { workUsed: watch.budget.used, workBudget: watch.budget.limit } : {}),
      };
    });
  }

  /** The manager's pending approvals (questions included), oldest first. */
  approvalsOf(id: string): Approval[] {
    return this.pendingFor(id);
  }

  /**
   * What the manager does now for the Work board: whether a turn runs, its last open tool (else "thinking") and, in chat mode,
   * its running background shells (a terminal manager's come from the Stop hook).
   */
  workNow(id: string): { working: boolean; last: string; shells: ShellRow[] } {
    const live = this.live.get(id);
    const working = live ? live.turnOpen : this.terms.get(id)?.working === true;
    const last = live?.child.openToolCalls().at(-1)?.name ?? "thinking";
    const shells = (live?.workers ?? this.lastWorkers.get(id))?.shells.list(this.now().getTime(), workerBusyMaxMs(this.d.settings)) ?? [];
    return { working, last, shells };
  }

  /** Marks background shells and workers finished when the process behind them is gone (their end event was missed). Returns the manager ids changed. */
  reconcileTick(probe: ProcessProbe = REAL_PROBE): string[] {
    const ids = new Set([...this.live.keys(), ...this.terms.keys(), ...this.lastWorkers.keys()]);
    const entries = [...ids].map((id) => ({ id, workers: this.live.get(id)?.workers ?? this.lastWorkers.get(id), cliPid: this.live.get(id)?.child.pid ?? this.terms.get(id)?.pty.pid ?? null }));
    return reconcileProcesses(entries, this.now().getTime(), probe, (l) => this.log(l));
  }

  /** The manager's background shell tracker (chat mode: the live child's, else the last one's). */
  shellsOf(id: string): ShellTracker | undefined {
    return (this.live.get(id)?.workers ?? this.lastWorkers.get(id))?.shells;
  }

  /** Running background shells of manager `id` in full detail (the task link is the host's to add). */
  shellInfos(id: string): ShellInfo[] {
    const cwd = this.get(id).cwd;
    return this.shellsOf(id)?.info(this.now().getTime(), workerBusyMaxMs(this.d.settings), { managerId: id, cwd }) ?? [];
  }

  /** The manager is between turns (its chat turn or terminal work is not running), so a note goes out now. */
  managerIdle(id: string): boolean {
    return this.live.get(id)?.turnOpen === false || this.terms.get(id)?.working === false;
  }

  /** The files a chat's workers changed lately, by worker task id; a terminal manager's workers are not followed that closely. */
  workerEdits(id: string): ReadonlyMap<string, Readonly<Record<string, number>>> {
    return (this.get(id).mode === "terminal" ? undefined : this.live.get(id)?.workers ?? this.lastWorkers.get(id))?.edits() ?? new Map();
  }

  /**
   * What `workers.control` drives: the current child's workers, or the last one's while suspended. `send` resumes a
   * suspended manager first (`deliver`), and `workers` follows to the new child. A terminal manager's are its ledger
   * workers (a stop drains through the hook) after the carried ones. Every record is host-owned: never null. 404.
   */
  workerControl(id: string): LiveWorkers {
    const rec = this.get(id);
    const chat = () => this.lastWorkers.get(id) ?? this.newWorkers(id);
    const term = () => this.terms.get(id);
    const t = this.terminalWorkers(id);
    const terminal = () => rec.mode === "terminal";
    return {
      workers: {
        find: (taskId) => (terminal() ? t.find(taskId) : chat().find(taskId)),
        list: () => (terminal() ? t.list() : chat().list()),
        brief: (taskId) => (terminal() ? t.brief(taskId) : chat().brief(taskId)),
        markControlled: (taskId, status, by, stopTo) => void (terminal() ? t.markControlled(taskId, status, by, stopTo) : chat().markControlled(taskId, status, by, stopTo)),
      },
      stopTask: async (taskId) => {
        const live = this.live.get(id);
        if (term()) return "draining"; // the drain file lists it (markControlled); the hook stops it
        if (!live) throw new CliError(`manager ${id} is suspended; it has no worker to stop`, 1, "conflict");
        return live.child.stopTask(taskId);
      },
      send: (text) => this.send(id, text, crypto.randomUUID()),
      // A running turn isn't cut, nor is a suspended manager woken: the note rides ahead of the next send (`deliver`).
      note: async (text) => {
        if (this.managerIdle(id)) return this.send(id, text, crypto.randomUUID());
        rec.note = appendNote(rec.note, text);
        rec.otherWork = true; // as `send` takes it when the chat is idle
        this.persist();
      },
      pid: () => this.live.get(id)?.child.pid ?? term()?.pty.pid ?? null,
    };
  }

  /** A terminal manager's workers: the live child's ledger ones after the carried ones (first match wins). */
  private terminalWorkers(id: string): LiveWorkers["workers"] {
    const t = () => this.terms.get(id)?.workers;
    const carried = () => this.lastWorkers.get(id) ?? this.newWorkers(id);
    return {
      find: (taskId) => t()?.find(taskId) ?? carried().find(taskId),
      list: () => {
        const live = t()?.list() ?? [];
        const ids = new Set(live.map((w) => w.taskId));
        return [...carried().list().filter((w) => !ids.has(w.taskId)), ...live];
      },
      brief: (taskId) => t()?.brief(taskId) ?? carried().brief(taskId),
      markControlled: (taskId, status, by, stopTo) => void (t()?.markControlled(taskId, status, by, stopTo) || carried().markControlled(taskId, status, by, stopTo)),
    };
  }
}
