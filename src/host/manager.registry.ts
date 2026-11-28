import { rmSync } from "node:fs";
import { CliError } from "../cli.error.ts";
import type { ExitReason, ManagerRecord, ManagerStatus } from "./host.types.ts";
import { CONTINUE_PROBE_MS } from "./manager.continue.ts";
import { RegistryCore } from "./manager.lifecycle.ts";
import { checkCwd, checkMessage, DEFAULT_AGENT, mcpConfigPath, newRecord, resumeNotes, type LaunchMode } from "./manager.spawn.ts";
import type { ChildExitHook, LiveChild as Live, ManagerStatusView } from "./manager.types.ts";
import { pinnedFor, projectKeyOf, reconcilePins, setPin } from "./pins.ts";
import { publicEvent } from "./chat.events.ts";
import type { LiveWorkers } from "./workers.control.ts";
import type { WorkerView } from "./workers.types.ts";

export type { ChildExitHook, ExitInfo, ManagerStatusView, RegistryDeps } from "./manager.types.ts";
export { mcpConfigPath } from "./manager.spawn.ts";
export { SHUTTING_DOWN_MESSAGE, STOPPED_MESSAGE } from "./manager.lifecycle.ts";

const MINUTE_MS = 60_000;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Owns every manager child of the host (PLAN/10 §4, §5): start, send/resume, stop, pins, approvals, reaping. Every
 * spawn, send, stop and drop of one manager runs under its writer lock, so a record never loses a live child.
 */
export class ManagerRegistry extends RegistryCore {
  /** Starts a manager, or continues the project's pinned one unless `separate`. */
  async start(o: { cwd: string; agent?: string; prompt?: string; separate?: boolean }): Promise<ManagerRecord> {
    checkCwd(o.cwd);
    const pinned = pinnedFor(this.state, projectKeyOf(o.cwd));
    if (pinned && !o.separate) {
      if (o.prompt) await this.send(pinned.id, o.prompt, crypto.randomUUID());
      return { ...pinned };
    }
    return { ...(await this.launch({ id: crypto.randomUUID(), cwd: o.cwd, agent: o.agent ?? DEFAULT_AGENT }, "new", o.prompt)) };
  }

  /**
   * Continue here (§6.5): `resume` adopts an outside session under its own id, `fork` branches it under a new one.
   * The caller checked the transcript and `claude agents`. 409 when the host already runs the session, at the cap, or
   * when the resume is refused because the session runs in the background (spike F13).
   */
  async adopt(o: { sessionId: string; cwd: string; mode: "resume" | "fork" }): Promise<ManagerRecord> {
    checkCwd(o.cwd);
    if (o.mode === "fork") return { ...(await this.launch({ id: crypto.randomUUID(), cwd: o.cwd, agent: DEFAULT_AGENT, forkedFrom: o.sessionId }, { fork: o.sessionId })) };
    if (this.state.managers.some((m) => m.id === o.sessionId)) throw new CliError(`session ${o.sessionId} is already a host manager`, 1, "conflict");
    const rec = await this.launch({ id: o.sessionId, cwd: o.cwd, agent: DEFAULT_AGENT }, "resume");
    const child = this.live.get(rec.id)?.child;
    // ponytail: fixed probe window; a refusal after it still ends as exit reason bg-session, which offers Fork.
    if (child) await Promise.race([child.exited, Bun.sleep(this.d.continueProbeMs ?? CONTINUE_PROBE_MS)]);
    if (rec.exit?.reason === "bg-session") {
      await this.drop(rec.id);
      throw new CliError(`session ${o.sessionId} is running in the background; use Fork`, 1, "conflict");
    }
    return { ...rec };
  }

  /** Sends one user turn; a manager with no child is restored (vault) and resumed first. Never waits for `init`. */
  async send(id: string, text: string, uuid: string): Promise<void> {
    this.get(id);
    checkMessage(text, `message ${uuid}`);
    await this.deliver(id, uuid, text);
  }

  /** Sends the pending note alone as a turn (the automatic crash resume); no-op when none is pending. */
  async sendNote(id: string, uuid: string): Promise<void> {
    this.get(id);
    await this.deliver(id, uuid, null);
  }

