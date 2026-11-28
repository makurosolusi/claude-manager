import { readFileSync, rmSync } from "node:fs";
import { CliError } from "../cli.error.ts";
import { termSettings } from "../install/term.hooks.ts";
import { awayDecision, BY_TERMINAL, toCliResult, type Approval, type ApprovalKind } from "./approvals.ts";
import type { UiEvent } from "./chat.events.ts";
import { emit, type Exit } from "./chat.lines.ts";
import { Ring } from "./chat.ring.ts";
import { HOST_SESSION_ENV } from "./host.owned.ts";
import type { ManagerRecord, PermissionDecision } from "./host.types.ts";
import { RegistryCore, SHUTTING_DOWN_MESSAGE, STOPPED_MESSAGE, workerBusyMaxMs } from "./manager.lifecycle.ts";
import { adoptTranscript, exitRecord, writeMcpConfig } from "./manager.spawn.ts";
import type { RelayRequest, TerminalHandle, TermLive } from "./manager.types.ts";
import { ptyArgv } from "./pty.argv.ts";
import { PtyProcess } from "./pty.process.ts";
import { canResume } from "./workers.control.ts";
import { TerminalWorkers, termLedgerPath, type LedgerLine } from "./workers.ledger.ts";
import type { CarriedWorker } from "./workers.types.ts";

// Terminal-mode managers (v0.6.2): the claude TUI on a PTY. The host can't read its turns, so the hook ledger
// (`host/term/<id>.jsonl`) drives status, turn ends, "Waiting in terminal" approvals and the workers.

/** How often live terminal children's ledgers are read. */
// ponytail: fs.watch if latency matters
export const TERMINAL_LEDGER_POLL_MS = 1_000;
/** Size of a new terminal until a viewer resizes it. */
export const TERMINAL_COLS = 120;
export const TERMINAL_ROWS = 40;
/** Input held before the TUI's first frame (spike S8); past it, input is refused. */
export const TERMINAL_HOLD_MAX_BYTES = 256 * 1024;
export const TERMINAL_WAITING_TEXT = "Waiting in terminal";
export const ANSWERED_IN_TERMINAL = "answered in the terminal";
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
// Same mapping as manager.permission.ts (chat mode).
const kindOf = (tool: string): ApprovalKind => (tool === "AskUserQuestion" ? "question" : tool === "ExitPlanMode" ? "plan" : "tool");

/** `text` as one bracketed paste plus Enter. ESC is dropped from `text`, so it can't end the paste and type keys. Pure. */
export const bracketedPaste = (text: string) => `${PASTE_START}${text.replaceAll("\x1b", "")}${PASTE_END}\r`;

/** The registry layer that owns terminal children: spawn, input hold, keyboard, ledger poll, relay approvals, exit. */
export abstract class TerminalChildren extends RegistryCore {
  private ledgerTimer: ReturnType<typeof setInterval> | null = null;

  /** The live terminal child of `id` for the `term.*` verbs; null without one. 404 unknown manager. */
  terminal(id: string): TerminalHandle | null {
    const rec = this.get(id);
    const t = this.terms.get(id);
    if (!t) return null;
    const free = (by: string) => t.holder === null || t.holder === by;
    return {
      snapshot: () => {
        const s = t.pty.snapshot();
        return { data: Buffer.from(s.data).toString("base64"), cols: s.cols, rows: s.rows, keyboard: t.holder };
      },
      onData: (cb) => (t.dataCbs.add(cb), () => void t.dataCbs.delete(cb)),
      onExit: (cb) => {
        if (this.terms.get(id) !== t) queueMicrotask(() => cb(rec.exit?.reason ?? "crash"));
        else t.exitCbs.add(cb);
        return () => void t.exitCbs.delete(cb);
      },
      write: (bytes, by) => {
        if (!free(by) || !this.input(t, bytes)) return false;
        this.clearWaiting(rec);
        return true;
      },
      resize: (cols, rows, by) => free(by) && (t.pty.resize(cols, rows), true),
      take: (by, on) => {
        const holder = on ? by : t.holder === by ? null : t.holder;
        if (holder !== t.holder) this.d.onEvent({ type: "pty.keyboard", managerId: id, holder: (t.holder = holder) });
        return holder;
      },
      keyboardHolder: () => t.holder,
    };
  }

