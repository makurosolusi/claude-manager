import { rmSync } from "node:fs";
import { CliError } from "../cli.error.ts";
import type { Approval } from "./approvals.ts";
import type { ToolUse, UiEvent } from "./chat.events.ts";
import { ChatProcess, type Exit } from "./chat.process.ts";
import { writeOwned } from "./host.owned.ts";
import { hostLog, loadState, saveStateDebounced } from "./host.state.ts";
import type { ExitReason, HostState, ManagerRecord, ManagerStatus } from "./host.types.ts";
import { WriterLocks } from "./host.writer.ts";
import { adoptTranscript, checkCwd, childLaunch, exitRecord, mcpConfigPath, newRecord, resumeNotes, writeMcpConfig, type LaunchMode } from "./manager.spawn.ts";
import { CONTINUE_PROBE_MS } from "./manager.continue.ts";
import { bridgePermission } from "./manager.permission.ts";
import type { ChildExitHook, LiveChild as Live, ManagerStatusView, RegistryDeps } from "./manager.types.ts";
import { pinnedFor, projectKeyOf, reconcilePins, setPin } from "./pins.ts";

export type { ChildExitHook, ExitInfo, ManagerStatusView, RegistryDeps } from "./manager.types.ts";
export { mcpConfigPath } from "./manager.spawn.ts";

const MINUTE_MS = 60_000;
const AGENT_TOOLS = new Set(["Agent", "Task"]);
/** Deny text for approvals still pending when the child exits. */
export const STOPPED_MESSAGE = "manager stopped";
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Owns every manager child of the host (PLAN/10 §4, §5): start, send/resume, stop, pins, approvals, reaping. */
export class ManagerRegistry {
  readonly locks = new WriterLocks();
  /** Status each record had when the previous host run ended (crash recovery reads `working` ones). */
  readonly bootStatus = new Map<string, ManagerStatus>();
  private readonly state: HostState;
  private readonly live = new Map<string, Live>();
  private readonly exitHooks = new Set<ChildExitHook>();
  private readonly now: () => Date;
  private readonly log: (line: string) => void;

  constructor(private readonly d: RegistryDeps) {
    this.now = d.now ?? (() => new Date());
    this.log = d.log ?? hostLog;
    this.state = d.state ?? loadState();
    for (const m of this.state.managers) {
      this.bootStatus.set(m.id, m.status ?? "suspended");
      Object.assign(m, { status: "suspended", pid: null });
    }
    reconcilePins(this.state);
    this.syncOwned();
    this.persist();
  }

  /** Starts a manager, or continues the project's pinned one unless `separate`. */
  async start(o: { cwd: string; agent?: string; prompt?: string; separate?: boolean }): Promise<ManagerRecord> {
    checkCwd(o.cwd);
    const pinned = pinnedFor(this.state, projectKeyOf(o.cwd));
    if (pinned && !o.separate) {
      if (o.prompt) await this.send(pinned.id, o.prompt, crypto.randomUUID());
      return { ...pinned };
    }
    return { ...(await this.launch({ id: crypto.randomUUID(), cwd: o.cwd, agent: o.agent ?? "manager" }, "new", o.prompt)) };
  }

  /**
   * Continue here (§6.5): `resume` adopts an outside session under its own id, `fork` branches it under a new one.
   * The caller checked the transcript and `claude agents`. 409 when the host already runs the session, at the cap, or
   * when the resume is refused because the session runs in the background (spike F13).
   */
  async adopt(o: { sessionId: string; cwd: string; mode: "resume" | "fork" }): Promise<ManagerRecord> {
    checkCwd(o.cwd);
    if (o.mode === "fork") return { ...(await this.launch({ id: crypto.randomUUID(), cwd: o.cwd, agent: "manager", forkedFrom: o.sessionId }, { fork: o.sessionId })) };
    if (this.state.managers.some((m) => m.id === o.sessionId)) throw new CliError(`session ${o.sessionId} is already a host manager`, 1, "conflict");
    const rec = await this.launch({ id: o.sessionId, cwd: o.cwd, agent: "manager" }, "resume");
    const child = this.live.get(rec.id)?.child;
    // ponytail: fixed probe window; a refusal after it still ends as exit reason bg-session, which offers Fork.
    if (child) await Promise.race([child.exited, Bun.sleep(this.d.continueProbeMs ?? CONTINUE_PROBE_MS)]);
    if (rec.exit?.reason === "bg-session") {
      this.drop(rec.id);
      throw new CliError(`session ${o.sessionId} is running in the background; use Fork`, 1, "conflict");
    }
    return { ...rec };
  }

  /** Sends one user turn; a manager with no child is restored (vault) and resumed first. Never waits for `init`. */
  async send(id: string, text: string, uuid: string): Promise<void> {
    const rec = this.get(id);
    await this.locks.withWriter(id, async () => this.sendLive(rec, await this.ensureLive(rec), text, uuid));
  }

