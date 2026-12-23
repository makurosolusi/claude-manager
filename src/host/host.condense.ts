import type { Database } from "bun:sqlite";
import { ownCondensing } from "../gateway/gateway.env.ts";
import { answerUnderway } from "../tasks/tasks.handover.ts";
import type { UiEvent } from "./chat.events.ts";
import type { HostEvent, ManagerRecord, ManagerStatus } from "./host.types.ts";
import type { ManagerRegistry } from "./manager.registry.ts";
import { TerminalLedger } from "./manager.terminal.ledger.ts";
import type { RegistryDeps } from "./manager.types.ts";

// A chat's memory is kept in shape by the host (docs/plans/full-chat.md, design points 4 and 6): a big chat is condensed while it is
// quiet, with Claude Code's own `/compact`. That turn is nobody's: it is not his message, it wakes no notification, sound or unread
// mark, and it never runs beside other work. When anything is unsure, nothing is sent.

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

/** What only the host's task store knows (chat.next.ts hands it over at start). */
export interface CondenseDesk { db: Database }
/** What the registry tells the condenser. */
export interface CondenseHooks {
  /** A turn of the chat ended, other than a condensing. */
  turnEnded(id: string): void;
}
/** A condensing under way: true once Claude Code condensed the chat, false when it did not. */
export interface Condensing { ended: Promise<boolean> }

/** The registry layer that writes `/compact` and keeps its turn out of everything that listens to chats. */
export abstract class RegistryCondense extends TerminalLedger {
  private hooks: CondenseHooks | null = null;
  private desk: CondenseDesk | null = null;
  /** The open condensing per chat; `ok` once the compaction happened. */
  private readonly condensing = new Map<string, { ok: boolean; settle: (ok: boolean) => void }>();
  /** When the chat really was active last: a condensing doesn't make it unread or newer. */
  private readonly calmSince = new Map<string, string | null>();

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
    return !!live && !this.closing && rec.mode === "chat" && !rec.resumeAt && !live.message && !live.child.mapState.quiet?.on && this.isQuiet(rec.id, live)
      && !live.workers.list().some((w) => WORKING.has(w.status)) && live.workers.shells.list(this.now().getTime(), Infinity).length === 0;
  }

  /**
   * Condenses `id` now, in a turn of its own. Null when it is not at rest, `ready` says no, or anybody waits to write to it: a message on
   * its way goes first. One that comes later waits behind it in Claude Code, as behind any turn.
   */
  async condense(id: string, ready: () => boolean): Promise<Condensing | null> {
    if (this.locks.isLocked(id)) return null;
    return this.locks.withWriter(id, () => {
      const rec = this.state.managers.find((m) => m.id === id);
      const live = this.live.get(id);
      if (!rec || !live || !this.atRest(rec) || !ready()) return null;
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
      this.calmSince.set(id, rec.lastEventAt);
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
    const calm = this.calmSince.get(id);
    if ((ours || quiet?.on) && calm !== undefined) this.get(id).lastEventAt = calm;
    if (ev.type === "system" && ev.kind === "compact") {
      const job = this.condensing.get(id);
      if (job) job.ok = true;
    }
    if (ev.type === "turn_end") {
      if (ours) {
        const job = this.condensing.get(id);
        job?.settle(job.ok);
      } else this.hooks?.turnEnded(id);
    }
    if (!ours) out(e);
  }

  /** A condensing is no work of the chat: it stays "waiting", unless a message of his came in behind it. */
  protected override setStatus(rec: ManagerRecord, status: ManagerStatus, force = false): void {
    const live = this.live.get(rec.id);
    super.setStatus(rec, status === "working" && live?.child.mapState.quiet?.on && !live.waits?.size ? "waiting" : status, force);
  }
}

export interface CondenserDeps {
  reg: ManagerRegistry;
  /** The spending limit holds this chat. */
  paused: (id: string) => boolean;
  log: (line: string) => void;
  env?: Record<string, string | undefined>;
}

/** Decides when a chat is condensed; `tick` runs with the idle reaper, right before it. */
export class Condenser implements CondenseHooks {
  /** Tries in the running quiet spell of each chat. */
  private readonly tries = new Map<string, number>();

  constructor(private readonly d: CondenserDeps) {
    d.reg.useCondenser(this);
  }

  turnEnded(id: string): void {
    this.tries.delete(id);
  }

  /** One pass over the chats; resolves once every condensing that is due has begun. */
  async tick(): Promise<void> {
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
