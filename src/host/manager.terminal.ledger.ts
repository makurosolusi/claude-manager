import { awayDecision, BY_TERMINAL, toCliResult, type Approval } from "./approvals.ts";
import type { UiEvent } from "./chat.events.ts";
import type { ManagerRecord, PermissionDecision } from "./host.types.ts";
import { RegistryCore, SHUTTING_DOWN_MESSAGE } from "./manager.lifecycle.ts";
import { kindOf, workerDecision } from "./manager.permission.ts";
import { adoptTranscript } from "./manager.spawn.ts";
import type { RelayRequest, TermLive } from "./manager.types.ts";
import { ledgerTime } from "./workers.ledger.ts";

// Terminal-mode managers, the ledger side: the hook ledger (`host/term/<id>.jsonl`) drives status, turn ends,
// "Waiting in terminal" approvals and the workers; the PermissionRequest relay files approvals.

/** How often live terminal children's ledgers are read. */
// ponytail: fs.watch if latency matters
export const TERMINAL_LEDGER_POLL_MS = 1_000;
/**
 * A `working` terminal with no PTY output, input or ledger line for this long, and no worker running, is taken as idle:
 * the TUI's spinner repaints while a turn runs, so silence means the `stop` line was missed (a killed hook, say).
 */
export const TERMINAL_QUIET_IDLE_MS = 2 * 60_000;
export const TERMINAL_WAITING_TEXT = "Waiting in terminal";
export const ANSWERED_IN_TERMINAL = "answered in the terminal";
/** `by` of a relay approval the host shutdown cut off (audited as a deny by it, not as a terminal answer). */
export const BY_SHUTDOWN = "host-shutdown";
const runningWorker = (t: TermLive) => t.workers.cached().some((w) => w.status === "running" || w.status === "stopping");

/** The registry layer that reads terminal children's ledgers and files their approvals. */
export abstract class TerminalLedger extends RegistryCore {
  /**
   * Files one PermissionRequest of a terminal child as an approval (sleep mode, or the worker rule of chat mode, answers
   * it at once) and broadcasts it.
   * `wait` settles with the hook's decision once anyone (or `resolveTerminal`) answers. 404 unknown manager.
   */
  relayApproval(managerId: string, req: RelayRequest): { approval: Approval; wait: Promise<PermissionDecision> } {
    const rec = this.get(managerId);
    const now = this.now();
    const a = this.d.approvals.createApproval({
      managerId, requestId: `relay-${crypto.randomUUID()}`, tool: req.toolName, input: req.input, kind: kindOf(req.toolName),
      ...(req.agentId ? { agentId: req.agentId } : {}),
    }, now);
    const snapshot = this.d.loadSnapshot();
    // Same worker rule as chat mode (manager.permission.ts): deny only what the manager can grant, else file it.
    const agentType = req.agentId ? this.terms.get(managerId)?.workers.cached().find((w) => w.agentId === req.agentId)?.type : undefined;
    const worker = req.agentId
      ? workerDecision({ managerId, cwd: rec.cwd, tool: req.toolName, input: req.input, agentId: req.agentId, snapshot, now, log: this.log, ...(agentType ? { agentType } : {}) })
      : null;
    const away = worker ?? awayDecision(a, snapshot, rec.cwd, now);
    if (away) this.d.approvals.resolve(a.id, away, now);
    else this.d.onEvent({ type: "approval", managerId, approval: a });
    if (!away) this.d.approvals.onPending(a, rec.cwd);
    const wait = this.settled(rec, a).then(toCliResult);
    this.termRefresh(rec);
    return { approval: a, wait };
  }

  /**
   * The relay hung up before an answer: the TUI dialog answered it, or (`shutdown`) the host closed the socket while
   * stopping, so nobody answered. No-op once answered.
   */
  resolveTerminal(approvalId: string, shutdown = false): void {
    if (this.d.approvals.get(approvalId)?.status !== "pending") return;
    const d = shutdown ? { by: BY_SHUTDOWN, message: SHUTTING_DOWN_MESSAGE } : { by: BY_TERMINAL, message: ANSWERED_IN_TERMINAL };
    this.d.approvals.resolve(approvalId, { decision: "deny", ...d }, this.now());
  }

