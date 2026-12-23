import type { Database } from "bun:sqlite";
import { readFileSync, statSync } from "node:fs";
import { ownCondensing } from "../gateway/gateway.env.ts";
import type { TurnTail } from "../managers/turn.parts.ts";
import { carryPath } from "../policy/carry.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { answerUnderway, openWorkOf } from "../tasks/tasks.handover.ts";
import { taskRef } from "../tasks/tasks.types.ts";
import type { ImageBlock } from "./chat.attachments.ts";
import { COMPACT_FAILED, type UiEvent } from "./chat.events.ts";
import type { HostEvent, ManagerRecord, ManagerStatus } from "./host.types.ts";
import type { LastTurn } from "./manager.connection.ts";
import { requeueTurns } from "./manager.reattach.ts";
import type { ManagerRegistry } from "./manager.registry.ts";
import { TerminalLedger } from "./manager.terminal.ledger.ts";
import type { LiveChild, RegistryDeps } from "./manager.types.ts";
import { TOO_LONG_RE } from "./turn.error.classify.ts";
import { partsOf } from "./turn.parts.store.ts";

// A chat's memory is kept in shape by the host (docs/plans/full-chat.md, design points 4 and 6): a big chat is condensed while it is
// quiet, with Claude Code's own `/compact`. That turn is nobody's: it is not his message, it wakes no notification, sound or unread
// mark, and it never runs beside other work. When anything is unsure, nothing is sent. A chat that is refused as too long is condensed at
// once and the message is sent again; else the chat goes on in a new one, or the message waits for a later try.

/** Claude Code's own command. */
export const CONDENSE = "/compact";
const MINUTE_MS = 60_000;
/** Quiet this long: he is away. A chat the idle reaper stops earlier is condensed right before that. */
export const QUIET_MS = 20 * MINUTE_MS;
/** Past this the one-hour prompt cache is as good as gone, and reading the whole chat again costs several times more. */
export const CACHE_WARM_MS = 55 * MINUTE_MS;
/** Under this many tokens a chat is left alone. */
export const CONDENSE_MIN_TOKENS = 250_000;
/** A condensing that takes longer is interrupted. */
const CONDENSE_MAX_MS = 10 * MINUTE_MS;
/** Tries in one quiet spell: the first, and one more after a failed one. */
const TRIES_MAX = 2;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const WORKING = new Set(["running", "stopping"]);

/** Opens the note about what a carry-over left out. One line: the chat page leaves it out by it (`isForManager`, web/lib/chat.system.ts). */
export const LEFT_OUT_HEAD = "[claude-manager] Still open after this chat's memory was tidied (app reminder, not an owner order):";
const LEFT_OUT_MAX = 20;
const LEFT_OUT_CHARS = 200;
/** The carry-over is written by a hook just before Claude Code says it condensed. */
const CARRY_AGE_MS = 2 * MINUTE_MS;

