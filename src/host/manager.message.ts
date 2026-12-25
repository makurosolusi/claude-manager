import { promptWords } from "../attachments/picture.marks.ts";
import { denyAllBut, dropMessageLock, markNoOrder, MESSAGE_DENY, messageTools, ownerWordsRead, READ_ONLY_NOTE, READ_TOOLS, readMessageLock, writeMessageLock, type MessageLock } from "../policy/message.lock.ts";
import type { UiEvent } from "./chat.events.ts";
import { within } from "./chat.lines.ts";
import type { ChatProcess } from "./chat.process.ts";
import type { PermissionRequest } from "./chat.permission.ts";
import { stoppedExit } from "./drive.rules.ts";
import { sleepSpawnSettings } from "./host.sleep.ts";
import type { ManagerRecord } from "./host.types.ts";
import type { LiveChild as Live } from "./manager.types.ts";
import { RegistrySwitch } from "./manager.switch.ts";
import { workerBusyMaxMs } from "./manager.worker.busy.ts";

// Message turns (#294): a message from another device reaches the manager in its own session, as a turn of its own in which it can
// answer and nothing else. Two layers shut its tools and each holds alone: the lock file every tool call's hook reads
// (message.lock.ts), and deny rules laid over the live Claude Code process (`apply_flag_settings`), which need no hook. Both stand
// before the text is sent. Central only reads: for it both also shut peer_send (#326). The turn never shares anything: a pending note stays pending, a running turn is waited out, and the owner's
// own words end it (`leaveMessageTurn`).

/**
 * How a message turn went. "busy": not now, ask again. "unable": this manager can't take one (a terminal, crashed, no lock).
 * "cut": the owner's own message came first. "failed": it began and did not end well (an error, a stop, the time limit).
 */
export type MessageOutcome = "answered" | "busy" | "unable" | "cut" | "failed";
export interface MessageTurn extends Pick<MessageLock, "thread" | "msgs"> { text: string }

/** A message turn that takes longer is interrupted: it can only write a reply. */
export const MESSAGE_TURN_MAX_MS = 3 * 60_000;
/** How long an interrupted message turn may take to end before its child is stopped. */
const MESSAGE_END_WAIT_MS = 10_000;
/** A child that was just started answers a control request only once it is up. */
const LOCK_ACK_MS = 20_000;
/** After a restart autopilot resumes the managers it cut (BOOT_WAKE_MS, 30 s): they get that turn before a message. */
const RESTART_GRACE_MS = 2 * 60_000;
const NOT_NOW = "You are answering a message from another device: only peer_send, peer_read and peer_ask_owner work in this turn.";
/** The deny rules of Central's message turn: MESSAGE_DENY and peer_send. Here, not beside it: no hook needs them. */
export const READ_DENY: readonly string[] = denyAllBut(READ_TOOLS);
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Kept on the live child while its message turn runs, until both layers are off again. */
export interface OpenMessage {
  turn: string;
  /** The turn was read by Claude Code: from then on the next turn end is this turn's. */
  seen: boolean;
  /** The owner's message is waiting for it to end. */
  yielding: boolean;
  /** The text was written to the child; before that there is nothing to interrupt. */
  sent: boolean;
  /** Central's: it reads and does not answer. */
  readOnly?: boolean;
  /** Set once the locks are being taken off: what the turn came to. */
  outcome?: MessageOutcome;
  timer: ReturnType<typeof setTimeout>;
  ended: Promise<MessageOutcome>;
  settle: (o: MessageOutcome) => void;
}

export abstract class RegistryMessage extends RegistrySwitch {
  /** "Don't ask" lent for the owner's task (manager.lend.ts) is not for a message: off before its text, on again after it. False: not confirmed off. */
  protected async strictForMessage(_rec: ManagerRecord, _live: Live): Promise<boolean> { return true; }
  protected async looseAfterMessage(_rec: ManagerRecord, _live: Live): Promise<void> {}

  /** True from the moment the lock is set until it is off again. */
  inMessageTurn(id: string): boolean {
    return this.live.get(id)?.message !== undefined;
  }

  /** Idle enough for a turn of its own. A background shell may run on; a worker may not, since the deny rules would reach it too. */
  private freeForMessage(rec: ManagerRecord): boolean {
    const l = this.live.get(rec.id);
    if (!l) {
      const cut = rec.exit?.reason === "host-restart" && rec.pinned && this.now().getTime() - Date.parse(rec.exit.at) < RESTART_GRACE_MS;
      return !rec.resumeAt && !cut;
    }
    if (l.message || l.turnOpen || l.agents.size || this.pendingFor(rec.id).length || l.child.openToolCalls().length) return false;
    return !l.workers.busy(this.now().getTime(), workerBusyMaxMs(this.d.settings)) || !l.workers.list().some((w) => w.status === "running" || w.status === "stopping");
  }