  /** One ledger read of every live terminal child: the poll timer's body (tests call it directly). */
  ledgerTick(): void {
    for (const [id, t] of this.terms) {
      const rec = this.state.managers.find((m) => m.id === id);
      if (rec) this.guard(id, "reading the terminal ledger", () => this.applyLedger(rec, t));
    }
  }

  /** Sends the turn kept in `rec.note` while typing was blocked (`RegistryDelivery`). */
  protected abstract flushHeld(id: string): void;

  /**
   * A holder that took or typed within one idle window. An older one is a device that forgot to release (a closed tab):
   * it neither blocks delivery nor keeps the child up.
   */
  protected holderActive(t: TermLive, now: number): boolean {
    return t.holder !== null && now - t.holderAt < this.d.settings.hostIdleSuspendMin * 60_000;
  }

  /** Typing a turn now would land in a dialog or someone's half-typed input: an active keyboard holder or an open approval. */
  protected typingBlocked(id: string, t: TermLive): boolean {
    return this.holderActive(t, this.now().getTime()) || this.pendingFor(id).length > 0;
  }

  protected termRefresh(rec: ManagerRecord): void {
    const t = this.terms.get(rec.id);
    if (t) this.setStatus(rec, this.pendingFor(rec.id).length ? "needs_you" : t.working ? "working" : "waiting");
  }

  protected clearWaiting(rec: ManagerRecord): void {
    for (const a of this.pendingFor(rec.id)) if (a.kind === "terminal") this.d.approvals.resolve(a.id, { decision: "deny", by: BY_TERMINAL }, this.now());
  }

  /** Resolves with the approval once answered, after broadcasting the answer and refreshing the status. */
  protected settled(rec: ManagerRecord, a: Approval): Promise<Approval> {
    return this.d.approvals.wait(a.id).then((done) => {
      this.d.onEvent({ type: "resolved", managerId: rec.id, approvalId: done.id, decision: done.resolution ?? done.status, by: done.by ?? "" });
      this.termRefresh(rec);
      return done;
    });
  }

  private applyLedger(rec: ManagerRecord, t: TermLive): void {
    const lines = t.workers.poll(); // the tick's one read; it also keeps the drain file current
    const now = this.now().getTime();
    let stopped = false;
    if (lines.length) {
      t.activeAt = now;
      rec.lastEventAt = this.now().toISOString();
    }
    for (const l of lines) {
      if (l.ev === "prompt") t.working = true;
      else if (l.ev === "stop") stopped = (this.turnEnded(rec, t), true);
      else if (l.ev === "notify" && l.kind === "idle_prompt") t.working = false; // the TUI waits for input: no turn runs
      else if (l.ev === "notify" && l.kind === "permission_prompt" && !this.answeredSince(rec.id, ledgerTime(l))) this.addWaiting(rec);
    }
    if (t.working && now - t.activeAt >= TERMINAL_QUIET_IDLE_MS && !runningWorker(t)) t.working = false;
    this.termRefresh(rec);
    if (stopped && t.held) this.flushHeld(rec.id);
  }

  /** An approval of this manager was answered after `ts`: a notification from before it is about that dialog, now gone. */
  private answeredSince(id: string, ts: number): boolean {
    return this.d.approvals.history().some((a) => a.managerId === id && Date.parse(a.answeredAt ?? "") > ts);
  }

  /** A ledger `stop`: the same `turn_end` a chat child emits, so vault copy, brain checkpoint and notify run. */
  private turnEnded(rec: ManagerRecord, t: TermLive): void {
    t.working = false;
    this.clearWaiting(rec);
    if (adoptTranscript(rec, this.d.findTranscript)) this.persist();
    const ev: UiEvent = { type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 0, terminalReason: null, userMessageUuid: null };
    this.d.onEvent({ type: "ev", managerId: rec.id, ev });
  }

  /** "Waiting in terminal", unless an approval (the relay's for the same prompt) already asks. */
  private addWaiting(rec: ManagerRecord): void {
    if (this.pendingFor(rec.id).length) return;
    const a = this.d.approvals.createApproval({
      managerId: rec.id, requestId: "terminal", tool: "terminal", input: { message: TERMINAL_WAITING_TEXT }, kind: "terminal",
    }, this.now());
    this.d.onEvent({ type: "approval", managerId: rec.id, approval: a });
    void this.settled(rec, a);
  }
}
