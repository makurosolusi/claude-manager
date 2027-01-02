import type { ImageBlock } from "./chat.attachments.ts";
import { resendImages } from "./chat.images.ts";
import { rmSync } from "node:fs";
import { CliError } from "../cli.error.ts";
import { HOST_RESTART_NOTE } from "./crash.recovery.ts";
import { markForgotten } from "./host.forgotten.ts";
import { busyError, isBusy, NotWritten } from "./start.line.ts";
import { within } from "./chat.lines.ts";
import type { CutBy, ManagerRecord } from "./host.types.ts";
import { checkCwd, checkCwdShape, checkMessage, mcpConfigPath, newRecord, resumeNotes, type LaunchMode } from "./manager.spawn.ts";
import { MARK_RE } from "../control/message.mark.ts";
import { findTranscript } from "../managers/transcript.read.ts";
import type { TurnTail } from "../managers/turn.parts.ts";
import { dropOrder } from "../policy/policy.orders.ts";
import { moveNoOrder } from "../policy/message.lock.ts";
import { APP_MARK, forgetDelivered, markApp } from "../policy/policy.orders.delivered.ts";
import { bracketedPaste, sanitizePaste, TerminalChildren } from "./manager.terminal.ts";
import type { LiveChild as Live, TermLive, UnansweredTurn } from "./manager.types.ts";
import { assignCallName } from "./manager.animals.ts";
import { nameAvoid } from "./manager.name.avoid.ts";
import { labelFor } from "./manager.label.ts";
import { pinnedFor, reconcilePins, setPin } from "./pins.ts";
import { forgetVault } from "./vault.ts";
import { saveCarried } from "./workers.carry.ts";
import { forgetPastSteps } from "./owner.steps.ts";
import { forgetOwnerWords, noteOwnerWords, ownerWordsOf } from "./owner.words.ts";
import { listWaiting } from "./manager.takeback.ts";

/** Characters a pending note keeps; older text is cut first, so the newest note always survives. */
export const NOTE_MAX_CHARS = 8 * 1024;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
/** Longest wait for a child an interrupt's SIGINT is ending, before the next turn is sent anyway. */
export const INTERRUPT_EXIT_WAIT_MS = 5_000;

/** `note` appended to a pending one (an owner note and a crash note both reach the next turn), capped, newest kept. */
export function appendNote(pending: string | undefined, note: string): string {
  return (pending ? `${pending}\n\n${note}` : note).slice(-NOTE_MAX_CHARS);
}

/** The pending note with `note`, which says how the last child ended: ahead of the messages that child never read, so it is known before them. */
export function noteOfEnd(rec: Pick<ManagerRecord, "note" | "unread">, note: string): string {
  const ahead = `${note}\n\n${rec.note ?? ""}`;
  return rec.note && rec.unread && ahead.length <= NOTE_MAX_CHARS ? ahead : appendNote(rec.note, note);
}

/** Who wrote a turn's text. "app" is the default everywhere: only the host's `send` and `start` verbs carry the owner's words. */
export type TurnFrom = "owner" | "app";

/** The turn to deliver, or null when there is nothing. `app` unless every part is the owner's own words; then it is marked. */
function turnOf(rec: ManagerRecord, note: string | null, text: string | null, from: TurnFrom): { body: string; app: boolean } | null {
  const body = [note, text].filter((s): s is string => !!s).join("\n\n");
  if (!body) return null;
  const app = (!!text && from !== "owner") || (!!note && note !== rec.ownerNote);
  return { body: app ? markApp(body) : body, app };
}

/**
 * Which end of the turn is the message, so the page can draw a note ahead of it apart (turn.parts.ts); it never changes what is
 * delivered or whose turn it is. Undefined for a turn that is the app's alone. `his`: the owner's own channel sent it, and not through the
 * command line, whose messages open with a mark of their own.
 */