  /**
   * Files one PermissionRequest of a terminal child as an approval (sleep mode answers it at once) and broadcasts it.
   * `wait` settles with the hook's decision once anyone (or `resolveTerminal`) answers. 404 unknown manager.
   */
  relayApproval(managerId: string, req: RelayRequest): { approval: Approval; wait: Promise<PermissionDecision> } {
    const rec = this.get(managerId);
    const now = this.now();
    const a = this.d.approvals.createApproval({
      managerId, requestId: `relay-${crypto.randomUUID()}`, tool: req.toolName, input: req.input, kind: kindOf(req.toolName),
      ...(req.agentId ? { agentId: req.agentId } : {}),
    }, now);
    const away = awayDecision(a, this.d.loadSnapshot(), rec.cwd, now);
    if (away) this.d.approvals.resolve(a.id, away, now);
    else this.d.onEvent({ type: "approval", managerId, approval: a });
    const wait = this.settled(rec, a).then(toCliResult);
    this.termRefresh(rec);
    return { approval: a, wait };
  }

  /** The relay hung up before an answer: the TUI dialog answered it. No-op once answered. */
  resolveTerminal(approvalId: string): void {
    if (this.d.approvals.get(approvalId)?.status !== "pending") return;
    this.d.approvals.resolve(approvalId, { decision: "deny", by: BY_TERMINAL, message: ANSWERED_IN_TERMINAL });
  }

  /** One ledger read of every live terminal child: the poll timer's body (tests call it directly). */
  ledgerTick(): void {
    for (const [id, t] of this.terms) {
      const rec = this.state.managers.find((m) => m.id === id);
      if (rec) this.guard(id, "reading the terminal ledger", () => this.applyLedger(rec, t));
    }
  }

  /** Call under the writer lock with a cap slot. 409 once the host is shutting down. */
  protected spawnTerminal(rec: ManagerRecord, mode: "new" | "resume"): TermLive {
    if (this.closing) throw new CliError(SHUTTING_DOWN_MESSAGE, 1, "conflict");
    const mcpConfig = writeMcpConfig(rec.id, this.d.mcpServer);
    const settings = termSettings(process.execPath, rec.agent, { permissionRelay: true, approvalTimeoutMin: this.d.settings.approvalTimeoutMin });
    const argv = ptyArgv({ id: rec.id, mode, agent: rec.agent, mcpConfig, addDirs: this.d.addDirs?.(rec), settingsJson: JSON.stringify(settings) });
    rmSync(termLedgerPath(rec.id), { force: true }); // a new child, a new ledger: earlier workers come from `carried`
    const env = { ...(this.d.env ?? process.env), [HOST_SESSION_ENV]: rec.id };
    const pty = (this.d.ptySpawn ?? PtyProcess.spawn)([...this.d.claudeBin, ...argv], { cwd: rec.cwd, env, cols: TERMINAL_COLS, rows: TERMINAL_ROWS });
    const carried = this.lastWorkers.get(rec.id) ?? this.newWorkers(rec.id);
    const workers = new TerminalWorkers({ managerId: rec.id, log: this.log, ...(this.d.findTranscript ? { transcriptOf: this.d.findTranscript } : {}) });
    const t: TermLive = {
      pty, workers, carried, ready: false, queue: [], queued: 0, holder: null, working: false, sent: false, ledgerAt: 0,
      activeAt: this.now().getTime(), stopReason: null, dataCbs: new Set(), exitCbs: new Set(),
    };
    this.terms.set(rec.id, t);
    this.lastWorkers.set(rec.id, carried);
    Object.assign(rec, { pid: pty.pid, exit: null });
    pty.onData((d) => this.onOutput(t, d));
    pty.onExit((exit) => this.onTermExit(rec, t, exit));
    if (!this.ledgerTimer) {
      this.ledgerTimer = setInterval(() => this.ledgerTick(), TERMINAL_LEDGER_POLL_MS);
      this.ledgerTimer.unref?.();
    }
    this.setStatus(rec, "waiting", true);
    return t;
  }

  /** Reap rule (spec §5.4, terminal): nobody holds the keyboard, no turn, no approval, no output, input or ledger line, no busy worker. */
  protected terminalIdle(id: string, now: number): boolean {
    const t = this.terms.get(id);
    if (!t || t.holder !== null || t.working || this.pendingFor(id).length) return false;
    if (now - t.activeAt < this.d.settings.hostIdleSuspendMin * 60_000) return false;
    const busyMs = workerBusyMaxMs(this.d.settings);
    return !t.workers.list().some((w) => (w.status === "running" || w.status === "stopping") && now - Date.parse(w.startedAt) < busyMs);
  }

  protected termRefresh(rec: ManagerRecord): void {
    const t = this.terms.get(rec.id);
    if (t) this.setStatus(rec, this.pendingFor(rec.id).length ? "needs_you" : t.working ? "working" : "waiting");
  }

