import { rmSync } from "node:fs";
import { claudeArgv, withClaudeDir } from "../claude/claude.bin.ts";
import { CliError } from "../cli.error.ts";
import { termSettings } from "../install/term.hooks.ts";
import { usableMode } from "../policy/preset.facts.ts";
import { sleepSpawnSettings, withSleepSettings } from "./host.sleep.ts";
import { BY_TERMINAL } from "./approvals.ts";
import { emit, type Exit } from "./chat.lines.ts";
import { Ring } from "./chat.ring.ts";
import { HOST_AGENT_ENV, HOST_SESSION_ENV } from "./host.owned.ts";
import type { ManagerRecord } from "./host.types.ts";
import { SHUTTING_DOWN_MESSAGE, STOPPED_MESSAGE, workerBusyMaxMs } from "./manager.lifecycle.ts";
import { exitRecord, TODO_TOOLS_DEFAULT, writeMcpConfig } from "./manager.spawn.ts";
import { RegistryConnection } from "./manager.connection.ts";
import { TERMINAL_LEDGER_POLL_MS } from "./manager.terminal.ledger.ts";
import type { ModLaunch, TerminalHandle, TermLive } from "./manager.types.ts";
import { ptyArgv } from "./pty.argv.ts";
import { nameSession, SESSION_NAME_ENV, SESSION_NAME_ID_ENV } from "./session.name.ts";
import { PtyProcess } from "./pty.process.ts";
import { termLedgerPath } from "./term.paths.ts";
import { canResume } from "./workers.control.ts";
import { TerminalWorkers } from "./workers.ledger.ts";
import type { CarriedWorker } from "./workers.types.ts";

export { bracketedPaste, sanitizePaste } from "./manager.terminal.paste.ts";
export { ANSWERED_IN_TERMINAL, TERMINAL_LEDGER_POLL_MS, TERMINAL_QUIET_IDLE_MS, TERMINAL_WAITING_TEXT } from "./manager.terminal.ledger.ts";

// Terminal-mode managers (v0.6.2): the claude TUI on a PTY. The host can't read its turns, so the hook ledger drives
// status (manager.terminal.ledger.ts); this layer owns the PTY: spawn, input hold, keyboard, idle, exit.

/** Size of a new terminal until a viewer resizes it. */
export const TERMINAL_COLS = 120;
export const TERMINAL_ROWS = 40;
/** Input held before the TUI's first frame (spike S8); past it, input is refused. */
export const TERMINAL_HOLD_MAX_BYTES = 256 * 1024;

