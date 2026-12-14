import type { ImageBlock } from "./chat.attachments.ts";
import { CliError } from "../cli.error.ts";
import type { ManagersSettings } from "../config/config.managers.ts";
import type { Approval } from "./approvals.ts";
import { publicEvent, type ToolUse, type UiEvent } from "./chat.events.ts";
import { ChatProcess, type Exit } from "./chat.process.ts";
import { UNATTENDED_ENV } from "../policy/policy.unattended.ts";
import { recordDelivered } from "../policy/policy.orders.delivered.ts";
import { reapOrphans } from "./crash.recovery.ts";
import { writeOwned } from "./host.owned.ts";
import { flushState, hostLog, loadBootState, saveStateDebounced } from "./host.state.ts";
import type { ExitReason, HostState, ManagerRecord, ManagerStatus } from "./host.types.ts";
import { WriterLocks } from "./host.writer.ts";
import { bridgePermission } from "./manager.permission.ts";
import type { PermissionRequest } from "./chat.permission.ts";
import type { BootReport, HandoffFile } from "./host.handoff.types.ts";
import { loadHandoffs, reattachChildren, requeueNote } from "./manager.reattach.ts";
import { OUT_FILE_CAP_BYTES } from "./chat.stdio.ts";
import { sleepSpawnSettings } from "./host.sleep.ts";
import { adoptTranscript, applyEvent, bypassFallback, childLaunch, exitRecord, writeMcpConfig, type LaunchMode } from "./manager.spawn.ts";
import type { ChildExitHook, ExitInfo, LiveChild as Live, ModLaunch, RegistryDeps, TermLive } from "./manager.types.ts";
import { reconcilePins } from "./pins.ts";
import { nameSession } from "./session.name.ts";
import { loadCarried, saveCarried } from "./workers.carry.ts";
import { WorkerRegistry, writeUnsafeFile } from "./workers.registry.ts";

/** Deny text for approvals still pending when the child exits. */
export const STOPPED_MESSAGE = "manager stopped";
export const SHUTTING_DOWN_MESSAGE = "host is shutting down";
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * How many idle windows (`hostIdleSuspendMin`) a running worker may stay silent and still keep its manager
 * awake. A silent worker is usually in one long Bash call (a build, a test suite) that can outlast one idle window; 3x
 * covers that with room, while a worker silent that long is most likely wedged and shouldn't pin a child forever.
 */
export const WORKER_BUSY_IDLE_WINDOWS = 3;
const MINUTE_MS = 60_000;
/** `WORKER_BUSY_MAX_MS`: after this long without a task or worker event, a running worker no longer counts as busy. */
export const workerBusyMaxMs = (s: ManagersSettings) => WORKER_BUSY_IDLE_WINDOWS * s.hostIdleSuspendMin * MINUTE_MS;

/**
 * The registry's child lifecycle (PLAN/10 §4, §5): boot, the cap, spawning a child, its events and exit, status and
 * persistence. `ManagerRegistry` adds the verbs on top; every spawn and stop of one manager runs under its writer lock.
 */
export abstract class RegistryCore {
  /** Delivers one app message to a manager (the delivery `managers message` uses). */
  abstract send(id: string, text: string, uuid: string): Promise<void>;

  readonly locks = new WriterLocks();
  /** Status each record had when the previous host run ended (crash recovery reads `working` ones). */
  readonly bootStatus = new Map<string, ManagerStatus>();
  /** Managers whose child from the previous host run was still alive at boot and was killed. */
  readonly bootOrphans: string[];
  /** Children the previous host handed off (`handoff.json`), adopted by `reattachAll`; they are neither reaped nor marked as host restarts. */
  readonly bootHandoffs: ReadonlyMap<string, HandoffFile>;
  private booted?: Promise<BootReport>;
  protected state: HostState;
  protected readonly live = new Map<string, Live>();
  /** Terminal-mode (PTY) children; they count toward the cap with `live`. */
  protected readonly terms = new Map<string, TermLive>();
  protected readonly exitHooks = new Set<ChildExitHook>();
  protected readonly cancelHooks = new Set<(id: string) => void>();
  /**
   * Workers of each manager's latest child; kept after it exits (all stopped then) so they still list. A new child's
   * registry carries over the resumable ones (`carryFrom`).
   */
  protected readonly lastWorkers = new Map<string, WorkerRegistry>();
  protected readonly now: () => Date;
  protected readonly log: (line: string) => void;
  /** Set by `stopAll`: no new child may start. */
  protected closing = false;
  /** Cap slots taken by spawns still in flight (counted with `live`, so concurrent starts can't pass the cap). */
  private reserved = 0;
  /** Managers suspended to make room at the cap, until `takeRoomNote` reports them. */
  private readonly madeRoom: string[] = [];

