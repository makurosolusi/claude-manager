import { CliError } from "../cli.error.ts";
import type { PermissionMode } from "../policy/policy.types.ts";
import type { UiEvent } from "./chat.events.ts";
import { processCommand } from "./crash.recovery.ts";
import { flushState } from "./host.state.ts";
import type { CutBy, ManagerRecord } from "./host.types.ts";
import type { LiveChild as Live } from "./manager.types.ts";
import { typedEffort } from "./manager.effort.ts";
import { SETTINGS_ACK_MS } from "./chat.timeouts.ts";
import { SHUTTING_DOWN_MESSAGE } from "./manager.lifecycle.ts";
import { RegistryMessage } from "./manager.message.ts";
import { BYPASS_RISK } from "./manager.spawn.ts";
import { lent, timeUp, type ModeAnchor, type ModeBackWhy } from "./task.mode.ts";

// Lending "Don't ask" to a chat for one task (task.mode.ts has the rules). The note is on disk before Claude Code is told, and it counts
// only once Claude Code took the mode; going back happens the other way round. A chat that can't be told to go back is stopped.

const LOOSE = "bypassPermissions" as const;
/** At most this often the time a chat last worked is written down. */
const ACTIVE_STEP_MS = 60_000;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

export type ModeSet = { manager: ManagerRecord; applied: "live" | "next-start"; reason?: string };

export abstract class RegistryLend extends RegistryMessage {
  /** Puts the chat in "Don't ask" for one task. 404; 409 without `confirm`, for a terminal, when it never asks anyway, or when Claude Code does not take it. */
  async lendMode(id: string, by: string, confirm: boolean, anchor: () => ModeAnchor): Promise<ModeSet> {
    this.get(id);
    return this.locks.withWriter(id, async () => {
      const r = this.get(id);
      if (!confirm) throw new CliError(`Not changed. ${BYPASS_RISK} Confirm to use it (confirm: true).`, 1, "conflict");
      if (r.mode !== "chat" || r.unattended) throw new CliError(`"Don't ask" for one task works only in a chat`, 1, "conflict");
      if (r.modeTask) throw new CliError(`This chat is already in "Don't ask" for a task`, 1, "conflict");
      const live = this.live.get(id);
      if (live?.message) throw new CliError("It is answering a message from another device. Try again in a moment", 1, "conflict");
      // A failed turn may be sent once more by the host, so that one counts as not over yet.
      if (r.otherWork && (r.note || r.lastTurnOk === false || (live && !this.isQuiet(id, live)))) throw new CliError("It is on something that did not come from you. Wait until that is done, or send it a message first, then try again", 1, "conflict");
      delete r.otherWork;
      const back = (live?.child.mode as PermissionMode | undefined) || this.ownMode(r);
      if (back === LOOSE || r.permissionMode === LOOSE) throw new CliError("This chat already works without asking", 1, "conflict");
      const now = this.now().getTime();
      r.modeTask = { ...anchor(), at: now, active: now, back, ...(live ? {} : { on: true as const }) };
      delete r.modeBack;
      try {
        this.saveNow();
      } catch (err) {
        delete r.modeTask;
        throw new CliError(`Not changed: the mode to go back to could not be saved (${msg(err)})`, 1, "conflict");
      }
      const out = await live?.child.setPermissionMode(LOOSE);
      if (out && !out.applied) {
        await this.returnLocked(r, "refused");
        delete r.modeBack; // it never began, and he sees why
        this.setStatus(r, r.status, true);
        throw new CliError(`Claude Code would not switch to ${LOOSE}: ${out.refused ?? out.reason}`, 1, "conflict");
      }
      r.modeTask.on = true;
      this.setStatus(r, r.status, true);
      this.log(`manager ${id}: permission mode ${LOOSE} for one task (by ${by}), then back to ${back}`);
      return { manager: { ...r }, applied: live ? "live" : "next-start" };
    });
  }

  /** Ends the loans that are over; `over` says why a chat's request is (null while it goes on). Runs at boot and at every tick. */
  async lendTick(over: (id: string, working: boolean) => ModeBackWhy | null): Promise<void> {
    const now = this.now().getTime();
    for (const { id, modeTask } of this.state.managers.filter((m) => m.modeTask)) {
      const live = this.live.get(id);
      const working = !!live && !live.message && !this.pendingFor(id).length && !this.isQuiet(id, live);
      if (working && !modeTask!.ended && now - modeTask!.active >= ACTIVE_STEP_MS && timeUp(modeTask!, now) === null) {
        modeTask!.active = now;
        this.persist();
      }
      await this.returnMode(id, (rec) => {
        const m = rec.modeTask!;
        return m.ended ?? (!m.on || rec.mode !== "chat" ? "unclear" : timeUp(m, now) ?? over(id, working));
      }).catch((err: unknown) => this.log(`manager ${id}: going back from "Don't ask" failed, tried again soon: ${msg(err)}`));
    }
  }

