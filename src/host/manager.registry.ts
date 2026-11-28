import { rmSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { CliError } from "../cli.error.ts";
import type { PolicySnapshot } from "../policy/policy.types.ts";
import { awayDecision, toCliResult, type Approval, type ApprovalKind } from "./approvals.ts";
import type { ToolUse, UiEvent } from "./chat.events.ts";
import type { PermissionRequest } from "./chat.permission.ts";
import { ChatProcess, type Exit } from "./chat.process.ts";
import { writeOwned } from "./host.owned.ts";
import { hostLog, loadState, saveStateDebounced } from "./host.state.ts";
import type { ExitReason, HostState, ManagerStatus } from "./host.types.ts";
import { WriterLocks } from "./host.writer.ts";
import { childLaunch, exitRecord, mcpConfigPath, writeMcpConfig } from "./manager.spawn.ts";
import type { ChildExitHook, LiveChild as Live, ManagerStatusView, RegistryDeps, StoredManager } from "./manager.types.ts";
import { pinnedFor, projectKeyOf, reconcilePins, setPin } from "./pins.ts";

export type { ChildExitHook, ManagerStatusView, RegistryDeps, StoredManager } from "./manager.types.ts";
export { mcpConfigPath } from "./manager.spawn.ts";

const MINUTE_MS = 60_000;
const AGENT_TOOLS = new Set(["Agent", "Task"]);
/** Deny text for approvals still pending when the child exits. */
export const STOPPED_MESSAGE = "manager stopped";
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const kindOf = (tool: string): ApprovalKind => (tool === "AskUserQuestion" ? "question" : tool === "ExitPlanMode" ? "plan" : "tool");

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
    for (const m of this.records()) {
      this.bootStatus.set(m.id, m.status ?? "suspended");
      Object.assign(m, { status: "suspended", pid: null });
    }
    reconcilePins(this.state);
    this.syncOwned();
    this.persist();
  }

  /** Starts a manager, or continues the project's pinned one unless `separate`. */
  async start(o: { cwd: string; agent?: string; prompt?: string; separate?: boolean }): Promise<StoredManager> {
    if (!isAbsolute(o.cwd) || !statSync(o.cwd, { throwIfNoEntry: false })?.isDirectory()) {
      throw new CliError(`manager cwd must be an absolute path to an existing directory: ${o.cwd}`);
    }
    const projectKey = projectKeyOf(o.cwd);
    const pinned = pinnedFor(this.state, projectKey) as StoredManager | undefined;
    if (pinned && !o.separate) {
      if (o.prompt) await this.send(pinned.id, o.prompt, crypto.randomUUID());
      return { ...pinned };
    }
    this.assertCap();
    const rec: StoredManager = {
      id: crypto.randomUUID(), cwd: o.cwd, projectKey, agent: o.agent ?? "manager", mode: "chat", pinned: false,
      transcriptPath: null, createdAt: this.now().toISOString(), lastEventAt: null, pid: null, exit: null, restarts: [], status: "starting",
    };
    this.state.managers.push(rec);
    if (!pinned) setPin(this.state, rec, true);
    try {
      this.syncOwned();
      await this.locks.withWriter(rec.id, () => {
        const live = this.spawn(rec, "new");
        if (o.prompt) this.sendLive(rec, live, o.prompt, crypto.randomUUID());
      });
    } catch (err) {
      this.drop(rec.id);
      throw new Error(`start manager in ${o.cwd}: ${msg(err)}`, { cause: err });
    }
    return { ...rec };
  }

  /** Sends one user turn; a manager with no child is restored (vault) and resumed first. Never waits for `init`. */
  async send(id: string, text: string, uuid: string): Promise<void> {
    const rec = this.get(id);
    await this.locks.withWriter(id, async () => {
      let live = this.live.get(id);
      if (!live) {
        this.assertCap();
        await this.d.restore?.(id);
        live = this.spawn(rec, "resume");
      }
      this.sendLive(rec, live, text, uuid);
    });
  }

  /** Interrupts the running turn; no-op without a child. */
  async interrupt(id: string): Promise<void> {
    this.get(id);
    await this.live.get(id)?.child.interrupt();
  }

  /** Suspends: stops the child (spec §5.3 sequence), keeps the record. */
  async stop(id: string, reason: ExitReason = "owner"): Promise<StoredManager> {
    const rec = this.get(id);
    await this.locks.withWriter(id, async () => {
      const live = this.live.get(id);
      if (!live) return;
      live.stopReason = reason;
      await live.child.stop();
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

  pin(id: string, on: boolean): StoredManager {
    const rec = this.get(id);
    setPin(this.state, rec, on);
    this.persist();
    this.d.onEvent({ type: "status", managerId: id, status: rec.status, manager: { ...rec } });
    return { ...rec };
  }

  list(): StoredManager[] {
    return this.records().map((m) => ({ ...m }));
  }

  status(id: string): ManagerStatusView {
    const rec = this.get(id);
    const ring = this.live.get(id)?.child.ring;
    return { manager: { ...rec }, events: ring?.snapshot() ?? [], openCalls: ring?.openToolCalls() ?? [], approvals: this.pendingFor(id) };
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

  private records(): StoredManager[] {
    return this.state.managers as StoredManager[];
  }

  private get(id: string): StoredManager {
    const rec = this.records().find((m) => m.id === id);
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

  private spawn(rec: StoredManager, mode: "new" | "resume"): Live {
    const mcpConfig = writeMcpConfig(rec.id, this.d.mcpServer);
    const { cmd, env } = childLaunch({ claudeBin: this.d.claudeBin, id: rec.id, agent: rec.agent, mode, mcpConfig, env: this.d.env ?? process.env });
    const child = (this.d.spawn ?? ChatProcess.spawn)(cmd, { cwd: rec.cwd, env, timeouts: this.d.timeouts });
    const live: Live = { child, turnOpen: false, activeAt: this.now().getTime(), agents: new Set(), stopReason: null };
    this.live.set(rec.id, live);
    Object.assign(rec, { pid: child.pid, exit: null });
    child.onEvent((e) => this.onChildEvent(rec, live, e));
    child.onPermission((req) => this.onPermission(rec, live, req));
    child.onExit((exit, open) => this.onExit(rec, live, exit, open));
    this.refresh(rec, live, true);
    return live;
  }

  private sendLive(rec: StoredManager, live: Live, text: string, uuid: string): void {
    live.child.send(text, uuid);
    live.turnOpen = true;
    live.activeAt = this.now().getTime();
    this.refresh(rec, live);
  }

  private onChildEvent(rec: StoredManager, live: Live, e: UiEvent): void {
    const now = this.now();
    rec.lastEventAt = now.toISOString();
    // ponytail: a background worker counts as active only while it emits; a silent long worker can be reaped after the idle window.
    live.activeAt = now.getTime();
    if (e.type === "message") for (const t of e.toolUses) if (AGENT_TOOLS.has(t.name)) live.agents.add(t.id);
    if (e.type === "tool_result") live.agents.delete(e.toolUseId);
    if (e.type === "lifecycle" && e.state === "started") live.turnOpen = true;
    if (e.type === "turn_end") live.turnOpen = false;
    this.d.onEvent({ type: "ev", managerId: rec.id, ev: e });
    this.refresh(rec, live);
  }

  private onPermission(rec: StoredManager, live: Live, req: PermissionRequest): void {
    const now = this.now();
    const approvals = this.d.approvals;
    const a = approvals.createApproval({
      managerId: rec.id, requestId: req.requestId, tool: req.toolName, input: req.input, kind: kindOf(req.toolName),
      ...(req.agentId ? { agentId: req.agentId } : {}),
    }, now);
    const away = awayDecision(a, this.snapshot(), rec.cwd, now);
    if (away) approvals.resolve(a.id, away, now);
    else {
      this.d.onEvent({ type: "approval", managerId: rec.id, approval: a });
      this.refresh(rec, live);
    }
    void approvals.wait(a.id).then((done) => this.answered(rec, live, done));
  }

  private answered(rec: StoredManager, live: Live, a: Approval): void {
    try {
      live.child.answerPermission(a.requestId, toCliResult(a));
    } catch (err) {
      this.log(`manager ${rec.id}: answering approval ${a.id} failed: ${msg(err)}`);
    }
    this.d.onEvent({ type: "resolved", managerId: rec.id, approvalId: a.id, decision: a.resolution ?? a.status, by: a.by ?? "" });
    if (this.live.get(rec.id) === live) this.refresh(rec, live);
  }

  /** A broken policy file must not hang approvals: log it and ask the owner. */
  private snapshot(): PolicySnapshot | null {
    try {
      return this.d.loadSnapshot();
    } catch (err) {
      this.log(`policy snapshot unreadable, asking the owner: ${msg(err)}`);
      return null;
    }
  }

  private onExit(rec: StoredManager, live: Live, exit: Exit, open: ToolUse[]): void {
    if (this.live.get(rec.id) === live) this.live.delete(rec.id);
    for (const a of this.pendingFor(rec.id)) this.d.approvals.resolve(a.id, { decision: "deny", by: "host", message: STOPPED_MESSAGE });
    const { status, record } = exitRecord(exit, live.stopReason, this.now());
    Object.assign(rec, { exit: record, pid: null });
    this.setStatus(rec, status, true);
    for (const cb of this.exitHooks) {
      try {
        cb({ ...rec }, exit, open);
      } catch (err) {
        this.log(`manager ${rec.id}: exit hook failed: ${msg(err)}`);
      }
    }
  }

  private refresh(rec: StoredManager, live: Live, force = false): void {
    this.setStatus(rec, this.pendingFor(rec.id).length ? "needs_you" : live.turnOpen ? "working" : "waiting", force);
  }

  private setStatus(rec: StoredManager, status: ManagerStatus, force = false): void {
    if (rec.status === status && !force) return;
    rec.status = status;
    this.persist();
    this.d.onEvent({ type: "status", managerId: rec.id, status, manager: { ...rec } });
  }

  private drop(id: string): void {
    this.state.managers = this.records().filter((m) => m.id !== id);
    reconcilePins(this.state);
    this.syncOwned();
    rmSync(mcpConfigPath(id), { force: true });
    this.persist();
  }

  private syncOwned(): void {
    writeOwned(Object.fromEntries(this.records().map((m) => [m.id, process.pid])));
  }

  private persist(): void {
    (this.d.save ?? saveStateDebounced)({ version: 1, managers: this.state.managers, pins: this.state.pins });
  }
}
