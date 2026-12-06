import { CliError } from "../cli.error.ts";
import { appendNote, RegistryDelivery } from "./manager.delivery.ts";
import { readBeats, workerHealth } from "../policy/heartbeat.ts";
import type { LiveWorkers } from "./workers.control.ts";
import type { WorkerView } from "./workers.types.ts";

/**
 * The registry layer between delivery and the verbs: a manager's workers as `workers.control` drives them, for a chat
 * child (live or last) and for a terminal manager (ledger plus carried).
 */
export abstract class RegistryWorkers extends RegistryDelivery {
  /** Sends one user turn (`ManagerRegistry.send`). */
  abstract send(id: string, text: string, uuid: string): Promise<void>;

  /** Chats a host restart would cut now: a live child that is not quiet (`quietChild`), with its running workers' names. */
  busyChats(): { id: string; name: string | null; workers: string[] }[] {
    return this.state.managers.flatMap((m) => ((this.live.has(m.id) || this.terms.has(m.id)) && !this.quietChild(m.id)
      ? [{ id: m.id, name: m.name ?? null, workers: this.workerList(m.id).filter((w) => w.status === "running" || w.status === "stopping").map((w) => w.name || w.type) }]
      : []));
  }

  /** Workers of the live child, or of the last one; 404 unknown manager. */
  workerList(id: string): WorkerView[] {
    const beats = readBeats(id);
    return this.workerControl(id).workers.list().map((w) => {
      const b = w.agentId ? beats.get(w.agentId) : undefined;
      if (!b) return w;
      const h = workerHealth(b, Date.now());
      return { ...w, lastActiveAt: b.ts, idleMin: Math.floor(h.idleMs / 60_000), stalled: h.state === "stalled" };
    });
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
        const idle = this.live.get(id)?.turnOpen === false || term()?.working === false;
        if (idle) return this.send(id, text, crypto.randomUUID());
        rec.note = appendNote(rec.note, text);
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
