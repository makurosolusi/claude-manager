import { hookPromptOf, wireContent } from "../attachments/picture.marks.ts";
import type { ImageBlock } from "./chat.attachments.ts";
import { followSession, keepEventImages, noteSentImages } from "./chat.images.ts";
import { CliError } from "../cli.error.ts";
import { busyError, StartLine } from "./start.line.ts";
import { publicEvent, type ToolUse, type UiEvent } from "./chat.events.ts";
import { ChatProcess, type Exit } from "./chat.process.ts";
import { dropMessageLock, readMessageLock } from "../policy/message.lock.ts";
import { UNATTENDED_ENV } from "../policy/policy.unattended.ts";
import { usableMode } from "../policy/preset.facts.ts";
import { HOST_RESTART_NOTE, reapOrphans } from "./crash.recovery.ts";
import { loadBootState } from "./host.state.ts";
import type { ExitReason, ManagerRecord } from "./host.types.ts";
import { bridgePermission, sleepCards, tendCards } from "./manager.permission.ts";
import type { PermissionRequest } from "./chat.permission.ts";
import type { BootReport, HandoffFile, HandoffSummary } from "./host.handoff.types.ts";
import { scheduleCheckpoint } from "./manager.checkpoint.ts";
import { workerBusyMaxMs } from "./manager.worker.busy.ts";
import { handoffChildren, loadHandoffs, reattachChildren, requeueTurns, type HandoffOptions } from "./manager.reattach.ts";
import type { TurnTail } from "../managers/turn.parts.ts";
import { partsOf, recordParts } from "./turn.parts.store.ts";
import { signalGroup, within } from "./chat.lines.ts";
import { OUT_FILE_CAP_BYTES } from "./chat.stdio.ts";
import { sleepSpawnSettings } from "./host.sleep.ts";
import { adoptTranscript, applyEvent, bypassFallback, childLaunch, exitRecord, writeMcpConfig, type LaunchMode } from "./manager.spawn.ts";
import type { LiveChild as Live, ModLaunch, RegistryDeps } from "./manager.types.ts";
import { foldKeys, reconcilePins } from "./pins.ts";
import { noteSlash } from "./manager.effort.ts";
import { nameSession } from "./session.name.ts";
import { dropRead, noteWaiting } from "./manager.takeback.ts";
import { spawnMode } from "./task.mode.ts";
import { loadCarried } from "./workers.carry.ts";
import { writeUnsafeFile } from "./workers.registry.ts";
import { RegistryBase } from "./manager.base.ts";

/** Deny text for approvals still pending when the child exits. */
export const STOPPED_MESSAGE = "manager stopped";
export const SHUTTING_DOWN_MESSAGE = "host is shutting down";

export { WORKER_BUSY_IDLE_WINDOWS, workerBusyMaxMs } from "./manager.worker.busy.ts";

/**
 * The registry's child lifecycle (PLAN/10 §4, §5): boot, the cap, spawning a child, its events and exit, status and
 * persistence. `ManagerRegistry` adds the verbs on top; every spawn and stop of one manager runs under its writer lock.
 */
export abstract class RegistryCore extends RegistryBase {
  /** Managers whose child from the previous host run was still alive at boot and was killed. */
  readonly bootOrphans: string[];
  /** Children the previous host handed off (`handoff.json`), adopted by `reattachAll`; they are neither reaped nor marked as host restarts. */
  readonly bootHandoffs: ReadonlyMap<string, HandoffFile>;
  private booted?: Promise<BootReport>;
  /** Cap slots taken by spawns still in flight (counted with `live`, so concurrent starts can't pass the cap). */
  private reserved = 0;
  /** Managers suspended to make room at the cap, until `takeRoomNote` reports them. */
  private readonly madeRoom: string[] = [];
  /** His messages that wait for a free place (start.line.ts). */
  protected readonly line = new StartLine({
    managers: () => this.state.managers,
    start: (id) => this.startWaiting(id),
    failed: (rec, turn, err) => {
      this.log(`manager ${rec.id}: its waiting message ${turn.uuid} could not start: ${err instanceof Error ? err.message : String(err)}`);
      requeueTurns(rec, rec.note, [turn], this.log);
      this.setStatus(rec, rec.status, true);
    },
    changed: (rec) => this.setStatus(rec, rec.status, true),
    closing: () => this.closing,
    paused: (id) => (this.d.budget?.paused?.(id) ?? false) || this.heldByPause(id),
  });

  /** Overridden where the connections are known (manager.connection.ts). */
  protected heldByPause(_id: string): boolean {
    return false;
  }