/** The requests (T-n) and questions (Q-n) the carry-over at `path` lists; none when it is missing or from before the condensing at `at`. */
export function carriedRefs(path: string, at: number): Set<string> {
  let text: string;
  try {
    if (statSync(path).mtimeMs < at - CARRY_AGE_MS) return new Set();
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return new Set();
    throw new Error(`read carry-over ${path}: ${(err as Error).message}`, { cause: err });
  }
  return new Set([...text.matchAll(/^- (T-\d+(?= \[)|Q-\d+)/gm)].map((m) => m[1]!));
}

/** For a turn that was refused after it had begun to work: it is never sent again. One line, left out by the chat page like the note above. */
export const GO_ON = "[claude-manager] This chat's memory was full in the middle of your last turn, so the app tidied it (app reminder, not an owner order). Check what is already done, do not do it twice, and go on; answer the owner's last message if it has no answer yet.";
/** Longest text Claude Code's own "too long" line has: a longer one that says so is the model talking. */
const REFUSAL_CHARS = 300;
/** Rounds of condensing and moving on for one refused message; after that it waits for his next one. */
const REPAIRS_MAX = 3;
const TOO_LONG = "The conversation is too long for the model's context window.";

/** What only the host's task store and the hand-over know (chat.next.ts gives them at start). `next`: the chat goes on in a new one, everything along. */
export interface CondenseDesk { db: Database; next: (id: string) => Promise<ManagerRecord> }
/** What the registry tells the condenser. */
export interface CondenseHooks {
  /** A turn of the chat ended, other than a condensing. */
  turnEnded(id: string, ok: boolean): void;
  /** The conversation was refused as too long; what the turn was about is kept (`sendKept`). */
  tooLong(id: string): void;
  /** How many open requests and questions the chat has: all of them come along, in the carry-over or with its next turn. */
  openThings(id: string): number;
  /** What the carry-over after the condensing at `at` (ms) left out, as a note for the chat's next turn; null when it holds everything. */
  leftOut(id: string, at: number): string | null;
}
/** A condensing under way: true once Claude Code condensed the chat, false when it did not. */
export interface Condensing { ended: Promise<boolean> }

/** A refused message, waiting in the record's note: `note` as it was put there, `turns` as they were written, `unread` for the "Not sent" warning when the host gives up. */
interface Kept { note: string; alone: boolean; turns: LastTurn[]; unread: ManagerRecord["unread"] }

/** Claude Code's own line about the refusal, not an answer. */
const isRefusal = (ev: Extract<UiEvent, { type: "message" }>): boolean =>
  !ev.toolUses.length && (ev.error !== undefined || (ev.text.length <= REFUSAL_CHARS && TOO_LONG_RE.test(ev.text)));

/** The registry layer that writes `/compact` and keeps its turn out of everything that listens to chats. */
export abstract class RegistryCondense extends TerminalLedger {
  private hooks: CondenseHooks | null = null;
  private desk: CondenseDesk | null = null;
  /** The open condensing per chat; `ok` once the compaction happened. */
  private readonly condensing = new Map<string, { ok: boolean; settle: (ok: boolean) => void }>();
  /** What the record said before the condensing, which changes none of it: the chat is not newer or unread, and one he stopped stays stopped for Drive. */
  private readonly before = new Map<string, Pick<ManagerRecord, "lastEventAt" | "ownerStopHeld" | "hostStopHeld">>();
  /** Chats condensed since their last turn began, by the host or by Claude Code itself, and when: their carry-over is checked with the next turn. */
  private readonly unchecked = new Map<string, number>();
  /** Turns written to the live child that have not ended, by uuid. */
  private readonly written = new Map<string, Map<string, LastTurn>>();
  /** The running turn: the messages in it, and whether it answered or did anything yet. */
  private readonly running = new Map<string, { uuids: Set<string>; worked: boolean }>();
  /** The turn that ended last, until its result was read. */
  private readonly ended = new Map<string, { turns: LastTurn[]; worked: boolean }>();
  private readonly kept = new Map<string, Kept>();

  constructor(d: RegistryDeps) {
    super({ ...d, onEvent: (e) => this.hear(e, d.onEvent) });
  }

  useCondenser(hooks: CondenseHooks): void {
    this.hooks = hooks;
  }
  useDesk(desk: CondenseDesk): void {
    this.desk = desk;
  }
  condenseDesk(): CondenseDesk | null {
    return this.desk;
  }

  /** How long `id` is quiet, when that is long enough, and how much it holds; null when it has no child, is busy, or its size is unknown. */
  condenseView(id: string): { quietMs: number; dueMs: number; tokens: number } | null {
    const rec = this.state.managers.find((m) => m.id === id);
    const live = this.live.get(id);
    const tokens = live?.child.mapState.tokens;
    if (!rec || !live || !tokens || !this.atRest(rec)) return null;
    const reapedAt = (rec.workspace ? this.d.settings.workspaceIdleStopMin : this.d.settings.hostIdleSuspendMin) * MINUTE_MS;
    return { quietMs: this.now().getTime() - live.activeAt, dueMs: Math.min(QUIET_MS, reapedAt), tokens };
  }

  /** Tokens `id` holds, as its last turn said; undefined while unknown. */
  condenseTokens(id: string): number | undefined {
    return this.live.get(id)?.child.mapState.tokens;
  }

  /** Nothing at all runs or waits in the chat: no turn, helper, approval, shell, message turn or condensing. */
  private atRest(rec: ManagerRecord): boolean {
    const live = this.live.get(rec.id);
    return !!live && this.noTurn(rec, live) && this.isQuiet(rec.id, live)
      && !live.workers.list().some((w) => WORKING.has(w.status)) && live.workers.shells.list(this.now().getTime(), Infinity).length === 0;
  }

  /** No turn of any kind is open, and nothing waits for an approval. */
  private noTurn(rec: ManagerRecord, live: LiveChild): boolean {
    return !this.closing && rec.mode === "chat" && !rec.resumeAt && !live.turnOpen && !live.message && !live.child.mapState.quiet?.on && !live.agents.size
      && !live.child.openToolCalls().length && !this.pendingFor(rec.id).length;
  }

  /**
   * Condenses `id` now, in a turn of its own. Null when it is not at rest, `ready` says no, or anybody waits to write to it: a message on
   * its way goes first. One that comes later waits behind it in Claude Code, as behind any turn. `repair`: the chat can't take a turn any
   * more, so helpers and shells may run on beside it (they keep running, as when Claude Code condenses by itself).
   */
  async condense(id: string, ready: () => boolean, repair = false): Promise<Condensing | null> {
    if (this.locks.isLocked(id)) return null;
    return this.locks.withWriter(id, () => {
      const rec = this.state.managers.find((m) => m.id === id);
      const live = this.live.get(id);
      if (!rec || !live || !(repair ? this.noTurn(rec, live) : this.atRest(rec)) || !ready()) return null;
      const { child } = live;
      const uuid = crypto.randomUUID();
      const { promise, resolve } = Promise.withResolvers<boolean>();
      const timer = setTimeout(() => {
        this.log(`manager ${id}: condensing stopped after ${CONDENSE_MAX_MS / MINUTE_MS} min`);
        void child.interrupt().catch((err: unknown) => this.log(`manager ${id}: interrupting its condensing failed: ${msg(err)}`));
      }, CONDENSE_MAX_MS);
      timer.unref();
      const job = { ok: false, settle: (ok: boolean) => (clearTimeout(timer), this.condensing.get(id) === job && this.condensing.delete(id), resolve(ok)) };
      child.mapState.quiet = { uuid, on: true };
      this.recordApp(rec, CONDENSE); // the prompt hook must never read it as his
      try {
        child.send(CONDENSE, uuid);
      } catch (err) {
        clearTimeout(timer);
        child.mapState.quiet = { uuid, on: false };
        throw err;
      }
      const unread = child.unreadTurns;
      child.unreadTurns = () => unread().filter((t) => t.uuid !== uuid); // a child that dies on it left no message of his
      this.condensing.set(id, job);
      this.before.set(id, { lastEventAt: rec.lastEventAt, ownerStopHeld: rec.ownerStopHeld, hostStopHeld: rec.hostStopHeld });
      void child.exited.then(() => job.settle(false));
      live.turnOpen = true;
      this.refreshStatus(rec, live);
      return { ended: promise };
    });
  }

  /** Every event of a child passes here on its way out: those of the host's own turn end here. */
  private hear(e: HostEvent, out: (e: HostEvent) => void): void {
    if (e.type !== "ev") return out(e);
    const id = e.managerId;
    const ev = e.ev as UiEvent;
    const quiet = this.live.get(id)?.child.mapState.quiet;
    const ours = (ev.type === "turn_end" && !!ev.quiet) || (ev.type === "lifecycle" && !!quiet && ev.commandUuid === quiet.uuid);
    const rec = this.state.managers.find((m) => m.id === id); // unset for a chat forgotten meanwhile
    const before = rec && this.before.get(id);
    if ((ours || quiet?.on) && before) rec.lastEventAt = before.lastEventAt;
    if (ev.type === "system" && ev.kind === "compact") {
      this.unchecked.set(id, Date.now());
      const job = this.condensing.get(id);
      if (job) job.ok = true;
    }
    if (ev.type === "turn_end") {
      if (ours) {
        if (before && ev.cut?.by !== "owner") {
          Object.assign(rec, { ownerStopHeld: before.ownerStopHeld, hostStopHeld: before.hostStopHeld });
          this.persist();
        }
        const job = this.condensing.get(id);
        if (job && !job.ok) this.tellChat(id, COMPACT_FAILED, out);
        job?.settle(job.ok);
      } else this.hooks?.turnEnded(id, !ev.isError);
    }
    if (ours) return;
    this.follow(id, ev);
    out(e);
    if (ev.type !== "system" || ev.kind !== "compact" || ev.summary) return;
    let carried = 0;
    this.guard(id, "counting what it carried over", () => { carried = this.hooks?.openThings(id) ?? 0; });
    if (carried) this.tellChat(id, { ...ev, carried }, out);
  }

  /** An event of the host's own for the chat page, also for one that opens later. */
  private tellChat(id: string, ev: UiEvent, out: (e: HostEvent) => void): void {
    this.live.get(id)?.child.ring.push(ev);
    out({ type: "ev", managerId: id, ev });
  }

  /** What the running turn is about and whether it did anything, so a refused one is sent again only when nothing of it happened. */
  private follow(id: string, ev: UiEvent): void {
    const turn = this.running.get(id) ?? { uuids: new Set<string>(), worked: false };
    if (ev.type === "lifecycle" && ev.state === "started") turn.uuids.add(ev.commandUuid);
    else if (ev.type === "user") turn.uuids.add(ev.uuid);
    else if (ev.type === "tool_result" || (ev.type === "message" && !isRefusal(ev))) turn.worked = true;
    else if (ev.type !== "turn_end") return;
    if (ev.type !== "turn_end") return void this.running.set(id, turn);
    this.running.delete(id);
    if (ev.userMessageUuid) turn.uuids.add(ev.userMessageUuid);
    const written = this.written.get(id);
    if (ev.isError) this.ended.set(id, { turns: [...turn.uuids].flatMap((u) => written?.get(u) ?? []), worked: turn.worked });
    else this.ended.delete(id);
    for (const u of turn.uuids) written?.delete(u);
  }

  /**
   * The turn that just ended was refused: the conversation is too long. What it was about goes into the record's note, which survives a
   * restart and leaves it exactly once, with whatever turn comes next: his messages when nothing of them was worked on, else GO_ON.
   */
  protected refused(rec: ManagerRecord): void {
    const last = this.ended.get(rec.id);
    this.ended.delete(rec.id);
    if (!last || !this.hooks || rec.mode !== "chat" || !this.live.has(rec.id)) return;
    const before = this.kept.get(rec.id);
    const more = before !== undefined && before.note === rec.note; // another message was refused while the first one waits
    const turns = [...(more ? before.turns : []), ...(last.worked ? [] : last.turns)];
    const base = more && before.alone ? undefined : rec.note;
    const unread = rec.unread;
    if (last.worked || !turns.length) rec.note = !rec.note ? GO_ON : rec.note.includes(GO_ON) ? rec.note : `${rec.note}\n\n${GO_ON}`;
    else requeueTurns(rec, base, more && !before.alone ? last.turns : turns, this.log, Object.fromEntries(turns.flatMap((t) => { const p = partsOf(t.text, t.text, "", t.tail); return p ? [[t.uuid, p]] : []; })));
    this.kept.set(rec.id, { note: rec.note!, alone: base === undefined && !last.worked && turns.length > 0, turns, unread: rec.unread });
    if (unread) rec.unread = unread;
    else delete rec.unread; // the host sends it by itself: no "Not sent" for him
    this.persist();
    this.hooks.tooLong(rec.id);
  }

  /** The child ended with a refused message still waiting: nothing sends it by itself any more, so the page says it was not sent. */
  private childGone(rec: ManagerRecord): void {
    for (const m of [this.written, this.running, this.ended]) m.delete(rec.id);
    const kept = this.kept.get(rec.id);
    this.kept.delete(rec.id);
    if (!kept?.unread || !rec.note?.startsWith(kept.note)) return;
    const { unread } = kept;
    rec.unread = rec.unread ? { ...unread, uuids: [...unread.uuids, ...rec.unread.uuids], his: unread.his + rec.unread.his } : unread;
  }

  /** A refused message still waits in the note of `id`. */
  keepsRefused(id: string): boolean {
    const rec = this.state.managers.find((m) => m.id === id);
    return !!rec?.note && (this.kept.get(id)?.note === rec.note || rec.lastError?.class === "context");
  }

  /** The host gave up on the refused message: from now on the page says it was not sent. */
  showRefused(id: string): void {
    const rec = this.get(id);
    const kept = this.kept.get(id);
    this.kept.delete(id);
    if (!kept || rec.note !== kept.note || !kept.unread) return;
    rec.unread = kept.unread;
    this.setStatus(rec, rec.status, true);
  }

  /**
   * Sends the refused messages again as they were, once: they leave the note in the same step. "gone": another turn took them along.
   * "joined": the note holds more than them, so all of it must go as one turn (`sendNote`).
   */
  resendRefused(id: string): Promise<"sent" | "gone" | "joined"> {
    return this.locks.withWriter(id, () => {
      const rec = this.get(id);
      const live = this.live.get(id);
      const kept = this.kept.get(id);
      this.kept.delete(id);
      if (!rec.note || !live) return "gone";
      if (!kept?.alone || rec.note !== kept.note) return "joined";
      for (const k of ["note", "ownerNote", "noteImages", "unread"] as const) delete rec[k];
      const left = [...kept.turns];
      try {
        for (; left.length; left.shift()) this.sendLive(rec, live, left[0]!.text, crypto.randomUUID(), left[0]!.app, left[0]!.images, left[0]!.tail);
      } catch (err) {
        requeueTurns(rec, undefined, left, this.log);
        throw err;
      }
      return "sent";
    });
  }

  /** The first turn after a condensing takes along what the carry-over left out. It is the app's note, so the chat page draws the message after it alone. */
  protected override sendLive(rec: ManagerRecord, live: LiveChild, text: string, uuid: string, app: boolean, images?: ImageBlock[], tail?: TurnTail): void {
    const note = this.leftOut(rec.id);
    if (note) super.sendLive(rec, live, `${note}\n\n${text}`, uuid, true, images, tail ?? { chars: text.length });
    else super.sendLive(rec, live, text, uuid, app, images, tail);
    if (note !== undefined) this.unchecked.delete(rec.id);
    const written = this.written.get(rec.id) ?? new Map<string, LastTurn>();
    this.written.set(rec.id, written.set(uuid, { uuid, text, app, ...(images ? { images } : {}), ...(tail ? { tail } : {}) }));
  }

  /** Undefined when it could not be checked: the turn after this one tries again. */
  private leftOut(id: string): string | null | undefined {
    const at = this.unchecked.get(id);
    if (at === undefined || !this.hooks) return null;
    try {
      return this.hooks.leftOut(id, at);
    } catch (err) {
      this.log(`manager ${id}: checking its carry-over failed: ${msg(err)}`);
      return undefined;
    }
  }

  /** A condensing is no work of the chat: it stays "waiting", unless a message of his came in behind it. */
  protected override setStatus(rec: ManagerRecord, status: ManagerStatus, force = false): void {
    const live = this.live.get(rec.id);
    if (!live) this.childGone(rec);
    super.setStatus(rec, status === "working" && live?.child.mapState.quiet?.on && !live.waits?.size ? "waiting" : status, force);
  }
}

export interface CondenserDeps {
  reg: ManagerRegistry;
  now?: () => number;
  /** The spending limit holds this chat. */
  paused: (id: string) => boolean;
  log: (line: string) => void;
  env?: Record<string, string | undefined>;
}

/** Decides when a chat is condensed; `tick` runs with the idle reaper, right before it. */
export class Condenser implements CondenseHooks {
  /** Tries in the running quiet spell of each chat. */
  private readonly tries = new Map<string, number>();

  /** Chats whose refused message is being looked after right now. */
  private readonly repairing = new Set<string>();
  /** Chats that were condensed for a refused message and had no good turn since: condensing again would not help. */
  private readonly condensed = new Set<string>();
  /** New chats a refused message was moved to, until a good turn: a message that fits nowhere must not make one chat after another. */
  private readonly moved = new Set<string>();
  /** Refused messages that wait for a later try: how many rounds failed, and the earliest next one (ms). */
  private readonly waiting = new Map<string, { failed: number; at: number }>();
  private readonly now: () => number;

  constructor(private readonly d: CondenserDeps) {
    this.now = d.now ?? Date.now;
    d.reg.useCondenser(this);
    for (const m of d.reg.list()) if (d.reg.keepsRefused(m.id)) this.waiting.set(m.id, { failed: 0, at: 0 }); // the last host stopped in the middle
  }

  turnEnded(id: string, ok: boolean): void {
    this.tries.delete(id);
    if (!ok) return;
    this.condensed.delete(id);
    this.moved.delete(id);
    this.waiting.delete(id);
  }

  tooLong(id: string): void {
    void this.repair(id);
  }

  /** One round for the refused message of `id`; what does not work out is tried again later, and after REPAIRS_MAX rounds he is told it was not sent. */
  private async repair(id: string): Promise<void> {
    if (this.repairing.has(id)) return;
    this.repairing.add(id);
    try {
      const done = await this.round(id).catch((err: unknown) => (this.d.log(`manager ${id}: looking after its refused message failed: ${msg(err)}`), "failed" as const));
      if (done === "done") return void this.waiting.delete(id);
      const failed = (this.waiting.get(id)?.failed ?? 0) + (done === "failed" ? 1 : 0);
      if (done === "failed") this.condensed.delete(id);
      if (done === "stopped" || failed >= REPAIRS_MAX) return this.giveUp(id);
      this.waiting.set(id, { failed, at: done === "failed" ? this.now() + QUIET_MS : 0 });
      if (done === "failed") this.tell(id, `${TOO_LONG} Your message is kept; the app tries again by itself in a quiet moment`, "ignore");
    } finally {
      this.repairing.delete(id);
    }
  }

  /** Condense and send it again; when that was done already or does not work, go on in a new chat. "busy": nothing could be begun now. */
  private async round(id: string): Promise<"done" | "busy" | "failed" | "stopped"> {
    const { reg, log, paused } = this.d;
    if (!reg.keepsRefused(id)) return "done"; // another turn took it along
    // Gone, or he pressed Stop: nothing goes on by itself then.
    const stopped = () => { const m = reg.list().find((x) => x.id === id); return !m || m.pid === null || !!m.ownerStopHeld; };
    if (stopped()) return "stopped";
    if (paused(id)) return "busy";
    if (!this.condensed.has(id)) {
      const run = await reg.condense(id, () => !paused(id), true);
      if (!run) return "busy";
      log(`manager ${id}: the conversation was refused as too long; condensing its memory`);
      if (await run.ended) {
        this.condensed.add(id);
        const how = await reg.resendRefused(id);
        if (how === "joined") await reg.sendNote(id, crypto.randomUUID());
        log(`manager ${id}: memory condensed; the refused message ${how === "gone" ? "went along with another turn" : "was sent again"}`);
        return "done";
      }
      if (stopped()) return "stopped";
      log(`manager ${id}: condensing failed; going on in a new chat`);
    }
    const desk = reg.condenseDesk();
    if (this.moved.has(id)) return log(`manager ${id}: still too long in the new chat; not moved again`), "failed";
    if (!desk || paused(id) || reg.list().find((m) => m.id === id)?.continuedIn) return "failed";
    const fresh = await desk.next(id); // takes the note along, or puts everything back and throws
    this.moved.add(fresh.id);
    log(`manager ${id}: too long to go on; it goes on in ${fresh.id}`);
    return "done";
  }

  private giveUp(id: string): void {
    this.waiting.delete(id);
    if (!this.d.reg.list().some((m) => m.id === id)) return;
    this.d.log(`manager ${id}: its refused message is kept and goes with the next one`);
    this.d.reg.showRefused(id);
    this.tell(id, `${TOO_LONG} Your message is kept and goes with your next one`, "owner");
  }

  private tell(id: string, message: string, next: "ignore" | "owner"): void {
    this.d.reg.noteTurn(id, { ok: false, error: { class: "context", message, at: new Date(this.now()).toISOString(), next, retry: null } });
  }

  private openWork(id: string): { ref: string; text: string }[] {
    const desk = this.d.reg.condenseDesk();
    if (!desk) return [];
    const { requests, questions } = openWorkOf(desk.db, id);
    return [...requests.map((r) => ({ ref: taskRef(r.id), text: r.title })), ...questions.map((q) => ({ ref: `Q-${q.id}`, text: q.text }))];
  }

  openThings(id: string): number {
    return this.openWork(id).length;
  }

  leftOut(id: string, at: number): string | null {
    const { reg, log } = this.d;
    const m = reg.list().find((x) => x.id === id);
    const open = this.openWork(id);
    if (!m || !open.length) return null;
    const carried = carriedRefs(carryPath(m.projectKey, m.sessionId ?? id), at);
    const missing = open.filter((o) => !carried.has(o.ref));
    if (!missing.length) return null;
    log(`manager ${id}: the carry-over left out ${missing.length} of ${open.length} open things; they go with this turn`);
    const line = (o: { ref: string; text: string }) => `${o.ref} ${redactSecrets(o.text).replace(/\s+/g, " ").trim().slice(0, LEFT_OUT_CHARS)}`;
    const more = missing.slice(LEFT_OUT_MAX).map((o) => o.ref);
    return `${LEFT_OUT_HEAD} ${missing.slice(0, LEFT_OUT_MAX).map(line).join("; ")}${more.length ? `; also ${more.join(", ")}` : ""}`;
  }

  /** One pass over the chats; resolves once every condensing that is due has begun. */
  async tick(): Promise<void> {
    for (const [id, w] of this.waiting) if (this.now() >= w.at) void this.repair(id);
    await Promise.all(this.d.reg.list().map((m) => this.quiet(m).catch((err: unknown) => this.d.log(`manager ${m.id}: condensing not started: ${msg(err)}`))));
  }

  private async quiet(m: ManagerRecord): Promise<void> {
    const { reg, log } = this.d;
    const tries = this.tries.get(m.id) ?? 0;
    // After a failed turn the next one would likely fail too.
    if (tries >= TRIES_MAX || m.lastTurnOk === false || !this.due(m.id) || !this.mayCondense(m)) return;
    const run = await reg.condense(m.id, () => this.due(m.id) && this.mayCondense(m));
    if (!run) return;
    this.tries.set(m.id, tries + 1);
    log(`manager ${m.id}: quiet and big (${reg.condenseTokens(m.id)} tokens); condensing its memory`);
    void run.ended.then((ok) => {
      if (ok) this.tries.set(m.id, TRIES_MAX); // never twice in one quiet spell
      log(`manager ${m.id}: ${ok ? `memory condensed (${reg.condenseTokens(m.id) ?? "?"} tokens left)` : `condensing failed${tries + 1 < TRIES_MAX ? "; one more try later" : "; not tried again before its next turn"}`}`);
    });
  }

  private due(id: string): boolean {
    const v = this.d.reg.condenseView(id);
    return !!v && v.quietMs >= v.dueMs && v.quietMs < CACHE_WARM_MS && v.tokens > CONDENSE_MIN_TOKENS;
  }

  /** The spending limit allows it, no answer of his is on its way, and he did not turn condensing off. Unknown counts as no. */
  private mayCondense(m: ManagerRecord): boolean {
    const desk = this.d.reg.condenseDesk();
    return !!desk && !this.d.paused(m.id) && !answerUnderway(desk.db, m.id) && !ownCondensing(this.d.env ?? process.env, m.cwd).off;
  }
}
