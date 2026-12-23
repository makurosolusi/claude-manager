import type { ConnEntry, ConnRef, ConnStamp, ConnSwitchCause, ConnSwitchEvent } from "../claude/connections.types.ts";
import type { ParkJob } from "./connection.park.ts";
import { hostLabel } from "../claude/connections.history.ts";
import { announce } from "./connection.announce.ts";
import type { FailoverDeps } from "./connection.types.ts";
import { runningWorkers } from "./connection.views.ts";
import type { WorkerView } from "./workers.types.ts";

// What the session failover (connection.failover.ts) tells about a switch: the history line, notification and node
// report (`announce`), naming from and to, the managers and workers that moved, and one "all out" notice per spell.

/** How a turn error says what the connection did. */
export const VERB: Record<ParkJob["why"], string> = { "rate-limited": "rate-limited", rejected: "rejected", "out of balance": "had no balance left for", failing: "failed" };

/** The side a running chat leaves: its stamped entry, or the environment token. */
export const fromRef = (conn: ConnStamp): ConnRef => ({ id: conn.id ?? "env", name: conn.name ?? "the environment token", fp: conn.fp });

/** The failover deps these notices use. */
export type NoticeDeps = Pick<FailoverDeps, "registry" | "port" | "notify" | "log" | "announce"> & { now: () => number };

export class SwitchNotices {
  private allOutAnnounced = false;
  /** An all-out was announced and no resume told its end yet: only then is a heal worth telling. */
  private outageOpen = false;

  constructor(private readonly d: NoticeDeps) {}

  /** True when `to` is the top of the try order (manual: the preferred entry) and `fromId` is not. */
  toTop(to: ConnEntry | null, fromId: string | null): boolean {
    const list = this.d.port.list();
    const top = (list.mode === "manual" && list.entries.find((e) => e.id === list.preferred)) || list.entries[0];
    return !!to && to.id === top?.id && fromId !== top.id;
  }

  /** A pick that found a usable entry ends an all-out spell: the next one is announced again. */
  usable<P extends { entry: ConnEntry | null }>(pick: P): P {
    if (pick.entry) this.allOutAnnounced = false;
    return pick;
  }

  /** "all-exhausted", once per spell with no usable entry. */
  allOut(from: ConnRef, cause: ConnSwitchCause, entryId: string): void {
    if (this.allOutAnnounced) return;
    this.allOutAnnounced = true;
    this.outageOpen = true;
    this.emit({ kind: "all-exhausted", cause, from, to: null, ...this.moved(entryId) });
  }

  /** True once after an announced all-out (parked chats resume now): the end of the outage is told, and only once. */
  outageEnded(): boolean {
    const open = this.outageOpen;
    this.outageOpen = false;
    return open;
  }

  emit(e: Omit<ConnSwitchEvent, "at" | "host">): void {
    const ev: ConnSwitchEvent = { at: new Date(this.d.now()).toISOString(), host: hostLabel(), ...e };
    (this.d.announce ?? ((x) => announce(x, { notify: this.d.notify, log: this.d.log })))(ev);
  }

  ref(e: ConnEntry): ConnRef {
    return { id: e.id, name: e.name, fp: this.d.port.fp(e) };
  }

  /** Running managers on entry `id` (null: on no entry) and their running workers' ids. */
  moved(id: string | null): { managers: string[]; workers: string[] } {
    const managers = this.d.registry.list().filter((m) => m.pid !== null && (m.conn?.id ?? null) === id).map((m) => m.id);
    return { managers, workers: managers.flatMap((m) => this.runningWorkers(m).map((w) => w.taskId)) };
  }

  runningWorkers(managerId: string): WorkerView[] {
    return runningWorkers(this.d.registry, managerId, this.d.log);
  }
}