  /** Under the lock, so a loan being given is never judged half way. */
  private async returnMode(id: string, why: (rec: ManagerRecord) => ModeBackWhy | null): Promise<void> {
    await this.locks.withWriter(id, async () => {
      const rec = this.state.managers.find((m) => m.id === id);
      const is = rec?.modeTask && why(rec);
      if (rec && is) await this.returnLocked(rec, is);
    });
  }

  /** Call under the writer lock. The chat is back in its own mode, or stopped, before the note goes. */
  protected async returnLocked(rec: ManagerRecord, why: ModeBackWhy): Promise<void> {
    const m = rec.modeTask;
    if (!m) return;
    m.ended ??= why;
    this.guard(rec.id, "saving the end of its task mode", () => this.saveNow());
    if (this.closing) return; // the next host does it: the child is on its way there
    const live = this.live.get(rec.id);
    if (live) await this.strictChild(rec, live, m.back);
    delete rec.modeTask;
    rec.modeBack = { at: this.now().getTime(), why: m.ended, to: m.back };
    this.setStatus(rec, rec.status, true);
    this.log(`manager ${rec.id}: back to permission mode ${m.back} (${m.ended})`);
  }

  private async strictChild(rec: ManagerRecord, live: Live, back: PermissionMode): Promise<void> {
    const out = await live.child.setPermissionMode(back);
    if (out.applied || this.live.get(rec.id) !== live) return;
    this.log(`manager ${rec.id}: not confirmed back in ${back} (${out.reason}); its child is stopped`);
    await Object.assign(live, { stopReason: "reaped" as const }).child.stop();
  }

  /** The mode this chat's record, preset or settings name; what nothing names is the strict one. */
  private ownMode(rec: ManagerRecord): PermissionMode {
    return rec.permissionMode || this.d.permissionMode?.(rec) || this.d.settingsMode?.(rec) || "default";
  }

  /** A child taken over from the previous host in "Don't ask" that no loan or own mode explains, as after a lost state.json: back, or stopped. */
  protected override adoptMessage(rec: ManagerRecord, live: Live): void {
    super.adoptMessage(rec, live);
    void this.locks.withWriter(rec.id, async () => { // it is adopted under this lock, so this runs right after
      const back = this.ownMode(rec);
      if (rec.modeTask || back === LOOSE || this.live.get(rec.id) !== live) return;
      // Before its first turn it never said its mode: its command line does.
      if (live.child.mode ? live.child.mode !== LOOSE : !(processCommand(live.child.pid) ?? LOOSE).includes(LOOSE)) return;
      this.log(`manager ${rec.id}: its child was taken over in "Don't ask" without a reason on record; back to ${back}`);
      await this.strictChild(rec, live, back);
    }).catch((err: unknown) => this.log(`manager ${rec.id}: putting its child back in its own mode failed: ${msg(err)}`));
  }

  /** Marks a loan as over before anything else happens; the note itself goes with `returnMode`. */
  protected endLoan(id: string, why: ModeBackWhy): boolean {
    const m = this.state.managers.find((x) => x.id === id)?.modeTask;
    if (!m) return false;
    m.ended ??= why;
    this.guard(id, "saving the end of its task mode", () => this.saveNow());
    return true;
  }

  protected finishLoan(id: string): Promise<void> {
    return this.returnMode(id, (rec) => rec.modeTask!.ended ?? null);
  }

  /** Its work went to another chat: a loan of this one is over now. */
  async leaveLoan(id: string): Promise<void> {
    if (this.endLoan(id, "unclear")) await this.finishLoan(id);
  }

  /** The owner's Stop on the running turn ends the loan too: he stopped what it was given for. */
  override async interrupt(id: string, by: CutBy): Promise<void> {
    const had = by.by === "owner" && this.endLoan(id, "stopped");
    await super.interrupt(id, by);
    if (had) await this.finishLoan(id);
  }

