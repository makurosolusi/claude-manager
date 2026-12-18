import { within } from "./chat.lines.ts";
import type { HostEvent, ManagerRecord } from "./host.types.ts";
import type { Begun, Project, Projects } from "./shadow.project.ts";
import type { ChangeEntry } from "./shadow.types.ts";

/** How long a turn waits for its first snapshot before it is recorded as untracked. */
export const FIRST_SNAPSHOT_WAIT_MS = 3000;
/** How long shutdown waits for snapshots still running git. */
export const SETTLE_TIMEOUT_MS = 5000;
const msg =(err: unknown) => (err instanceof Error ? err.message : String(err));

export interface TrackerDeps {
  projects: Projects;
  /** Sends a closed entry to the manager's subscribers as a `changes` event. */
  emit: (managerId: string, entry: ChangeEntry) => void;
  log: (m: string) => void;
  waitMs?: number;
}

interface OpenTurn { project: Project; id: string; begun: Begun | null }
type TaskEv = { type: "task"; phase: string; taskId: string; status?: string };

/**
 * One open Undo entry per chat turn and per background worker. A turn opens just before its message is written
 * (`beforeTurn`) and closes on `turn_end`; a worker opens on `task started` and closes on its notification.
 * Everything here is best effort: a failure is logged and the turn goes on untracked.
 */
export class ChangeTracker {
  private readonly turns = new Map<string, OpenTurn>();
  private readonly workers = new Map<string, Promise<{ project: Project; begun: Begun } | null>>();
  private readonly cwds = new Map<string, string>();
  /** Snapshots and closings still running git; shutdown waits for them (`settled`) so no git outlives the host. */
  private readonly inflight = new Set<Promise<unknown>>();
  constructor(private readonly d: TrackerDeps) {}

  private track<T>(p: Promise<T>): Promise<T> {
    this.inflight.add(p);
    const done = () => void this.inflight.delete(p);
    p.then(done, done);
    return p;
  }

  /**
   * Resolves once every snapshot and entry closing started so far has finished (each one logs its own failure), or after
   * `timeoutMs` with a log of how many are left: a hung git in a big repo must not stall the host's shutdown.
   */
  async settled(timeoutMs = SETTLE_TIMEOUT_MS): Promise<void> {
    const drain = async () => { while (this.inflight.size) await Promise.allSettled([...this.inflight]); };
    if ((await within(drain(), timeoutMs)) === "timeout") this.d.log(`changes: ${this.inflight.size} snapshot(s) still running after ${timeoutMs} ms; shutting down anyway`);
  }

  /**
   * Snapshots the project before the user's message `uuid` reaches claude. Waits at most `waitMs`; a slower snapshot
   * (a big tree) carries on in the shadow repo, but the turn is then recorded as untracked. Never throws.
   */
  async beforeTurn(rec: ManagerRecord, uuid: string): Promise<void> {
    try {
      this.cwds.set(rec.id, rec.cwd);
      await this.closeTurn(rec.id); // a turn that never ended (child killed) must not hide the next one
      const project = await this.d.projects.get(rec.cwd);
      if (!project) return;
      const meta = { id: uuid, kind: "turn" as const, managerId: rec.id, turnId: uuid };
      const snap = this.track(project.begin(meta));
      snap.catch((err: unknown) => this.d.log(`changes: snapshot before turn ${uuid} failed: ${msg(err)}`)); // a late failure must not go unhandled
      let timer: Timer | undefined;
      const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), this.d.waitMs ?? FIRST_SNAPSHOT_WAIT_MS)));
      const begun = await Promise.race([snap, late]).catch(() => null);
      clearTimeout(timer);
      if (begun) project.open(begun);
      else project.untracked(meta);
      this.turns.set(rec.id, { project, id: uuid, begun });
    } catch (err) {
      this.d.log(`changes: tracking turn ${uuid} of ${rec.id} failed: ${msg(err)}`);
    }
  }

  /** Feed every host event; `turn_end`, `task` and a manager leaving (exited, suspended) matter. */
  onEvent(e: HostEvent): void {
    // The child is gone, so no `turn_end` will come: close the open turn, or Changes shows "still working" until the next message.
    if (e.type === "status" && (e.status === "exited" || e.status === "suspended")) void this.track(this.closeTurn(e.managerId));
    if (e.type !== "ev") return;
    const ev = e.ev as { type?: string };
    if (ev.type === "turn_end") void this.track(this.closeTurn(e.managerId));
    else if (ev.type === "task") this.task(e.managerId, ev as TaskEv);
  }

  private async closeTurn(managerId: string): Promise<void> {
    const t = this.turns.get(managerId);
    if (!t) return;
    this.turns.delete(managerId);
    const entry = t.begun ? await t.project.finish(t.begun) : t.project.rows().find((r) => r.id === t.id);
    if (entry) this.d.emit(managerId, entry);
  }

  private task(managerId: string, ev: TaskEv): void {
    const key = `${managerId}:${ev.taskId}`;
    const cwd = this.cwds.get(managerId);
    if (ev.phase === "started" && cwd && !this.workers.has(key)) {
      const turnId = this.turns.get(managerId)?.id ?? null;
      this.workers.set(key, this.track(this.d.projects.get(cwd).then(async (project) => {
        if (!project) return null;
        const begun = await project.begin({ id: `task:${ev.taskId}`, kind: "worker", managerId, turnId });
        project.open(begun);
        return { project, begun };
      }).catch((err: unknown) => (this.d.log(`changes: tracking task ${ev.taskId} failed: ${msg(err)}`), null))));
    } else if (ev.phase === "notification") {
      const slot = this.workers.get(key);
      if (!slot) return;
      this.workers.delete(key);
      void this.track(slot.then(async (s) => {
        const entry = s && await s.project.finish(s.begun);
        if (entry?.files.length) this.d.emit(managerId, entry);
      }));
    }
  }
}