function tailOf(text: string | null, from: TurnFrom, ownerTry: boolean): TurnTail | undefined {
  if (!text || (from !== "owner" && !text.startsWith(APP_MARK))) return undefined;
  return { chars: text.length, ...(from === "owner" && ownerTry && MARK_RE.exec(text)?.[1] !== "cli" ? { his: true } : {}) };
}

/**
 * The registry's internals between the child lifecycle and the verbs: launching a record, bringing a child back,
 * delivering a turn with its pending note, cancelling a pending resume and dropping a record.
 */
export abstract class RegistryDelivery extends TerminalChildren {
  /**
   * One turn: a pending note (crash, host restart or owner) goes once, ahead of `text`, then is cleared. `recover { note }`
   * sends the note itself as `text`, so it is not doubled. `text: null` = the note alone, or nothing. A terminal-mode
   * manager gets it as a bracketed paste plus Enter (`deliverTerminal`). Unless it is the owner's own words alone, the
   * turn is marked and recorded as the app's (`turnOf`), so the prompt hook never reads an order or revoke from it.
   * `ownerTry` (an owner channel sent it) only lets a spawn try an exhausted connection; it never changes `from`.
   * `same`: an app turn that carries his answer or goes on with his request (`beforeWork`).
   */
  protected async deliver(id: string, uuid: string, text: string | null, from: TurnFrom = "app", images?: ImageBlock[], ownerTry = false, same = false): Promise<void> {
    this.cancelResume(id);
    // Never joined with a message turn (manager.message.ts); one that got the lock first is left again.
    for (let sent = false; !sent; ) {
      if (this.live.get(id)?.message) await this.leaveMessageTurn(id, from === "owner" || ownerTry); // no wait otherwise: a send takes its place in the lock's queue at once
      sent = await this.locks.withWriter(id, async () => {
        if (this.live.get(id)?.message) return false;
        await this.deliverLocked(id, uuid, text, from, images, ownerTry, same);
        return true;
      });
    }
  }

  /** The first waiting message of `id` goes out, unless it left the line while this waited for the lock. */
  protected async startWaiting(id: string): Promise<void> {
    await this.locks.withWriter(id, async () => {
      const rec = this.get(id);
      const turn = rec.line?.[0];
      if (!turn) return;
      const images = turn.images ? this.resent(rec, [turn.uuid], turn.uuid, { earlier: 0 }) : undefined;
      let taken = false;
      // Out of the line and on disk before the child gets it, so a restart never sends it a second time.
      const take = () => {
        taken = this.line.leave(rec, turn.uuid);
        if (taken) this.persistNow(id);
        return taken;
      };
      try {
        await this.deliverLocked(id, turn.uuid, turn.text, "owner", images, true, false, take);
      } catch (err) {
        if (!taken) throw err;
        this.line.putBack(rec, turn);
        this.persistNow(id);
        this.log(`manager ${id}: writing its waiting message ${turn.uuid} failed, it waits again: ${msg(err)}`);
        throw new NotWritten(`manager ${id}: message ${turn.uuid} was not written`, { cause: err });
      }
      this.line.leave(rec, turn.uuid); // a terminal that held it in its note
    });
  }

  /**
   * Under the lock, before a new child: a chat that a stop of the host cut in its work is told so with its next turn. Not noted at the stop
   * itself: with a note, autopilot would go on with it by itself after a stop he asked for (`bootWake`).
   */
  protected noteCut(rec: ManagerRecord): void {
    if (rec.mode === "terminal" || rec.pid !== null || rec.exit?.reason !== "host-restart" || rec.note?.includes(HOST_RESTART_NOTE)) return;
    rec.note = noteOfEnd(rec, HOST_RESTART_NOTE);
  }

  /** Before a turn: the mode lent for the owner's task is only for his own words and what follows from them (`his`; manager.lend.ts). */
  protected async beforeWork(_rec: ManagerRecord, _his: boolean): Promise<void> {}