  /**
   * Gives manager `id` one message turn and resolves when it is over. `started` runs once, right before the text is written. Never
   * throws for a manager that can't take it: that is "unable", and the caller uses the reply desk.
   */
  async messageTurn(id: string, m: MessageTurn, started: () => void = () => undefined): Promise<MessageOutcome> {
    const can = (rec: ManagerRecord | undefined): "busy" | "unable" | null =>
      !rec || rec.mode === "terminal" || rec.unattended || (rec.status === "exited" && !this.live.has(id)) ? "unable" : this.closing || !this.freeForMessage(rec) ? "busy" : null;
    const find = () => this.state.managers.find((x) => x.id === id);
    const early = can(find());
    if (early) return early;
    let open: OpenMessage | "busy" | "unable";
    try {
      open = await this.locks.withWriter(id, async () => {
        const no = can(find());
        if (no) return no;
        const rec = find()!;
        // Waking it clears the exit record Drive reads.
        if (stoppedExit(rec)) rec.ownerStopHeld = true;
        else if (rec.exit?.reason === "host-stop") rec.hostStopHeld = true;
        const live = await this.ensureLive(rec);
        const turn = crypto.randomUUID();
        writeMessageLock(id, { turn, thread: m.thread, msgs: m.msgs, at: this.now().getTime(), ...(rec.central ? { readOnly: true as const } : {}) });
        const o = this.openMessage(rec, live, turn);
        if (!(await this.strictForMessage(rec, live))) {
          this.log(`manager ${id}: no message turn: its own permission mode was not confirmed`);
          await this.liftMessage(rec, live, "failed", "refused");
          return "unable";
        }
        const set =await live.child.applyFlagSettings({ permissions: { ...this.ownPermissions(rec), deny: rec.central ? READ_DENY : MESSAGE_DENY } }, this.ackMs());
        if (set !== "applied" || live.turnOpen || o.yielding || this.live.get(id) !== live) {
          this.log(`manager ${id}: no message turn: ${set === "applied" ? "it got other work meanwhile" : `Claude Code did not take the deny rules (${set})`}`);
          await this.liftMessage(rec, live, "failed", set);
          return set === "applied" ? "busy" : "unable";
        }
        started();
        this.recordApp(rec, m.text);
        o.sent = true;
        rec.afterMessage = true; // nothing to continue after it: Drive leaves the manager alone until its next real turn
        markNoOrder(id); // for the turns after this one that the owner does not write
        live.child.send(m.text, turn); // not `sendLive`: the project brain and the outage note belong to the next real turn
        Object.assign(live, { turnOpen: true, activeAt: this.now().getTime() });
        this.refreshStatus(rec, live);
        return o;
      });
    } catch (err) {
      this.log(`manager ${id}: message turn not started: ${msg(err)}`);
      const live = this.live.get(id);
      if (live?.message) await this.liftMessage(this.get(id), live, "failed");
      return "unable";
    }
    return typeof open === "string" ? open : open.ended;
  }

  private ackMs = (): number => this.d.timeouts?.setPermissionModeAckMs ?? LOCK_ACK_MS;

  /** What the flag settings say about permissions without a message turn (sleep mode, an unattended machine); null for nothing. */
  private ownPermissions(rec: ManagerRecord): object | null {
    return sleepSpawnSettings(this.d.loadSnapshot(), rec.cwd, this.now(), this.log)?.permissions ?? null;
  }

  private openMessage(rec: ManagerRecord, live: Live, turn: string, seen = false): OpenMessage {
    const { promise, resolve } = Promise.withResolvers<MessageOutcome>();
    const timer = setTimeout(() => {
      this.log(`manager ${rec.id}: message turn stopped after ${MESSAGE_TURN_MAX_MS / 60_000} min`);
      void this.endMessage(rec, live);
    }, MESSAGE_TURN_MAX_MS);
    timer.unref();
    return (live.message = { turn, seen, yielding: false, sent: seen, readOnly: rec.central, timer, ended: promise, settle: resolve });
  }

  /** Interrupts the running message turn and waits until it is off; a child that does not end it is stopped. */
  private async endMessage(rec: ManagerRecord, live: Live): Promise<void> {
    const m = live.message;
    if (!m) return;
    if (!m.sent) return void (await m.ended); // `messageTurn` sees `yielding` and sends nothing
    await this.interrupt(rec.id, { by: "host", rule: "message-turn" }).catch((err: unknown) => this.log(`manager ${rec.id}: interrupting its message turn failed: ${msg(err)}`));
    if ((await within(m.ended, MESSAGE_END_WAIT_MS)) !== "timeout") return;
    this.log(`manager ${rec.id}: its message turn did not end after the interrupt; stopping the child`);
    await this.stopChild(live);
    await m.ended;
  }