  constructor(d: RegistryDeps) {
    super(d);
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
      // The child that answered a message is gone: its lock goes, and it is not work a restart cut (the peers queue settles the message).
      if (readMessageLock(m.id)) {
        this.guard(m.id, "removing its message lock", () => dropMessageLock(m.id));
        if (this.bootStatus.get(m.id) === "working") this.bootStatus.set(m.id, "waiting");
      }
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
    const folded = foldKeys(this.state); // one folder opened in two spellings is one project
    if (folded) this.log(`one folder, one project: ${folded} manager record(s) moved to its key`);
    reconcilePins(this.state);
    this.syncOwned();
    this.persist();
  }

  /** Adopts the children the previous host handed off; call once at boot, after the exit hooks are wired. Idempotent. */
  reattachAll(): Promise<BootReport> {
    return (this.booted ??= reattachChildren({ handoffs: this.bootHandoffs, locks: this.locks, find: (id) => this.state.managers.find((m) => m.id === id) ?? null,
      adopt: (rec, child, f) => this.adoptHandedOff(rec, child, f), fail: (id, f, rec) => this.adoptFailed(id, f, rec), log: this.log, timeouts: this.d.timeouts })
      .then((report) => (this.line.pump(), report)));
  }

  /** Delivers the first waiting message of `id` (manager.delivery.ts). */
  protected abstract startWaiting(id: string): Promise<void>;

  /**
   * Host restart: refuses new spawns and hands every chat child to the next host (`handoff.json`, never a signal; see
   * manager.reattach.ts), giving busy terminal children up to `PTY_DRAIN_MAX_MS` to go quiet. Workers are saved.
   */
  async handoffAll(o: HandoffOptions = {}): Promise<HandoffSummary> {
    this.closing = true;
    const sum = await handoffChildren({ live: this.live, terms: () => [...this.terms.keys()], stopWhenQuiet: (id) => this.stopWhenQuiet(id, "host-restart"), approvalIds: this.approvalIds, approvalClocks: this.approvalClocks, log: this.log }, o);
    for (const m of this.state.managers) this.saveWorkers(m.id);
    for (const id of sum.handedOff) this.live.delete(id); // the next host's now: a forced stop (killAll) must never reach them
    return sum;
  }

  /** Forced stop: SIGKILL to every child's group (Windows: taskkill /T), up to `waitMs` for their exits to be recorded, then workers saved. */
  async killAll(waitMs = 2000): Promise<void> {
    this.closing = true;
    const exits: Promise<unknown>[] = [];
    for (const [id, l] of this.live) this.guard(id, "killing the chat child", () => (signalGroup(l.child.pid, "SIGKILL"), exits.push(l.child.stop())));
    for (const [id, t] of this.terms) this.guard(id, "killing the terminal child", () => (signalGroup(t.pty.pid, "SIGKILL"), exits.push(t.pty.stop())));
    await within(Promise.allSettled(exits), waitMs);
    for (const m of this.state.managers) this.saveWorkers(m.id);
  }

  /** A handed-off child becomes this manager's live child with its workers; approvals the previous host announced are bridged silently. */
  private adoptHandedOff(rec: ManagerRecord, child: ChatProcess, f: HandoffFile): void {
    const workers = this.newWorkers(rec.id);
    if (f.workers) workers.restore(f.workers);
    const live: Live = { child, turnOpen: f.turnOpen, activeAt: f.activeAt, agents: new Set(), stopReason: null, sent: true, workers };
    this.adoptMessage(rec, live);
    this.wire(rec, live, child.pendingPermissions(), new Set(f.notified), f.approvalIds, f.approvalClocks);
  }