  constructor(protected readonly d: RegistryDeps) {
    this.now = d.now ?? (() => new Date());
    this.log = d.log ?? hostLog;
    this.state = d.state ?? loadBootState();
    this.bootHandoffs = loadHandoffs(this.state.managers, this.log);
    this.bootOrphans = reapOrphans(this.state.managers.filter((m) => !this.bootHandoffs.has(m.id)), { log: this.log, waitMs: d.orphanWaitMs });
    for (const m of this.state.managers) {
      this.bootStatus.set(m.id, m.status ?? "suspended");
      Object.assign(m, { status: "suspended", pid: this.bootHandoffs.get(m.id)?.pid ?? null });
      m.brainKey ??= m.projectKey; // records saved before v0.6.1
      // ponytail: a resume timer dies with the host; the crash keeps its Resume button. Re-arm at boot if that matters.
      delete m.resumeAt;
      if (this.bootHandoffs.has(m.id)) continue; // its child lives on: the unsafe file and its workers are still current
      // The previous run's children are gone: a leftover unsafe-workers file would block stops for nothing.
      this.guard(m.id, "clearing the unsafe workers file", () => writeUnsafeFile(m.id, null));
      // Resumable workers saved by the previous run stay listed and resumable (the next child carries them on).
      this.guard(m.id, "loading carried workers", () => {
        const carried = loadCarried(m.id);
        if (!carried.length) return;
        const w = this.newWorkers(m.id);
        w.importCarried(carried);
        this.lastWorkers.set(m.id, w);
      });
    }
    reconcilePins(this.state);
    this.syncOwned();
    this.persist();
  }

  /** Adopts the children the previous host handed off; call once at boot, after the exit hooks are wired. Idempotent. */
  reattachAll(): Promise<BootReport> {
    return (this.booted ??= reattachChildren({ handoffs: this.bootHandoffs, locks: this.locks, find: (id) => this.state.managers.find((m) => m.id === id) ?? null,
      adopt: (rec, child, f) => this.wire(rec, { child, turnOpen: f.turnOpen, activeAt: f.activeAt, agents: new Set(), stopReason: null, sent: true, workers: this.newWorkers(rec.id) }, child.pendingPermissions()),
      log: this.log, timeouts: this.d.timeouts }));
  }

  protected get(id: string): ManagerRecord {
    const rec = this.state.managers.find((m) => m.id === id);
    if (!rec) throw new CliError(`manager ${id} not found`, 1, "not_found");
    return rec;
  }

  protected pendingFor(id: string): Approval[] {
    return this.d.approvals.pending().filter((a) => a.managerId === id);
  }

  /**
   * No turn running, no pending approval, no open tool call, no open Agent call and no busy background worker (its Agent
   * call returns `async_launched` at once, so only the worker registry knows it still runs).
   */
  protected isQuiet(id: string, l: Live): boolean {
    return !l.turnOpen && l.agents.size === 0 && this.pendingFor(id).length === 0 && l.child.openToolCalls().length === 0 &&
      !l.workers.busy(this.now().getTime(), workerBusyMaxMs(this.d.settings));
  }

  /**
   * True when the manager has a live chat or terminal child and it is quiet (`isQuiet`; for a terminal: no turn, no
   * pending approval, no busy ledger worker). False without a child.
   */
  quietChild(id: string): boolean {
    const l = this.live.get(id);
    if (l) return this.isQuiet(id, l);
    const t = this.terms.get(id);
    if (!t || t.working || this.pendingFor(id).length) return false;
    return !t.workers.busy(this.now().getTime(), workerBusyMaxMs(this.d.settings));
  }