  /** `take`: called right before the write, for a message that leaves the line; false = it is no longer there, nothing is written. */
  protected async deliverLocked(id: string, uuid: string, text: string | null, from: TurnFrom, images: ImageBlock[] | undefined, ownerTry: boolean, same: boolean, take?: () => boolean): Promise<void> {
    const rec = this.get(id); // forgotten while this send waited for the lock: 404, nothing spawned
    if (text) this.keepOwnerWords(rec.id, text, from, ownerTry, uuid);
    const his = !!text && ownerWordsOf(text, from, ownerTry) !== null; // never by `from` alone: an agent's send is "owner" too
    if (rec.mode === "terminal") return this.deliverTerminal(rec, text, from, ownerTry, take);
    this.noteCut(rec);
    const withNote = !!rec.note && rec.note !== text;
    const turn = turnOf(rec, withNote ? rec.note! : null, text, from);
    if (!turn) return;
    // Without a note of the app the whole turn is the message, also when it carries earlier words of his.
    const tail = tailOf(turn.app ? text : text && turn.body, from, ownerTry);
    await this.beforeWork(rec, same || !text || his);
    if (images?.length) this.needsVision.add(rec.id); // before the spawn, so its pick can avoid no-vision entries
    let live = await this.asOwner(ownerTry, rec.id, () => this.ensureLive(rec));
    // The child was already running on a connection that can't read images while another can: restart on that one.
    if (images?.length && this.connStale(rec)) live = (await this.restartVision(rec)) ?? live;
    await this.d.beforeTurn?.(rec, uuid);
    if (take && !take()) return; // no await from here to the write
    // The note's unread turns had images: they go first, as they came before this turn.
    const carried = this.takeNote(rec, uuid);
    this.writingHis = his;
    try { this.sendLive(rec, live, turn.body, uuid, turn.app, carried || images ? [...(carried ?? []), ...(images ?? [])] : undefined, tail); } // persists through the status change
    finally { this.writingHis = false; }
    if (tail?.his) {
      listWaiting(rec, uuid, turn.body.slice(-tail.chars), images?.length ?? 0); // his words and pictures, without the note ahead
      this.setStatus(rec, rec.status, true);
    }
    if (from === "owner" && text) this.titleFromPrompt(rec, text);
  }

  /** The note is on its way in turn `uuid`: it leaves the record, and the images of its unread turns are returned for that turn. */
  private takeNote(rec: ManagerRecord, uuid: string): ImageBlock[] | undefined {
    const images = rec.noteImages?.length ? this.resent(rec, rec.noteImages, uuid) : undefined;
    for (const k of ["note", "ownerNote", "noteImages", "unread"] as const) delete rec[k];
    return images;
  }

  /** Records the owner's own words (owner.words.ts); a failure is logged and the turn is delivered all the same. */
  protected keepOwnerWords(id: string, text: string, from: TurnFrom, ownerTry: boolean, uuid: string): void {
    const said = ownerWordsOf(text, from, ownerTry);
    if (said) this.guard(id, "keeping the owner's words", () => noteOwnerWords(id, said, undefined, uuid));
  }

  /**
   * Under the lock. While a device holds the keyboard or an approval is open, the turn would be typed into someone's
   * input or the dialog, so it is kept in `rec.note` (like a note) and sent on release or the next ledger `stop`. The
   * note is cleared only once its paste reached the PTY (`noteFlushed`); a note already in the hold queue isn't repeated.
   */
  private async deliverTerminal(rec: ManagerRecord, text: string | null, from: TurnFrom, ownerTry: boolean, take?: () => boolean): Promise<void> {
    if (!rec.note && !text) return;
    const t = await this.asOwner(ownerTry, rec.id, () => this.ensureTerminal(rec));
    if (this.typingBlocked(rec.id, t)) {
      if (text && text !== rec.note) {
        const owner = from === "owner" && (!rec.note || rec.note === rec.ownerNote);
        rec.note = appendNote(rec.note, text);
        if (owner) rec.ownerNote = rec.note;
        else delete rec.ownerNote;
      }
      t.held = true;
      return this.persist();
    }
    const note = rec.note && rec.note !== text && rec.note !== t.queuedNote ? rec.note : null;
    const turn = turnOf(rec, note, text, from);
    t.held = false;
    if (!turn || (take && !take())) return;
    if (turn.app) this.recordApp(rec, sanitizePaste(turn.body));
    if (text && ownerWordsOf(text, from, ownerTry) !== null) this.expectWords(rec.id, sanitizePaste(turn.body));
    this.paste(rec, t, turn.body);
    if (!note) return;
    t.queuedNote = note;
    if (t.ready) this.noteFlushed(rec, t);
  }