  /** Raw input, held until the first frame. False when the hold queue would overflow or the PTY closed. */
  protected input(t: TermLive, bytes: Uint8Array | string): boolean {
    const b = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
    t.activeAt = this.now().getTime();
    if (t.ready) return t.pty.write(b);
    if (t.queued + b.byteLength > TERMINAL_HOLD_MAX_BYTES) return false;
    t.queue.push(b.slice());
    t.queued += b.byteLength;
    return true;
  }

  private onOutput(t: TermLive, d: Uint8Array): void {
    t.activeAt = this.now().getTime();
    if (!t.ready) {
      t.ready = true; // raw mode is on once the TUI paints
      for (const q of t.queue.splice(0)) t.pty.write(q);
      t.queued = 0;
    }
    if (t.dataCbs.size) emit(t.dataCbs, Buffer.from(d).toString("base64"));
  }

  /** Resolves with the approval once answered, after broadcasting the answer and refreshing the status. */
  private settled(rec: ManagerRecord, a: Approval): Promise<Approval> {
    return this.d.approvals.wait(a.id).then((done) => {
      this.d.onEvent({ type: "resolved", managerId: rec.id, approvalId: done.id, decision: done.resolution ?? done.status, by: done.by ?? "" });
      this.termRefresh(rec);
      return done;
    });
  }

  private readLedger(id: string, t: TermLive): LedgerLine[] {
    const path = termLedgerPath(id);
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw new Error(`read terminal ledger ${path}: ${msg(err)}`, { cause: err });
    }
    const lines = text.split("\n").slice(0, -1); // the last piece is empty or still being written
    const out: LedgerLine[] = [];
    for (; t.ledgerAt < lines.length; t.ledgerAt++) {
      try {
        out.push(JSON.parse(lines[t.ledgerAt]!) as LedgerLine);
      } catch (err) {
        this.log(`terminal ledger ${path} line ${t.ledgerAt + 1} skipped: ${msg(err)}`);
      }
    }
    return out;
  }

  private applyLedger(rec: ManagerRecord, t: TermLive): void {
    t.workers.list(); // applies subagent lines, which keeps the drain file current
    const lines = this.readLedger(rec.id, t);
    if (!lines.length) return;
    t.activeAt = this.now().getTime();
    rec.lastEventAt = this.now().toISOString();
    for (const l of lines) {
      if (l.ev === "prompt") t.working = true;
      else if (l.ev === "stop") this.turnEnded(rec, t);
      else if (l.ev === "notify" && l.kind === "permission_prompt") this.addWaiting(rec);
    }
    this.termRefresh(rec);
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

  private clearWaiting(rec: ManagerRecord): void {
    for (const a of this.pendingFor(rec.id)) if (a.kind === "terminal") this.d.approvals.resolve(a.id, { decision: "deny", by: BY_TERMINAL });
  }

  /** Workers the next child (or host run) carries on: the carried ones plus this child's resumable ones; running ones ended by the host. */
  private carryOn(id: string, t: TermLive): void {
    const ended = t.workers.list().flatMap((v): CarriedWorker[] => {
      const view = v.status === "running" || v.status === "stopping" ? { ...v, status: "stopped" as const, by: "host" as const } : v;
      const brief = canResume(view) ? t.workers.brief(v.taskId) : null;
      return brief ? [{ view, brief }] : [];
    });
    if (this.lastWorkers.get(id) !== t.carried) return; // forgotten
    const next = this.newWorkers(id);
    next.importCarried([...t.carried.exportCarried(), ...ended]);
    this.lastWorkers.set(id, next);
    this.saveWorkers(id);
  }

  private onTermExit(rec: ManagerRecord, t: TermLive, exit: Exit): void {
    if (this.terms.get(rec.id) === t) this.terms.delete(rec.id);
    if (!this.terms.size && this.ledgerTimer) {
      clearInterval(this.ledgerTimer);
      this.ledgerTimer = null;
    }
    this.guard(rec.id, "carrying workers on", () => this.carryOn(rec.id, t));
    this.guard(rec.id, "removing the drain file", () => t.workers.dispose());
    const pending = this.pendingFor(rec.id);
    for (const a of pending) {
      this.d.approvals.resolve(a.id, a.kind === "terminal" ? { decision: "deny", by: BY_TERMINAL } : { decision: "deny", by: "host", message: STOPPED_MESSAGE });
    }
    const { status, record } = exitRecord(exit, t.stopReason, this.now());
    emit(t.exitCbs, record.reason);
    if (!this.state.managers.includes(rec)) return; // forgotten: no status, no crash recovery
    Object.assign(rec, { exit: record, pid: null });
    this.setStatus(rec, status, true);
    this.runExitHooks(rec, exit, { openCalls: [], ring: new Ring(), turnOpen: t.working, pendingApprovals: pending.length, sent: t.sent });
  }
}