  /** Stops the child with `reason` only if it is still quiet under the writer lock (a send that got the lock first wins). True when stopped. */
  stopWhenQuiet(id: string, reason: ExitReason): Promise<boolean> {
    return this.locks.withWriter(id, async () => {
      if (!this.quietChild(id)) return false;
      await this.stopLocked(id, reason);
      return true;
    });
  }

  /**
   * Takes a cap slot now; release it once the spawn is live or failed. At the cap the oldest quiet manager (no turn, no
   * pending approval, no busy worker: never one that is working or needs the owner) is suspended to make room, logged and
   * reported by `takeRoomNote`. 409 only when every manager is busy.
   */
  protected async reserve(): Promise<() => void> {
    const max = this.d.settings.hostMaxManagers;
    for (let tries = 0; this.live.size + this.terms.size + this.reserved >= max; tries++) {
      const quiet = [...this.live, ...this.terms].filter(([id]) => this.quietChild(id)).sort((a, b) => a[1].activeAt - b[1].activeAt)[0]?.[0];
      if (!quiet || tries > max) throw new CliError(`manager cap reached (${max}) and every manager is busy. Wait for one to finish, or stop one`, 1, "conflict");
      if (await this.stopWhenQuiet(quiet, "reaped")) {
        this.log(`manager ${quiet}: suspended to make room at the cap of ${max}`);
        this.madeRoom.push(quiet);
      }
    }
    this.reserved++;
    let held = true;
    return () => {
      if (held) this.reserved--;
      held = false;
    };
  }

  /** The managers `reserve` suspended since the last call, as the line a start result carries; null when none. */
  takeRoomNote(): string | null {
    const ids = this.madeRoom.splice(0);
    return ids.length ? `suspended ${ids.join(", ")} to make room` : null;
  }

  /** The mod for the next spawn of `id` (`RegistryDeps.mod`); a failure is logged and the child starts without it. */
  protected async modFor(id: string): Promise<ModLaunch | null> {
    try {
      return (await this.d.mod?.()) ?? null;
    } catch (err) {
      this.log(`manager ${id}: starting without the claude-manager mod: ${msg(err)}`);
      return null;
    }
  }

  /** The picked Claude connection applied to a child env, stamping `rec.conn` (manager.connection.ts). */
  protected abstract connEnv(rec: ManagerRecord, env: Record<string, string | undefined>): Record<string, string | undefined>;
  /** Call under the writer lock with the resolved `mod` (`modFor`). 409 once the host is shutting down. */
  protected spawn(rec: ManagerRecord, mode: LaunchMode, mod: ModLaunch | null): Live {
    if (this.closing) throw new CliError(SHUTTING_DOWN_MESSAGE, 1, "conflict");
    const mcpConfig = writeMcpConfig(rec.id, this.d.mcpServer);
    const sleep = sleepSpawnSettings(this.d.loadSnapshot(), rec.cwd, this.now(), this.log);
    const { cmd, env } = childLaunch({
      claudeBin: this.d.claudeBin, id: rec.id, agent: rec.agent, mode, mcpConfig, env: rec.unattended ? { ...(this.d.env ?? process.env), [UNATTENDED_ENV]: "1" } : this.d.env ?? process.env, addDirs: this.d.addDirs?.(rec),
      connEnv: (e) => this.connEnv(rec, e), permissionMode: rec.permissionMode ?? this.d.permissionMode?.(rec), sessionId: rec.sessionId, model: rec.model, name: nameSession(rec, mode, this.state.managers), mod, maxBudgetUsd: this.d.budget?.remainingUsd(rec.id), ...(sleep ? { settingsJson: JSON.stringify(sleep) } : {}),
    });
    const child = (this.d.spawn ?? ChatProcess.spawn)(cmd, { cwd: rec.cwd, env, timeouts: this.d.timeouts, id: rec.id });
    const workers = this.newWorkers(rec.id);
    const prev = this.lastWorkers.get(rec.id);
    if (prev) this.guard(rec.id, "carrying over stopped workers", () => workers.carryFrom(prev));
    const live: Live = { child, turnOpen: false, activeAt: this.now().getTime(), agents: new Set(), stopReason: null, sent: false, workers };
    // A resumed session already has its transcript; the CLI prints `init` only after the first turn, and until then clients would show an empty chat.
    if (mode === "resume") adoptTranscript(rec, this.d.findTranscript);
    return this.wire(rec, live);
  }