  /** The stored images of earlier turns for a resend under `uuid` (`again`: that very turn goes out once more); a store failure is logged and the turn goes without them. */
  protected resent(rec: ManagerRecord, fromUuids: readonly string[], uuid: string, again?: { earlier: number }): ImageBlock[] | undefined {
    try {
      return resendImages(fromUuids, { uuid, managerId: rec.id, sessionId: rec.sessionId ?? rec.id, ...(again ? { again } : {}) }, this.log);
    } catch (err) {
      this.log(`manager ${rec.id}: reading the images of ${fromUuids.length} earlier turns failed, resent without them: ${msg(err)}`);
      return undefined;
    }
  }

  protected flushHeld(id: string): void {
    void this.deliver(id, crypto.randomUUID(), null).catch((err: unknown) => this.log(`manager ${id}: sending the held turn failed: ${msg(err)}`));
  }

  /**
   * Interrupts the running turn, recording who did it (`by`, and the host rule when not the owner); no-op without a
   * child. When the interrupt fell back to SIGINT it waits (at most `INTERRUPT_EXIT_WAIT_MS`) for that child's exit, so a
   * turn sent next (send-now) starts a new child instead of landing on the dying one and being queued.
   */
  async interrupt(id: string, by: CutBy): Promise<void> {
    this.get(id);
    const live = this.live.get(id);
    if (!live) return;
    live.interruptBy = by;
    if ((await live.child.interrupt()) === "signal" && (await within(live.child.exited, INTERRUPT_EXIT_WAIT_MS)) === "timeout") {
      this.log(`manager ${id}: still running ${INTERRUPT_EXIT_WAIT_MS} ms after the interrupt's SIGINT`);
    }
  }

  /**
   * Drops a pending automatic resume (persisted `resumeAt`) and tells the resumer and autopilot, always: a check that
   * sets no `resumeAt` (crash.resume.ts, the wait after a cut) must end on a send or stop too.
   */
  protected cancelResume(id: string): void {
    const rec = this.state.managers.find((m) => m.id === id);
    if (rec?.resumeAt) {
      delete rec.resumeAt;
      this.persist();
    }
    for (const cb of this.cancelHooks) cb(id);
  }

  /** Runs `spawn` with `id` marked as spawning for the owner's own words (`ownerTries`) when `owner`. */
  private async asOwner<T>(owner: boolean, id: string, spawn: () => Promise<T>): Promise<T> {
    if (!owner) return spawn();
    this.ownerTries.add(id);
    try {
      return await spawn();
    } finally {
      this.ownerTries.delete(id);
    }
  }

  /** Call under the writer lock. The new child's chat gets a system note for a vault restore, a crash or a host restart. */
  protected async ensureLive(rec: ManagerRecord, restored = false): Promise<Live> {
    const live = this.live.get(rec.id);
    if (live) return live;
    const release = await this.reserve();
    try {
      restored = (await this.d.restore?.(rec.id)) === true || restored;
      const was = rec.exit?.reason;
      // Claude Code writes the session at the first turn: a manager that never had one has no conversation to resume.
      const fresh = !this.hasTranscript(rec);
      const next = this.spawn(rec, fresh ? "new" : "resume", await this.modFor(rec.id));
      for (const note of resumeNotes({ restored, was, crashes: rec.restarts.length, crashMax: this.d.settings.crashMaxResumes, fresh: fresh && was === "missing-transcript" })) {
        const ev = Object.assign(note, { at: this.now().getTime() }); // the page tells a replayed note by it
        next.child.ring.push(ev); // late subscribers see it in the snapshot until the next turn starts
        this.d.onEvent({ type: "ev", managerId: rec.id, ev });
      }
      return next;
    } finally {
      release();
    }
  }