  /**
   * A turn that is not his (a friend's request, a job, a reminder, a wake), or that has one waiting ahead of it, ends the loan before a
   * child is started or told: it may never run in "Don't ask", nor keep it alive. Thrown = the turn is not sent.
   */
  protected override async beforeWork(rec: ManagerRecord, his: boolean): Promise<void> {
    if (his && !(rec.note && rec.otherWork)) {
      const live = this.live.get(rec.id);
      if (!live || this.isQuiet(rec.id, live)) delete rec.otherWork;
      return;
    }
    rec.otherWork = true;
    await this.returnLocked(rec, "unclear");
    if (rec.modeTask) throw new CliError(SHUTTING_DOWN_MESSAGE, 1, "conflict"); // the host is closing, and the mode stays with the child
  }

  protected override async strictForMessage(rec: ManagerRecord, live: Live): Promise<boolean> {
    return !rec.modeTask || (await live.child.setPermissionMode(rec.modeTask.back)).applied;
  }

  /** The check and the write are one step, so a loan that ends meanwhile always has the last word. */
  protected override async looseAfterMessage(rec: ManagerRecord, live: Live): Promise<void> {
    if (!lent(rec, this.now().getTime()) || this.live.get(rec.id) !== live) return;
    if ((await live.child.setPermissionMode(LOOSE)).applied || !this.endLoan(rec.id, "unclear")) return;
    void this.finishLoan(rec.id).catch((err: unknown) => this.log(`manager ${rec.id}: ending its task mode failed, tried again soon: ${msg(err)}`));
  }

  /**
   * Sets (null clears) the owner's effort level under the lock. A live chat child takes it at once (`apply_flag_settings`); a terminal
   * child, no child, a refusal or no ack keeps it for the next start (`--effort`). Persisted either way. 404; 409 shutdown.
   */
  async setEffort(id: string, effort: string | null, by: string): Promise<{ manager: ManagerRecord; applied: "live" | "next-start" }> {
    this.get(id);
    return this.locks.withWriter(id, async () => {
      const r = this.get(id);
      const chat = this.live.get(id);
      const set = await chat?.child.applyFlagSettings({ effortLevel: effort }, this.d.timeouts?.settingsAckMs ?? SETTINGS_ACK_MS);
      const applied = set === "applied" ? "live" : "next-start";
      if (effort) r.effort = effort;
      else delete r.effort;
      delete r.effortNow;
      this.setStatus(r, r.status, true); // persists and pushes the record
      this.log(`manager ${id}: effort ${effort ?? "auto"} (by ${by}; ${applied})`);
      if (chat) this.askEffort(r, chat);
      return { manager: { ...r }, applied };
    });
  }

  /** Asks after the child's first `init`; a `/effort` or `/model` of his is taken over once its turn ended. */
  private followEffort(rec: ManagerRecord, live: Live, e: UiEvent): void {
    if (e.type === "meta" && !live.effortAsked) {
      live.effortAsked = true;
      return this.askEffort(rec, live);
    }
    if (e.type !== "turn_end") return;
    const uuid = e.userMessageUuid ?? live.child.mapState.turn;
    const text = uuid ? live.slash?.get(uuid) : undefined;
    if (!uuid || text === undefined) return;
    live.slash!.delete(uuid);
    const typed = e.isError ? undefined : typedEffort(text);
    if (typed !== undefined) {
      if (typed) rec.effort = typed;
      else delete rec.effort;
      this.setStatus(rec, rec.status, true);
      this.log(`manager ${rec.id}: effort ${typed ?? "auto"} (typed in the chat)`);
    }
    this.askEffort(rec, live);
  }

  /** Reads what the child really uses into `effortNow`, in the background: nothing waits for it. */
  protected askEffort(rec: ManagerRecord, live: Live): void {
    void live.child.appliedEffort().then((level) => {
      if (this.live.get(rec.id) !== live || rec.effortNow === (level ?? undefined)) return;
      if (level) rec.effortNow = level;
      else delete rec.effortNow;
      this.setStatus(rec, rec.status, true);
    }).catch((err: unknown) => this.log(`manager ${rec.id}: keeping its effort level failed: ${msg(err)}`));
  }

  /** A child that starts without the lent mode (Claude Code's settings turn it off) ends the loan. */
  protected override onMessageEvent(rec: ManagerRecord, live: Live, e: UiEvent): void {
    const message = live.message !== undefined; // it runs in the chat's own mode, and says so
    super.onMessageEvent(rec, live, e);
    this.followEffort(rec, live, e);
    if (message || e.type !== "meta" || !e.permissionMode || e.permissionMode === LOOSE || !rec.modeTask?.on || !this.endLoan(rec.id, "refused")) return;
    void this.finishLoan(rec.id).catch((err: unknown) => this.log(`manager ${rec.id}: ending its task mode failed, tried again soon: ${msg(err)}`));
  }

  protected saveNow(): void {
    this.persist();
    if (!this.d.save) flushState();
  }
}