  /** Restores (vault) and resumes a manager without a child; no-op when it has one. `restored`: the caller already did. */
  async resume(id: string, o: { restored?: boolean } = {}): Promise<ManagerRecord> {
    const rec = this.get(id);
    await this.locks.withWriter(id, () => this.ensureLive(rec, o.restored));
    return { ...rec };
  }

  /** Crash recovery's verdict on an ended (or, at boot, interrupted) manager: its exit, restarts and status. */
  recordExit(id: string, patch: { exit: ManagerRecord["exit"]; restarts?: string[]; status?: ManagerStatus }): ManagerRecord {
    const rec = this.get(id);
    Object.assign(rec, { exit: patch.exit, ...(patch.restarts ? { restarts: patch.restarts } : {}) });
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
    await this.locks.withWriter(id, async () => {
      const live = this.live.get(id);
      if (live) await Object.assign(live, { stopReason: reason }).child.stop();
    });
    return { ...rec };
  }

  /** Stops every child (host shutdown); they load as `suspended` next time. */
  async stopAll(): Promise<void> {
    await Promise.all([...this.live.keys()].map((id) => this.stop(id)));
  }

  /** Stops the child if any, then removes the record, its pin, its owned.json entry and its MCP config. */
  async forget(id: string): Promise<void> {
    await this.stop(id);
    this.drop(id);
  }

  pin(id: string, on: boolean): ManagerRecord {
    const rec = this.get(id);
    setPin(this.state, rec, on);
    this.setStatus(rec, rec.status, true); // persists and pushes the new pin
    return { ...rec };
  }

  list(): ManagerRecord[] {
    return this.state.managers.map((m) => ({ ...m }));
  }

  status(id: string): ManagerStatusView {
    const rec = this.get(id);
    const ring = this.live.get(id)?.child.ring;
    return {
      manager: { ...rec }, events: ring?.snapshot() ?? [], openCalls: ring?.openToolCalls() ?? [], approvals: this.pendingFor(id),
      crashMax: this.d.settings.crashMaxResumes,
    };
  }

  /** Runs after every child exit, once the record is updated (crash recovery hooks in here). */
  onChildExit(cb: ChildExitHook): () => void {
    this.exitHooks.add(cb);
    return () => this.exitHooks.delete(cb);
  }

  /** Suspends children quiet for `hostIdleSuspendMin` (spec §5.4). Returns the reaped ids. */
  async reapTick(now = this.now()): Promise<string[]> {
    const limit = this.d.settings.hostIdleSuspendMin * MINUTE_MS;
    const ids = [...this.live].filter(([id, l]) => this.isQuiet(id, l) && now.getTime() - l.activeAt >= limit).map(([id]) => id);
    await Promise.all(ids.map((id) => this.stop(id, "reaped")));
    return ids;
  }

  /** Call under the writer lock. The new child's chat gets a system note for a vault restore, a crash or a host restart. */
  private async ensureLive(rec: ManagerRecord, restored = false): Promise<Live> {
    const live = this.live.get(rec.id);
    if (live) return live;
    this.assertCap();
    restored = (await this.d.restore?.(rec.id)) === true || restored;
    const was = rec.exit?.reason;
    const next = this.spawn(rec, "resume");
    for (const ev of resumeNotes({ restored, was, crashes: rec.restarts.length, crashMax: this.d.settings.crashMaxResumes })) {
      next.child.ring.push(ev); // late subscribers see it in the snapshot until the next turn starts
      this.d.onEvent({ type: "ev", managerId: rec.id, ev });
    }
    return next;
  }

  /** Adds a record (pinned when its project has no pin) and spawns it; on failure the record is dropped again. */
  private async launch(o: Parameters<typeof newRecord>[0], mode: LaunchMode, prompt?: string): Promise<ManagerRecord> {
    this.assertCap();
    const rec = newRecord(o, this.now());
    if (!pinnedFor(this.state, rec.projectKey)) setPin(this.state, rec, true);
    this.state.managers.push(rec);
    try {
      this.syncOwned();
      await this.locks.withWriter(rec.id, () => {
        const live = this.spawn(rec, mode);
        if (prompt) this.sendLive(rec, live, prompt, crypto.randomUUID());
      });
    } catch (err) {
      this.drop(rec.id);
      throw new Error(`start manager in ${o.cwd}: ${msg(err)}`, { cause: err });
    }
    return rec;
  }

  private get(id: string): ManagerRecord {
    const rec = this.state.managers.find((m) => m.id === id);
    if (!rec) throw new CliError(`manager ${id} not found`, 1, "not_found");
    return rec;
  }

  private pendingFor(id: string): Approval[] {
    return this.d.approvals.pending().filter((a) => a.managerId === id);
  }

  /** No turn running, no pending approval, no open tool call and no open Agent call. */
  private isQuiet(id: string, l: Live): boolean {
    return !l.turnOpen && l.agents.size === 0 && this.pendingFor(id).length === 0 && l.child.ring.openToolCalls().length === 0;
  }