  /** Restores (vault) and resumes a manager without a child; no-op when it has one. `restored`: the caller already did. */
  async resume(id: string, o: { restored?: boolean } = {}): Promise<ManagerRecord> {
    this.get(id);
    this.cancelResume(id);
    const rec = await this.locks.withWriter(id, async () => {
      const r = this.get(id);
      await this.ensureLive(r, o.restored);
      return r;
    });
    return { ...rec };
  }

  /** Crash recovery's verdict on an ended (or, at boot, interrupted) manager: its exit, restarts, status and note. */
  recordExit(id: string, patch: { exit: ManagerRecord["exit"]; restarts?: string[]; status?: ManagerStatus; note?: string; resumeAt?: string }): ManagerRecord {
    const rec = this.get(id);
    const { restarts, note, resumeAt } = patch;
    Object.assign(rec, { exit: patch.exit, ...(restarts ? { restarts } : {}), ...(note ? { note } : {}), ...(resumeAt ? { resumeAt } : {}) });
    this.setStatus(rec, patch.status ?? rec.status, true);
    return { ...rec };
  }

  /** Interrupts the running turn; no-op without a child. */
  async interrupt(id: string): Promise<void> {
    this.get(id);
    await this.live.get(id)?.child.interrupt();
  }

  /** Suspends: stops the child (spec §5.3 sequence), keeps the record. */
  async stop(id: string, reason: ExitReason = "owner"): Promise<ManagerRecord> {
    const rec = this.get(id);
    this.cancelResume(id);
    await this.locks.withWriter(id, () => this.stopLocked(id, reason));
    return { ...rec };
  }

  /** Host shutdown: refuses new spawns, then stops every child; they load as `suspended` next time. Always settles. */
  async stopAll(): Promise<void> {
    this.closing = true;
    const ids = this.state.managers.map((m) => m.id); // every record: a spawn in flight holds its lock, so its stop waits
    const done = await Promise.allSettled(ids.map((id) => this.locks.withWriter(id, () => this.stopLocked(id, "owner"))));
    done.forEach((r, i) => r.status === "rejected" && this.log(`stopping manager ${ids[i]} at shutdown failed: ${msg(r.reason)}`));
  }

  /** Stops the child if any, then removes the record, its pin, its owned.json entry and its MCP config. */
  async forget(id: string): Promise<void> {
    this.get(id);
    this.cancelResume(id);
    await this.drop(id);
  }

  /** Sets or clears the pin; a manager that lost its pin (this one or the project's previous one) gets no automatic resume. */
  pin(id: string, on: boolean): ManagerRecord {
    const rec = this.get(id);
    setPin(this.state, rec, on);
    for (const m of this.state.managers) if (!m.pinned) this.cancelResume(m.id);
    this.setStatus(rec, rec.status, true); // persists and pushes the new pin
    return { ...rec };
  }

  /** Runs when a pending automatic resume is called off (the crash resumer clears its timer). */
  onResumeCancel(cb: (id: string) => void): () => void {
    this.cancelHooks.add(cb);
    return () => this.cancelHooks.delete(cb);
  }

  list(): ManagerRecord[] {
    return this.state.managers.map((m) => ({ ...m }));
  }

  status(id: string): ManagerStatusView {
    const rec = this.get(id);
    const child = this.live.get(id)?.child;
    return {
      manager: { ...rec }, events: child?.ring.snapshot().map(publicEvent) ?? [], openCalls: child?.openToolCalls() ?? [], approvals: this.pendingFor(id),
      crashMax: this.d.settings.crashMaxResumes, workers: this.workerList(id),
    };
  }

  /** Workers of the live child, or of the last one; 404 unknown manager. */
  workerList(id: string): WorkerView[] {
    this.get(id);
    return this.lastWorkers.get(id)?.list() ?? [];
  }

  /** What `workers.control` drives on a live child; null without one (terminal mode or suspended). 404 unknown manager. */
  workerControl(id: string): LiveWorkers | null {
    const rec = this.get(id);
    const live = this.live.get(id);
    if (!live) return null;
    return {
      workers: live.workers,
      stopTask: (taskId) => live.child.stopTask(taskId),
      send: (text) => this.send(id, text, crypto.randomUUID()),
      // A running turn isn't cut: the note rides ahead of the next send (`deliver`).
      note: async (text) => {
        if (!live.turnOpen) return this.send(id, text, crypto.randomUUID());
        rec.note = rec.note ? `${rec.note}\n\n${text}` : text;
        this.persist();
      },
    };
  }