  /**
   * Autopilot's answer to a resume that found no conversation (`missing-transcript`): the same manager starts a new
   * session under its id (the first turn carries the project brain) and gets `first`, the turn the dead child never
   * answered. False, nothing changed, when it has a child, is a terminal, or Claude Code does have a transcript for it
   * (a fresh `--session-id` would clash with it).
   */
  async startFresh(id: string, first?: UnansweredTurn): Promise<boolean> {
    this.get(id);
    return this.locks.withWriter(id, async () => {
      const rec = this.get(id);
      if (rec.mode === "terminal" || this.live.has(id) || this.terms.has(id)) return false;
      const had = rec.transcriptPath;
      let resumable = true; // stays true when the lookup throws, so the old path is restored
      rec.transcriptPath = null;
      try {
        resumable = this.hasTranscript(rec);
      } finally {
        if (resumable) rec.transcriptPath = had;
      }
      if (resumable) return false;
      this.cancelResume(id);
      // The dead child never read `first`, so it waits in the note too: it goes once, by itself when the note holds nothing else.
      const noted = !!first?.uuid && !!rec.unread?.uuids.includes(first.uuid);
      const alone = noted && rec.unread!.uuids.length === 1 && rec.unread!.chars === rec.note?.length;
      const live = await this.ensureLive(rec);
      const uuid = crypto.randomUUID();
      const note = noted && rec.note ? markApp(rec.note) : null;
      if (alone) delete rec.noteImages; // they go with `first` itself
      const carried = noted ? this.takeNote(rec, uuid) : undefined;
      if (note && !alone) this.sendLive(rec, live, note, uuid, true, carried);
      else if (first) this.sendLive(rec, live, first.text, uuid, first.app, first.uuid ? this.resent(rec, [first.uuid], uuid, { earlier: first.earlierImages ?? 0 }) : undefined, first.tail);
      return true;
    });
  }

  /** Call under the writer lock: the live terminal child, or a new one (vault restore first) on the same session. */
  protected async ensureTerminal(rec: ManagerRecord): Promise<TermLive> {
    const t = this.terms.get(rec.id);
    if (t) return t;
    const release = await this.reserve();
    try {
      await this.d.restore?.(rec.id);
      return this.spawnTerminal(rec, this.hasTranscript(rec) ? "resume" : "new", await this.modFor(rec.id));
    } finally {
      release();
    }
  }

  /** One turn into the TUI as a sanitised bracketed paste plus Enter. 409 when the hold queue is full. */
  protected paste(rec: ManagerRecord, t: TermLive, text: string): void {
    if (!this.input(t, bracketedPaste(text))) throw new CliError(`manager ${rec.id}: its terminal isn't taking input yet; try again`, 1, "conflict");
    t.sent = true;
  }

  /** Claude Code has written the session: a new child resumes it (`--resume`) instead of starting it (`--session-id`). */
  protected hasTranscript(rec: ManagerRecord): boolean {
    return rec.transcriptPath !== null || (this.d.findTranscript ?? findTranscript)(rec.sessionId ?? rec.id) !== null;
  }