  private stopChild = (live: Live): Promise<unknown> => Object.assign(live, { stopReason: "reaped" as const }).child.stop();

  /** Before any other turn: the owner's own words end a running message turn at once, everything else waits for it. */
  protected override async leaveMessageTurn(id: string, owner: boolean): Promise<void> {
    for (let live = this.live.get(id); live?.message; live = this.live.get(id)) {
      const m = live.message;
      if (owner && !m.yielding) {
        m.yielding = true;
        await this.endMessage(this.get(id), live);
      } else await m.ended;
    }
  }

  /** A lock file without a message turn would shut the next turn's tools: no turn starts over one. */
  protected override clearStaleLock(id: string): void {
    if (!this.inMessageTurn(id)) this.guard(id, "removing a left-over message lock", () => dropMessageLock(id));
  }

  protected override onMessageEvent(rec: ManagerRecord, live: Live, e: UiEvent): void {
    // Claude Code joins queued messages into one prompt, which the hook cannot match: his words also count once they are read.
    const read = e.type === "lifecycle" && e.state === "started" ? live.waits?.get(e.commandUuid) : undefined;
    if (read !== undefined) this.guard(rec.id, "ending the message sign", () => ownerWordsRead(rec.id, promptWords(read, rec.id)));
    const m = live.message;
    if (!m) return;
    if ((e.type === "user" && e.uuid === m.turn) || (e.type === "lifecycle" && e.commandUuid === m.turn && e.state === "started")) m.seen = true;
    if (e.type !== "turn_end" || !(e.userMessageUuid && m.turn ? e.userMessageUuid === m.turn : m.seen)) return;
    void this.liftMessage(rec, live, m.yielding ? "cut" : e.isError || e.cut ? "failed" : "answered");
  }

  /** The child is gone and its deny rules with it: only the file is left to remove. True when it ended in a message turn. */
  protected override onMessageExit(rec: ManagerRecord, live: Live): boolean {
    const m = live.message;
    if (!m) return false;
    this.closeMessage(rec, live, m, m.outcome ?? (m.yielding ? "cut" : "failed"));
    return true;
  }

  /**
   * Both layers off, then the outcome is told. The deny rules go first: when Claude Code does not confirm that, its child is stopped, so
   * the next turn starts a fresh one with every tool. `set`: what became of setting them.
   */
  private async liftMessage(rec: ManagerRecord, live: Live, outcome: MessageOutcome, set: "applied" | "refused" | "unknown" = "applied"): Promise<void> {
    const m = live.message;
    if (!m || m.outcome) return;
    m.outcome = outcome;
    try {
      const off = set === "refused" ? "applied" : set === "unknown" ? "unknown" : await live.child.applyFlagSettings({ permissions: this.ownPermissions(rec) }, this.ackMs());
      if (off !== "applied" && this.live.get(rec.id) === live) {
        this.log(`manager ${rec.id}: the message turn's deny rules are not confirmed off (${off}); its child is stopped`);
        await this.stopChild(live);
      }
      await this.looseAfterMessage(rec, live);
    } catch (err) {
      this.log(`manager ${rec.id}: ending its message turn failed: ${msg(err)}; its child is stopped`);
      await this.stopChild(live);
    }
    this.closeMessage(rec, live, m, outcome);
  }

  private closeMessage(rec: ManagerRecord, live: Live, m: OpenMessage, outcome: MessageOutcome): void {
    if (live.message !== m) return; // the exit already did
    clearTimeout(m.timer);
    live.message = undefined;
    this.guard(rec.id, "removing the message lock", () => dropMessageLock(rec.id));
    this.persist();
    m.settle(outcome);
  }

  /** A child the previous host handed over: its message turn goes on, or its lock is taken off now. */
  protected override adoptMessage(rec: ManagerRecord, live: Live): void {
    const lock = readMessageLock(rec.id);
    if (!lock) return;
    this.guard(rec.id, "writing the message sign", () => markNoOrder(rec.id)); // the older host may have written none
    this.openMessage(rec, live, lock === "broken" ? "" : lock.turn, true);
    if (!live.turnOpen) queueMicrotask(() => void this.liftMessage(rec, live, "failed"));
  }

  /** In a message turn the host answers every permission question itself; the owner is never asked for one. */
  protected override answerInMessage(live: Live, child: ChatProcess, req: PermissionRequest): boolean {
    if (!live.message) return false;
    const { readOnly } = live.message;
    const ok = !req.agentId && messageTools(readOnly).includes(req.toolName);
    child.answerPermission(req.requestId, ok ? { behavior: "allow" } : { behavior: "deny", message: readOnly ? READ_ONLY_NOTE : NOT_NOW });
    return true;
  }
}