  /** Makes `live` the manager's child: events, approvals (`restored` ones were notified by the previous host, so no second notice) and exit. */
  private wire(rec: ManagerRecord, live: Live, restored: readonly PermissionRequest[] = []): Live {
    const { child } = live;
    this.live.set(rec.id, live);
    this.lastWorkers.set(rec.id, live.workers);
    Object.assign(rec, { pid: child.pid, exit: null });
    child.onEvent((e) => this.onChildEvent(rec, live, e));
    const changed = () => void (this.live.get(rec.id) === live && this.refresh(rec, live));
    const bridge = (req: PermissionRequest, notify?: (text: string) => Promise<void>) => bridgePermission({ rec, child, req, now: this.now(), changed, log: this.log, d: this.d, ...(notify ? { notify } : {}) });
    child.onPermission((req) => bridge(req, (text) => this.send(rec.id, text, crypto.randomUUID())));
    for (const req of restored) bridge(req);
    child.onExit((exit, open) => this.onExit(rec, live, exit, open));
    this.refresh(rec, live, true);
    this.persistNow(rec.id);
    return live;
  }

  /** An empty worker registry for manager `id`. */
  protected newWorkers(id: string): WorkerRegistry {
    const retryStop = async (taskId: string) => {
      const live = this.live.get(id);
      if (!live) throw new Error(`manager ${id} has no child to stop ${taskId} on`);
      return live.child.stopTask(taskId);
    };
    return new WorkerRegistry({ managerId: id, now: () => this.now().getTime(), retryStop, log: this.log, ...(this.d.findTranscript ? { transcriptOf: this.d.findTranscript } : {}) });
  }

  /** Records a turn the host (not the owner) wrote, before it is delivered: the prompt hook ignores it. */
  protected recordApp(rec: ManagerRecord, text: string): void {
    this.guard(rec.id, "recording a delivered turn", () => recordDelivered(rec.id, text));
  }

  /** Writes one user turn (`app` = not the owner's own words alone); the first one to a new child goes through `firstTurn` (brain injection). */
  protected sendLive(rec: ManagerRecord, live: Live, text: string, uuid: string, app: boolean, images?: ImageBlock[]): void {
    if (!live.sent) live.first = { text, app };
    const body = !live.sent && this.d.firstTurn ? this.d.firstTurn(rec, text) : text;
    if (app || body !== text) this.recordApp(rec, body);
    live.child.send(body, uuid, images);
    Object.assign(live, { turnOpen: true, sent: true, activeAt: this.now().getTime() });
    this.refresh(rec, live);
  }

  /** Call under the writer lock. Stops the chat or terminal child, if any. */
  protected async stopLocked(id: string, reason: ExitReason): Promise<void> {
    const live = this.live.get(id);
    if (live) await Object.assign(live, { stopReason: reason }).child.stop();
    const term = this.terms.get(id);
    if (term) await Object.assign(term, { stopReason: reason }).pty.stop();
  }

  /** Saves the manager's resumable workers (`host/workers/<id>.carried.json`) for the next host run. */
  protected saveWorkers(id: string): void {
    const w = this.lastWorkers.get(id);
    if (w) this.guard(id, "saving carried workers", () => saveCarried(id, w.exportCarried()));
  }

  /** The child-exit hooks (crash recovery, vault copy, brain), each one guarded. */
  protected runExitHooks(rec: ManagerRecord, exit: Exit, info: ExitInfo): void {
    for (const cb of this.exitHooks) {
      try {
        cb({ ...rec }, exit, info);
      } catch (err) {
        this.log(`manager ${rec.id}: exit hook failed: ${msg(err)}`);
      }
    }
  }