/** The registry layer that owns terminal children: spawn, input hold, keyboard, idle reap and exit. */
export abstract class TerminalChildren extends RegistryConnection {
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
        if (t.holder === by) t.holderAt = this.now().getTime();
        this.clearWaiting(rec);
        return true;
      },
      resize: (cols, rows, by) => free(by) && (t.pty.resize(cols, rows), true),
      take: (by, on) => {
        const holder = on ? by : t.holder === by ? null : t.holder;
        if (on) t.holderAt = this.now().getTime();
        if (holder !== t.holder) this.d.onEvent({ type: "pty.keyboard", managerId: id, holder: (t.holder = holder) });
        if (holder === null && t.held) this.flushHeld(id);
        return holder;
      },
      keyboardHolder: () => t.holder,
    };
  }

  /** Call under the writer lock with a cap slot and the resolved `mod` (`modFor`). 409 once the host is shutting down. */
  protected spawnTerminal(rec: ManagerRecord, mode: "new" | "resume", mod: ModLaunch | null): TermLive {
    if (this.closing) throw new CliError(SHUTTING_DOWN_MESSAGE, 1, "conflict");
    const mcpConfig = writeMcpConfig(rec.id, this.d.mcpServer);
    const sleep = sleepSpawnSettings(this.d.loadSnapshot(), rec.cwd, this.now(), this.log);
    const settings = withSleepSettings(termSettings(process.execPath, rec.agent, { permissionRelay: true, approvalTimeoutMin: this.d.settings.approvalTimeoutMin }), sleep);
    // No --max-budget-usd here (print mode only): the mod's prompt.submit drop gates a terminal child.
    const name = nameSession(rec, mode, []);
    const argv = ptyArgv({ id: rec.sessionId ?? rec.id, mode, ...(mode === "new" ? { name } : {}), agent: rec.agent, model: rec.model, effort: rec.effort, mcpConfig, addDirs: this.d.addDirs?.(rec), settingsJson: JSON.stringify(settings), pluginDir: mod?.pluginDir, permissionMode: usableMode(rec.cwd, this.d.permissionMode?.(rec), { model: rec.model, version: rec.claudeVersion }) });
    delete rec.effortNow; // a terminal child cannot be asked
    rmSync(termLedgerPath(rec.id), { force: true }); // a new child, a new ledger: earlier workers come from `carried`
    const bin = claudeArgv(this.d.claudeBin);
    // The connection last, so neither the base nor the mod env can override it (it also stamps `rec.conn`).
    const env = withClaudeDir(bin[0]!, { ...this.connEnv(rec, { ...TODO_TOOLS_DEFAULT, ...(this.d.env ?? process.env), ...mod?.env }), [HOST_SESSION_ENV]: rec.id, [HOST_AGENT_ENV]: rec.agent, [SESSION_NAME_ENV]: name, [SESSION_NAME_ID_ENV]: rec.sessionId ?? rec.id });
    const pty = (this.d.ptySpawn ?? PtyProcess.spawn)([...bin, ...argv], { cwd: rec.cwd, env, cols: TERMINAL_COLS, rows: TERMINAL_ROWS });
    const carried = this.lastWorkers.get(rec.id) ?? this.newWorkers(rec.id);
    const workers = new TerminalWorkers({ managerId: rec.id, log: this.log, ...(this.d.findTranscript ? { transcriptOf: this.d.findTranscript } : {}) });
    const at = this.now().getTime();
    const t: TermLive = {
      pty, workers, carried, ready: false, queue: [], queued: 0, holder: null, holderAt: at, working: false, sent: false, held: false,
      queuedNote: null, activeAt: at, stopReason: null, dataCbs: new Set(), exitCbs: new Set(),
    };
    this.terms.set(rec.id, t);
    this.lastWorkers.set(rec.id, carried);
    Object.assign(rec, { pid: pty.pid, exit: null });
    pty.onData((d) => this.onOutput(rec, t, d));
    pty.onExit((exit) => this.onTermExit(rec, t, exit));
    if (!this.ledgerTimer) {
      this.ledgerTimer = setInterval(() => this.ledgerTick(), TERMINAL_LEDGER_POLL_MS);
      this.ledgerTimer.unref?.();
    }
    this.setStatus(rec, "waiting", true);
    this.persistNow(rec.id);
    return t;
  }

  /**
   * Reap rule (spec §5.4, terminal): no keyboard holder, no turn, no approval, no output, input or ledger line, no busy
   * worker. A holder that typed nothing for one idle window is a closed tab, not a person: it doesn't keep the child up.
   */
  protected terminalIdle(id: string, now: number): boolean {
    const t = this.terms.get(id);
    const window = this.d.settings.hostIdleSuspendMin * 60_000;
    if (!t || this.holderActive(t, now) || t.working || this.pendingFor(id).length) return false;
    if (now - t.activeAt < window) return false;
    return !t.workers.busy(now, workerBusyMaxMs(this.d.settings));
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

  /** The pasted note reached the PTY: clear it from the record, unless a newer note was appended since. */
  protected noteFlushed(rec: ManagerRecord, t: TermLive): void {
    if (t.queuedNote === null) return;
    if (rec.note === t.queuedNote) {
      delete rec.note;
      delete rec.ownerNote;
      delete rec.unread;
    }
    t.queuedNote = null;
    this.persist();
  }

  private onOutput(rec: ManagerRecord, t: TermLive, d: Uint8Array): void {
    t.activeAt = this.now().getTime();
    if (!t.ready) {
      t.ready = true; // raw mode is on once the TUI paints
      for (const q of t.queue.splice(0)) t.pty.write(q);
      t.queued = 0;
      this.guard(rec.id, "clearing the delivered note", () => this.noteFlushed(rec, t));
    }
    if (t.dataCbs.size) emit(t.dataCbs, Buffer.from(d).toString("base64"));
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

  private onTermExit(rec: ManagerRecord, t: TermLive, ptyExit: Exit): void {
    if (this.terms.get(rec.id) === t) this.terms.delete(rec.id);
    if (!this.terms.size && this.ledgerTimer) {
      clearInterval(this.ledgerTimer);
      this.ledgerTimer = null;
    }
    this.guard(rec.id, "carrying workers on", () => this.carryOn(rec.id, t));
    this.guard(rec.id, "removing the drain file", () => t.workers.dispose());
    const pending = this.pendingFor(rec.id);
    for (const a of pending) {
      this.d.approvals.resolve(a.id, a.kind === "terminal" ? { decision: "deny", by: BY_TERMINAL } : { decision: "deny", by: "host", message: STOPPED_MESSAGE }, this.now());
    }
    // The tail is screen content (the conversation): it never reaches state.json (`detail`) or the exit hooks.
    const exit: Exit = { ...ptyExit, stderrTail: "" };
    const { status, record } = exitRecord(exit, t.stopReason, this.now());
    emit(t.exitCbs, record.reason);
    if (!this.state.managers.includes(rec)) return; // forgotten: no status, no crash recovery
    Object.assign(rec, { exit: record, pid: null });
    this.setStatus(rec, status, true);
    // initSeen: a TUI emits no init event, so its absence doesn't make a crash a failed startup.
    this.runExitHooks(rec, exit, { openCalls: [], ring: new Ring(), turnOpen: t.working, pendingApprovals: pending.length, sent: t.sent, initSeen: true });
  }
}