  /** An adoption that failed: the child is stopped (never left running unsupervised) and resumed like a host-restart cut. */
  private adoptFailed(id: string, f: HandoffFile, rec: ManagerRecord | null): void {
    reapOrphans([{ id, pid: f.pid }], { log: this.log, waitMs: this.d.orphanWaitMs });
    if (!rec) return;
    if (readMessageLock(id)) { // it answered a message: nothing of it is resumed (the peers queue settles the message)
      this.guard(id, "removing its message lock", () => dropMessageLock(id));
      return this.setStatus(Object.assign(rec, { pid: null }), "suspended", true);
    }
    const note = rec.note ? `${rec.note}\n\n${HOST_RESTART_NOTE}` : HOST_RESTART_NOTE;
    if (f.unechoed.length) requeueTurns(rec, note, f.unechoed, this.log, f.mapState.parts);
    else rec.note = note;
    Object.assign(rec, { pid: null,
      exit: { code: null, signal: null, at: this.now().toISOString(), reason: "host-restart", detail: "the new host could not take the child over" } });
    this.setStatus(rec, "suspended", true);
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
      if (!quiet || tries > max) throw busyError(max);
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
      this.line.pump();
    };
  }

  /** The managers `reserve` suspended since the last call, as the line a start result carries; null when none. */
  takeRoomNote(): string | null {
    const ids = this.madeRoom.splice(0);
    return ids.length ? `suspended ${ids.join(", ")} to make room` : null;
  }

  /** The picked Claude connection applied to a child env, stamping `rec.conn` (manager.connection.ts). */
  protected abstract connEnv(rec: ManagerRecord, env: Record<string, string | undefined>): Record<string, string | undefined>;
  /** Call under the writer lock with the resolved `mod` (`modFor`). 409 once the host is shutting down. */
  protected spawn(rec: ManagerRecord, mode: LaunchMode, mod: ModLaunch | null): Live {
    if (this.closing) throw new CliError(SHUTTING_DOWN_MESSAGE, 1, "conflict");
    const mcpConfig = writeMcpConfig(rec.id, this.d.mcpServer);
    const sleep = sleepSpawnSettings(this.d.loadSnapshot(), rec.cwd, this.now(), this.log);
    const wanted = spawnMode(rec, this.now().getTime()) ?? this.d.permissionMode?.(rec);
    const permissionMode = wanted && usableMode(rec.cwd, wanted, { model: rec.model, version: rec.claudeVersion });
    const { cmd, env } = childLaunch({
      claudeBin: this.d.claudeBin, id: rec.id, agent: rec.agent, mode, mcpConfig, env: rec.unattended ? { ...(this.d.env ?? process.env), [UNATTENDED_ENV]: "1" } : this.d.env ?? process.env, addDirs: this.d.addDirs?.(rec),
      connEnv: (e) => this.connEnv(rec, e), permissionMode, sessionId: rec.sessionId, model: rec.model, effort: rec.effort, name: nameSession(rec, mode, this.state.managers), mod, maxBudgetUsd: this.d.budget?.remainingUsd(rec.id), ...(sleep ? { settingsJson: JSON.stringify(sleep) } : {}),
    });
    const child = (this.d.spawn ?? ChatProcess.spawn)(cmd, { cwd: rec.cwd, env, timeouts: this.d.timeouts, id: rec.id });
    const workers = this.newWorkers(rec.id);
    const prev = this.lastWorkers.get(rec.id);
    if (prev) this.guard(rec.id, "carrying over stopped workers", () => workers.carryFrom(prev));
    const live: Live = { child, turnOpen: false, activeAt: this.now().getTime(), agents: new Set(), stopReason: null, sent: false, workers };
    // A new child runs the binary resolved now; the old child's version must not mark it "still on an old version" until its init.
    delete rec.claudeVersion;
    delete rec.effortNow;
    // A resumed session already has its transcript; the CLI prints `init` only after the first turn, and until then clients would show an empty chat.
    if (mode === "resume") adoptTranscript(rec, this.d.findTranscript);
    return this.wire(rec, live);
  }

  /** Makes `live` the manager's child: events, approvals (`restored` ones were notified by the previous host, so no second notice) and exit. */
  private wire(rec: ManagerRecord, live: Live, restored: readonly PermissionRequest[] = [], announced = new Set<string>(), ids: Readonly<Record<string, string>> = {}, clocks: HandoffFile["approvalClocks"] = {}): Live {
    const { child } = live;
    this.live.set(rec.id, live);
    this.lastWorkers.set(rec.id, live.workers);
    Object.assign(rec, { pid: child.pid, exit: null });
    child.onEvent((e) => this.onChildEvent(rec, live, e));
    const changed = () => void (this.live.get(rec.id) === live && this.refresh(rec, live));
    const knows = (agentId: string) => live.workers.find(agentId) !== null;
    const extended = () => void (this.live.get(rec.id) === live && (this.refresh(rec, live, true), this.checkpoint(rec.id, live)));
    const bridge = (req: PermissionRequest, d: RegistryDeps, notify?: (text: string) => Promise<void>, carried?: Parameters<typeof bridgePermission>[0]["carried"]) => bridgePermission({ rec, child, req, now: this.now(), changed, extended, log: this.log, d, knows, ...(notify ? { notify } : {}), ...(carried ? { carried } : {}) });
    // A new card goes into the checkpoint at once, so a host killed by force keeps its id, age and file.
    child.onPermission((req) => this.answerInMessage(live, child, req) || (bridge(req, this.d, (text) => this.send(rec.id, text, crypto.randomUUID())), this.checkpoint(rec.id, live)));
    // Announced before the handoff: no second `approval` fan-out (Telegram, notifications) and no second notice to the manager.
    const silent: RegistryDeps = { ...this.d, onEvent: (e) => e.type !== "approval" && this.d.onEvent(e) };
    // A restored approval keeps its id, so Telegram and dashboard buttons sent before the handoff still answer it.
    for (const req of restored) if (!this.answerInMessage(live, child, req)) bridge(req, announced.has(req.requestId) ? silent : this.d, announced.has(req.requestId) ? undefined : (text) => this.send(rec.id, text, crypto.randomUUID()), { id: ids[req.requestId], ...clocks[req.requestId] });
    child.onExit((exit, open) => this.onExit(rec, live, exit, open));
    this.refresh(rec, live, true);
    this.persistNow(rec.id);
    this.checkpoint(rec.id, live);
    return live;
  }

  /** Keeps the child's checkpoint current (spawn, adoption, turn changes), so a host killed without a handoff loses no child. */
  private checkpoint(id: string, live: Live): void {
    scheduleCheckpoint(id, live, { current: () => this.live.get(id) === live && !this.closing, log: this.log, approvalIds: () => this.approvalIds(id), approvalClocks: () => this.approvalClocks(id) });
  }

  /** The manager's pending approvals: request id -> approval id (carried by a handoff or checkpoint). */
  private approvalIds = (id: string) => Object.fromEntries(this.pendingFor(id).map((a) => [a.requestId, a.id]));
  private approvalClocks = (id: string) => Object.fromEntries(this.pendingFor(id).map((a) => [a.requestId, { createdAt: a.createdAt, ...(a.wait ? { branch: a.wait.branch, file: a.wait.file } : {}) }]));

  /** Sleep mode started: the live managers' long-waiting cards are handled like new ones. */
  sleepStarted(): void {
    for (const [id, live] of this.live) {
      const rec = this.state.managers.find((m) => m.id === id);
      if (!rec) continue;
      this.guard(id, "putting its waiting requests away for sleep", () => sleepCards(this.pendingFor(id), {
        d: this.d, log: this.log, managerId: id, cwd: rec.cwd, snapshot: this.d.loadSnapshot(), now: this.now(),
        notify: (text) => this.send(id, text, crypto.randomUUID()),
      }));
      this.refresh(rec, live);
    }
  }

  /** Writes one user turn (`app` = not the owner's own words alone); the first one to a new child goes through `firstTurn` (brain injection). */
  protected sendLive(rec: ManagerRecord, live: Live, text: string, uuid: string, app: boolean, images?: ImageBlock[], tail?: TurnTail): void {
    if (live.message) throw new CliError(`manager ${rec.id} is answering a message; this turn is not joined with it`, 1, "conflict");
    this.clearStaleLock(rec.id);
    delete rec.afterMessage;
    const earlierImages = images?.filter((b) => b.tag?.earlier).length;
    if (!live.sent) live.first = { text, app, uuid, ...(earlierImages ? { earlierImages } : {}), ...(tail ? { tail } : {}) };
    let body = !live.sent && this.d.firstTurn ? this.d.firstTurn(rec, text) : text;
    // Workers the outage stopped (host restart, suspension) ride on the first turn, once each.
    let outage = "";
    if (!live.sent) {
      try {
        outage = live.workers.outageNote(this.now().getTime());
      } catch (err) {
        this.log(`manager ${rec.id}: building the outage note failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (outage) body = `${outage}\n\n${body}`;
    // With pictures the prompt hook sees their labels ahead of the body: both forms are recorded as the app's.
    if (app || body !== text) for (const seen of new Set([body, hookPromptOf(wireContent(body, images ?? []))])) this.recordApp(rec, seen);
    if (images?.length) this.guard(rec.id, "noting the turn's images", () => noteSentImages(live.child.mapState, uuid, images));
    const parts = partsOf(body, text, outage, tail);
    if (parts) {
      (live.child.mapState.parts ??= {})[uuid] = parts;
      this.guard(rec.id, "recording the parts of a turn", () => recordParts(rec.sessionId ?? rec.id, uuid, parts));
    }
    live.child.send(body, uuid, images);
    if (!app && !images?.length && body === text) noteSlash(live, uuid, body);
    noteWaiting(live, uuid, text, app, parts, tail);
    Object.assign(live, { turnOpen: true, sent: true, activeAt: this.now().getTime() });
    this.refresh(rec, live);
    this.checkpoint(rec.id, live);
  }

  /** Call under the writer lock. Stops the chat or terminal child, if any. */
  protected async stopLocked(id: string, reason: ExitReason): Promise<void> {
    const live = this.live.get(id);
    if (live) await Object.assign(live, { stopReason: reason }).child.stop();
    const term = this.terms.get(id);
    if (term) await Object.assign(term, { stopReason: reason }).pty.stop();
  }

  /** A turn was written without `sendLive`: the status and the checkpoint follow it. */
  protected refreshStatus(rec: ManagerRecord, live: Live): void {
    this.refresh(rec, live);
    this.checkpoint(rec.id, live);
  }

  private refresh(rec: ManagerRecord, live: Live, force = false): void {
    const read = dropRead(rec, live);
    this.setStatus(rec, this.pendingFor(rec.id).length ? "needs_you" : live.turnOpen ? "working" : "waiting", force || read);
  }

  private onChildEvent(rec: ManagerRecord, live: Live, e: UiEvent): void {
    const session = rec.sessionId ?? rec.id;
    this.guard(rec.id, "storing the event's images", () => keepEventImages(rec.id, session, e));
    if (applyEvent(rec, live, e, this.now(), { log: this.log, find: this.d.findTranscript })) this.persist();
    if (rec.sessionId && rec.sessionId !== session) this.guard(rec.id, "linking its images to the session it moved to", () => followSession(session, rec.sessionId!));
    this.guard(rec.id, "worker tracking", () => live.workers.onEvent(e));
    this.guard(rec.id, "dropping ended helpers' requests", () => tendCards(this.pendingFor(rec.id), (agentId) => live.workers.find(agentId), this.d.approvals, this.now()));
    this.d.onEvent({ type: "ev", managerId: rec.id, ev: publicEvent(e) }); // worker tool inputs stay in the host
    const fallback = bypassFallback(rec, e);
    if (fallback) {
      this.log(`manager ${rec.id}: started without bypassPermissions (refused here); now in ${rec.permissionMode}`);
      this.persist();
      this.d.onEvent({ type: "ev", managerId: rec.id, ev: { type: "notice", text: fallback } });
      this.d.onEvent({ type: "ev", managerId: rec.id, ev: { type: "mode", permissionMode: rec.permissionMode ?? "default" } });
    }
    this.refresh(rec, live);
    this.onMessageEvent(rec, live, e); // after the event went out, so listeners still see it as the message turn's
    if (e.type === "turn_end" || (e.type === "lifecycle" && e.state === "started")) this.checkpoint(rec.id, live);
    if (!live.turnOpen) this.line.pump(); // a quiet chat gives its place up, as for any start
    // A child's out file holds its whole conversation: past the cap it is suspended when quiet, the next turn resumes it.
    if (!live.turnOpen && live.child.outBytes() > OUT_FILE_CAP_BYTES) void this.stopWhenQuiet(rec.id, "reaped");
  }

  private onExit(rec: ManagerRecord, live: Live, exit: Exit, open: ToolUse[]): void {
    if (this.live.get(rec.id) === live) this.live.delete(rec.id);
    this.line.pump();
    const message = this.onMessageExit(rec, live);
    // The CLI that ran them is gone; a host shutdown ends them as a host restart. Two guards: a failed mark must never
    // leave the unsafe file behind (it would block the next child's TaskStop calls).
    this.guard(rec.id, "ending workers", () => live.workers.markAllStopped(this.closing ? "host-restart" : "child exit"));
    this.guard(rec.id, "removing the unsafe workers file", () => live.workers.dispose());
    if (this.lastWorkers.get(rec.id) === live.workers) this.saveWorkers(rec.id);
    const pending = this.pendingFor(rec.id);
    for (const a of pending) this.d.approvals.resolve(a.id, { decision: "deny", by: "host", message: STOPPED_MESSAGE });
    if (!this.state.managers.includes(rec)) return; // forgotten: no status, no crash recovery
    const { status, record } = exitRecord(exit, live.stopReason, this.now(), live.interruptBy);
    const unread = live.child.unreadTurns();
    Object.assign(rec, { exit: record, pid: null });
    if (unread.length && !message) requeueTurns(rec, rec.note, unread, this.log, live.child.mapState.parts); // a message is never kept as a note: the peers queue has it
    dropRead(rec, live);
    this.setStatus(rec, status, true);
    this.runExitHooks(rec, exit, { ...(message ? { message } : {}), openCalls: open, ring: live.child.ring, turnOpen: live.turnOpen, pendingApprovals: pending.length, sent: live.sent, first: live.first });
  }
}