  /** Adds a record (pinned when its project has no pin) and spawns it; on failure the record is dropped and any child stopped. */
  protected async launch(o: Parameters<typeof newRecord>[0], mode: LaunchMode, prompt?: string, ownerTry = false): Promise<ManagerRecord> {
    if (prompt) checkMessage(prompt, "prompt");
    checkCwdShape(o.cwd); // before the cap slot: a cwd that is wrong by its shape never suspends a quiet manager
    const mayWait = !!prompt && ownerTry; // his own words wait in line instead of being refused
    let release: (() => void) | null = null;
    try {
      if (this.line.ready().length) throw busyError(this.d.settings.hostMaxManagers); // those in line go first
      release = await this.reserve();
    } catch (err) {
      if (!mayWait || !isBusy(err)) throw err;
    }
    try {
      await checkCwd(o.cwd); // after the cap slot: concurrent starts meet the cap in the order they came, however long the look takes
    } catch (err) {
      release?.();
      throw err;
    }
    const rec = newRecord(o, this.now());
    rec.label = labelFor(rec.cwd, this.state.managers);
    assignCallName(rec, this.state.managers, this.d.settings.nameStyle, nameAvoid(this.log));
    try {
      if (!rec.unattended && !pinnedFor(this.state, rec.projectKey)) setPin(this.state, rec, true);
      this.state.managers.push(rec);
      this.syncOwned();
      if (!release) {
        rec.status = "suspended";
        const uuid = crypto.randomUUID();
        this.keepOwnerWords(rec.id, prompt!, "owner", ownerTry, uuid);
        this.line.join(rec, { uuid, text: prompt! });
        return rec;
      }
      await this.locks.withWriter(rec.id, async () => {
        const mod = await this.modFor(rec.id);
        const live = await this.asOwner(ownerTry, rec.id, async () => this.spawn(rec, mode, mod));
        if (prompt) {
          const uuid = crypto.randomUUID();
          this.keepOwnerWords(rec.id, prompt, "owner", ownerTry, uuid);
          await this.d.beforeTurn?.(rec, uuid);
          this.sendLive(rec, live, prompt, uuid, false, undefined, tailOf(prompt, "owner", ownerTry));
          this.titleFromPrompt(rec, prompt);
        }
      });
    } catch (err) {
      await this.drop(rec.id).catch((dropErr: unknown) => this.log(`manager ${rec.id}: cleanup after a failed start failed: ${msg(dropErr)}`));
      throw err instanceof CliError ? err : new Error(`start manager in ${o.cwd}: ${msg(err)}`, { cause: err });
    } finally {
      release?.();
    }
    return rec;
  }

  /**
   * Under the lock: stops any child first (a failed stop throws and keeps the record, so the child stays tracked), then
   * removes the record, its pin, owned.json entry, MCP config, carried workers and vault copy. The file steps are
   * guarded: a failure there is logged, never thrown over the caller's own error (`launch`).
   */
  protected drop(id: string): Promise<void> {
    return this.locks.withWriter(id, async () => {
      await this.stopLocked(id, "owner");
      const gone = this.state.managers.find((m) => m.id === id);
      this.state.managers = this.state.managers.filter((m) => m.id !== id);
      this.lastWorkers.delete(id);
      reconcilePins(this.state);
      this.guard(id, "updating owned.json", () => this.syncOwned());
      const now = this.now();
      const at = now.toISOString();
      // Every session it ran, each until it left it: what they spent stays in the totals (budget.sessions.ts).
      this.guard(id, "recording that it was forgotten", () => markForgotten({ [id]: at, ...(gone?.sessionId ? { [gone.sessionId]: at } : {}), ...gone?.pastSessions }, now));
      this.guard(id, "removing the MCP config", () => rmSync(mcpConfigPath(id), { force: true }));
      this.guard(id, "removing the carried workers file", () => saveCarried(id, []));
      this.guard(id, "removing the vault copy", () => forgetVault(id));
      this.guard(id, "removing the owner order", () => dropOrder(id)); // a host order has no expiry; it ends with its manager
      this.guard(id, "removing the delivered-turn record", () => forgetDelivered(id));
      this.guard(id, "removing the owner's words", () => forgetOwnerWords(id));
      this.guard(id, "removing the past steps", () => forgetPastSteps(id));
      // Continue brings the same conversation back under its session id: the sign stays with that.
      if (gone?.sessionId && gone.sessionId !== id) this.guard(id, "keeping the message sign", () => moveNoOrder(id, gone.sessionId!));
      this.persist();
    });
  }
}