  protected setStatus(rec: ManagerRecord, status: ManagerStatus, force = false): void {
    if (rec.status === status && !force) return;
    rec.status = status;
    this.persist();
    this.d.onEvent({ type: "status", managerId: rec.id, status, manager: { ...rec } });
  }

  protected syncOwned(): void {
    writeOwned(Object.fromEntries(this.state.managers.map((m) => [m.id, process.pid])));
  }

  protected persist(): void {
    (this.d.save ?? saveStateDebounced)({ version: 1, managers: this.state.managers, pins: this.state.pins });
  }

  /** `persist`, then writes now: a new child's pid must be on disk before a host crash, so boot can reap the orphan. */
  protected persistNow(id: string): void {
    this.persist();
    if (!this.d.save) this.guard(id, "saving state", flushState); // the debounced save retries on the next change
  }

  /** Runs a side job whose failure must not stop event fan-out or exit handling; logs it with the manager id. */
  protected guard(id: string, what: string, fn: () => unknown): void {
    try {
      fn();
    } catch (err) {
      this.log(`manager ${id}: ${what} failed: ${msg(err)}`);
    }
  }

  private refresh(rec: ManagerRecord, live: Live, force = false): void {
    this.setStatus(rec, this.pendingFor(rec.id).length ? "needs_you" : live.turnOpen ? "working" : "waiting", force);
  }

  private onChildEvent(rec: ManagerRecord, live: Live, e: UiEvent): void {
    if (applyEvent(rec, live, e, this.now(), { log: this.log, find: this.d.findTranscript })) this.persist();
    this.guard(rec.id, "worker tracking", () => live.workers.onEvent(e));
    this.d.onEvent({ type: "ev", managerId: rec.id, ev: publicEvent(e) }); // worker tool inputs stay in the host
    const fallback = bypassFallback(rec, e);
    if (fallback) {
      this.log(`manager ${rec.id}: Claude Code started without bypassPermissions (disabled by settings); back to default`);
      this.persist();
      this.d.onEvent({ type: "ev", managerId: rec.id, ev: { type: "notice", text: fallback } });
      this.d.onEvent({ type: "ev", managerId: rec.id, ev: { type: "mode", permissionMode: "default" } });
    }
    this.refresh(rec, live);
    // A child's out file holds its whole conversation: past the cap it is suspended when quiet, the next turn resumes it.
    if (!live.turnOpen && live.child.outBytes() > OUT_FILE_CAP_BYTES) void this.stopWhenQuiet(rec.id, "reaped");
  }

  private onExit(rec: ManagerRecord, live: Live, exit: Exit, open: ToolUse[]): void {
    if (this.live.get(rec.id) === live) this.live.delete(rec.id);
    // The CLI that ran them is gone; a host shutdown ends them as a host restart. Two guards: a failed mark must never
    // leave the unsafe file behind (it would block the next child's TaskStop calls).
    this.guard(rec.id, "ending workers", () => live.workers.markAllStopped(this.closing ? "host-restart" : "child exit"));
    this.guard(rec.id, "removing the unsafe workers file", () => live.workers.dispose());
    if (this.lastWorkers.get(rec.id) === live.workers) this.saveWorkers(rec.id);
    const pending = this.pendingFor(rec.id);
    for (const a of pending) this.d.approvals.resolve(a.id, { decision: "deny", by: "host", message: STOPPED_MESSAGE });
    if (!this.state.managers.includes(rec)) return; // forgotten: no status, no crash recovery
    const { status, record } = exitRecord(exit, live.stopReason, this.now());
    const unread = live.child.unechoedTurns();
    Object.assign(rec, { exit: record, pid: null, ...(unread.length ? { note: requeueNote(rec.note, unread) } : {}) });
    this.setStatus(rec, status, true);
    this.runExitHooks(rec, exit, { openCalls: open, ring: live.child.ring, turnOpen: live.turnOpen, pendingApprovals: pending.length, sent: live.sent, first: live.first });
  }
}