  /** Runs after every child exit, once the record is updated (crash recovery hooks in here). */
  onChildExit(cb: ChildExitHook): () => void {
    this.exitHooks.add(cb);
    return () => this.exitHooks.delete(cb);
  }

  /** Suspends children quiet for `hostIdleSuspendMin` (spec §5.4), re-checked under the lock. Returns the reaped ids. */
  async reapTick(now = this.now()): Promise<string[]> {
    const limit = this.d.settings.hostIdleSuspendMin * MINUTE_MS;
    const idle = (id: string) => {
      const l = this.live.get(id);
      return !!l && this.isQuiet(id, l) && now.getTime() - l.activeAt >= limit;
    };
    const reaped = await Promise.all([...this.live.keys()].filter(idle).map((id) =>
      this.locks.withWriter(id, async () => {
        if (!idle(id)) return null; // a send got the lock first and started a turn
        await this.stopLocked(id, "reaped");
        return id;
      })));
    return reaped.filter((id): id is string => id !== null);
  }

  /**
   * One turn: a pending note (crash or host restart) goes once, ahead of `text`, then is cleared. `recover { note }`
   * sends the note itself as `text`, so it is not doubled. `text: null` = the note alone, or nothing.
   */
  private async deliver(id: string, uuid: string, text: string | null): Promise<void> {
    this.cancelResume(id);
    await this.locks.withWriter(id, async () => {
      const rec = this.get(id); // forgotten while this send waited for the lock: 404, nothing spawned
      const note = rec.note && rec.note !== text ? rec.note : null;
      const body = [note, text].filter((s): s is string => !!s).join("\n\n");
      if (!body) return;
      const live = await this.ensureLive(rec);
      delete rec.note;
      this.sendLive(rec, live, body, uuid); // persists through the status change
    });
  }

  /** Drops a pending automatic resume (persisted `resumeAt`) and tells the resumer. */
  private cancelResume(id: string): void {
    const rec = this.state.managers.find((m) => m.id === id);
    if (!rec?.resumeAt) return;
    delete rec.resumeAt;
    this.persist();
    for (const cb of this.cancelHooks) cb(id);
  }

  /** Call under the writer lock. The new child's chat gets a system note for a vault restore, a crash or a host restart. */
  private async ensureLive(rec: ManagerRecord, restored = false): Promise<Live> {
    const live = this.live.get(rec.id);
    if (live) return live;
    const release = this.reserve();
    try {
      restored = (await this.d.restore?.(rec.id)) === true || restored;
      const was = rec.exit?.reason;
      const next = this.spawn(rec, "resume");
      for (const ev of resumeNotes({ restored, was, crashes: rec.restarts.length, crashMax: this.d.settings.crashMaxResumes })) {
        next.child.ring.push(ev); // late subscribers see it in the snapshot until the next turn starts
        this.d.onEvent({ type: "ev", managerId: rec.id, ev });
      }
      return next;
    } finally {
      release();
    }
  }

  /** Adds a record (pinned when its project has no pin) and spawns it; on failure the record is dropped and any child stopped. */
  private async launch(o: Parameters<typeof newRecord>[0], mode: LaunchMode, prompt?: string): Promise<ManagerRecord> {
    if (prompt) checkMessage(prompt, "prompt");
    const release = this.reserve();
    const rec = newRecord(o, this.now());
    try {
      if (!pinnedFor(this.state, rec.projectKey)) setPin(this.state, rec, true);
      this.state.managers.push(rec);
      this.syncOwned();
      await this.locks.withWriter(rec.id, () => {
        const live = this.spawn(rec, mode);
        if (prompt) this.sendLive(rec, live, prompt, crypto.randomUUID());
      });
    } catch (err) {
      await this.drop(rec.id);
      throw err instanceof CliError ? err : new Error(`start manager in ${o.cwd}: ${msg(err)}`, { cause: err });
    } finally {
      release();
    }
    return rec;
  }

  /** Under the lock: removes the record, its pin, owned.json entry and MCP config, then stops any child it had. */
  private drop(id: string): Promise<void> {
    return this.locks.withWriter(id, async () => {
      this.state.managers = this.state.managers.filter((m) => m.id !== id);
      this.lastWorkers.delete(id);
      reconcilePins(this.state);
      this.syncOwned();
      rmSync(mcpConfigPath(id), { force: true });
      this.persist();
      await this.stopLocked(id, "owner");
    });
  }
}