  /** 409 over `hostMaxManagers` live children, naming the oldest idle one. */
  private assertCap(): void {
    const max = this.d.settings.hostMaxManagers;
    if (this.live.size < max) return;
    const idle = [...this.live].filter(([id, l]) => this.isQuiet(id, l)).sort((a, b) => a[1].activeAt - b[1].activeAt)[0]?.[0];
    throw new CliError(`manager cap reached (${max}). Stop or suspend one: ${idle ?? "none is idle"}`, 1, "conflict");
  }

  private spawn(rec: ManagerRecord, mode: LaunchMode): Live {
    const mcpConfig = writeMcpConfig(rec.id, this.d.mcpServer);
    const { cmd, env } = childLaunch({ claudeBin: this.d.claudeBin, id: rec.id, agent: rec.agent, mode, mcpConfig, env: this.d.env ?? process.env });
    const child = (this.d.spawn ?? ChatProcess.spawn)(cmd, { cwd: rec.cwd, env, timeouts: this.d.timeouts });
    const live: Live = { child, turnOpen: false, activeAt: this.now().getTime(), agents: new Set(), stopReason: null };
    this.live.set(rec.id, live);
    Object.assign(rec, { pid: child.pid, exit: null });
    child.onEvent((e) => this.onChildEvent(rec, live, e));
    const changed = () => void (this.live.get(rec.id) === live && this.refresh(rec, live));
    child.onPermission((req) => bridgePermission({ rec, child, req, now: this.now(), changed, log: this.log, d: this.d }));
    child.onExit((exit, open) => this.onExit(rec, live, exit, open));
    this.refresh(rec, live, true);
    return live;
  }

  private sendLive(rec: ManagerRecord, live: Live, text: string, uuid: string): void {
    live.child.send(text, uuid);
    live.turnOpen = true;
    live.activeAt = this.now().getTime();
    this.refresh(rec, live);
  }

  private onChildEvent(rec: ManagerRecord, live: Live, e: UiEvent): void {
    const now = this.now();
    rec.lastEventAt = now.toISOString();
    // ponytail: a background worker counts as active only while it emits; a silent long worker can be reaped after the idle window.
    live.activeAt = now.getTime();
    if (e.type === "message") for (const t of e.toolUses) if (AGENT_TOOLS.has(t.name)) live.agents.add(t.id);
    if (e.type === "tool_result") live.agents.delete(e.toolUseId);
    if (e.type === "lifecycle" && e.state === "started") live.turnOpen = true;
    if (e.type === "turn_end") live.turnOpen = false;
    if (e.type === "meta" && e.sessionId && e.sessionId !== rec.id) this.log(`manager ${rec.id}: claude runs session ${e.sessionId} instead`);
    if ((e.type === "meta" || e.type === "turn_end") && adoptTranscript(rec, this.d.findTranscript)) this.persist();
    this.d.onEvent({ type: "ev", managerId: rec.id, ev: e });
    this.refresh(rec, live);
  }

  private onExit(rec: ManagerRecord, live: Live, exit: Exit, open: ToolUse[]): void {
    if (this.live.get(rec.id) === live) this.live.delete(rec.id);
    const pending = this.pendingFor(rec.id);
    for (const a of pending) this.d.approvals.resolve(a.id, { decision: "deny", by: "host", message: STOPPED_MESSAGE });
    const { status, record } = exitRecord(exit, live.stopReason, this.now());
    Object.assign(rec, { exit: record, pid: null });
    this.setStatus(rec, status, true);
    const info = { openCalls: open, ring: live.child.ring, turnOpen: live.turnOpen, pendingApprovals: pending.length };
    for (const cb of this.exitHooks) {
      try {
        cb({ ...rec }, exit, info);
      } catch (err) {
        this.log(`manager ${rec.id}: exit hook failed: ${msg(err)}`);
      }
    }
  }

  private refresh(rec: ManagerRecord, live: Live, force = false): void {
    this.setStatus(rec, this.pendingFor(rec.id).length ? "needs_you" : live.turnOpen ? "working" : "waiting", force);
  }

  private setStatus(rec: ManagerRecord, status: ManagerStatus, force = false): void {
    if (rec.status === status && !force) return;
    rec.status = status;
    this.persist();
    this.d.onEvent({ type: "status", managerId: rec.id, status, manager: { ...rec } });
  }

  private drop(id: string): void {
    this.state.managers = this.state.managers.filter((m) => m.id !== id);
    reconcilePins(this.state);
    this.syncOwned();
    rmSync(mcpConfigPath(id), { force: true });
    this.persist();
  }

  private syncOwned(): void {
    writeOwned(Object.fromEntries(this.state.managers.map((m) => [m.id, process.pid])));
  }

  private persist(): void {
    (this.d.save ?? saveStateDebounced)({ version: 1, managers: this.state.managers, pins: this.state.pins });
  }
}
