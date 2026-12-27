import type { Database } from "bun:sqlite";
import { readFileSync, statSync } from "node:fs";
import { CliError } from "../cli.error.ts";
import { ownCondensing } from "../gateway/gateway.env.ts";
import { carryPath, OPEN_WORK_TITLE } from "../policy/carry.ts";
import { markApp } from "../policy/policy.orders.delivered.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { DEFAULT_CONTEXT_WINDOW } from "../server/context.window.ts";
import { answerUnderway, openWorkOf } from "../tasks/tasks.handover.ts";
import { taskRef } from "../tasks/tasks.types.ts";
import { COMES_BACK, QUIET_MS } from "./host.condense.ts";
import type { KeptChat } from "./host.condense.store.ts";
import type { ManagerRecord } from "./host.types.ts";
import { NO_CONNECTION_CODE } from "./manager.connection.ts";
import type { ManagerRegistry } from "./manager.registry.ts";
import { KEPT_WAITS } from "./turn.error.classify.ts";

// Decides when a chat's memory is condensed, and looks after a message it was refused for (host.condense.ts writes and keeps the turns).

const MINUTE_MS = 60_000;
/** Past this the one-hour prompt cache is as good as gone, and reading the whole chat again costs several times more. */
export const CACHE_WARM_MS = 55 * MINUTE_MS;
/** Under this many tokens a chat is left alone. */
export const CONDENSE_MIN_TOKENS = 120_000;
/** Condensings of one chat in one day, whatever they are for: the last guard against paying for the same thing over and over. */
export const CONDENSE_DAY_MAX = 8;
/** Tries in one quiet spell: the first, and one more after a failed one. */
const TRIES_MAX = 2;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const noConnection = (err: unknown) => err instanceof CliError && err.code === NO_CONNECTION_CODE;

/** Opens the note about what a carry-over left out. One line: the chat page leaves it out by it (`isForManager`, web/lib/chat.system.ts). */
export const LEFT_OUT_HEAD = "[claude-manager] Still open after this chat's memory was tidied (app reminder, not an owner order):";
const LEFT_OUT_MAX = 20;
const LEFT_OUT_CHARS = 200;
/** The carry-over is written by a hook just before Claude Code says it condensed. */
const CARRY_AGE_MS = 2 * MINUTE_MS;

/** The tasks (T-n) and questions (Q-n) the carry-over at `path` lists; none when it is missing or from before the condensing at `at`. */
export function carriedRefs(path: string, at: number): Set<string> {
  let text: string;
  try {
    if (statSync(path).mtimeMs < at - CARRY_AGE_MS) return new Set();
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return new Set();
    throw new Error(`read carry-over ${path}: ${(err as Error).message}`, { cause: err });
  }
  // Only the file's first heading can be the list of every item: a later one may be quoted from him.
  const [, title, every] = /^## (.*)\n(.*)/m.exec(text) ?? [];
  const listed = title === OPEN_WORK_TITLE ? every!.match(/T-\d+/g) ?? [] : [];
  return new Set([...listed, ...[...text.matchAll(/^- (T-\d+(?= \[)|Q-\d+)/gm)].map((m) => m[1]!)]);
}

/** Rounds of condensing and sending again for one refused message; after that it waits for his next one. */
const REPAIRS_MAX = 3;
const TOO_LONG = "The conversation is too long for the model's context window.";
const REFUSED = "The Claude connection refused the request.";
/** A request under this share of the window has room to spare, so "too long" is not about its size. */
const SMALL_SHARE = 0.5;
/** Rough size of waiting text, which the last count does not hold yet. */
const CHARS_PER_TOKEN = 4;

const helpersWork = (reg: ManagerRegistry, id: string): boolean => reg.workerList(id).some((w) => w.status === "running" || w.status === "stopping");
/** A helper or a background shell of the chat still works: stopping the chat would cost that work. */
export const stillWorks = (reg: ManagerRegistry, id: string): boolean => reg.workNow(id).shells.length > 0 || helpersWork(reg, id);

/** What only the host's task store knows (chat.next.ts gives it at start). */
export interface CondenseDesk { db: Database }
/** What the registry tells the condenser. */
export interface CondenseHooks {
  /** A turn of the chat ended, other than a condensing. */
  turnEnded(id: string, ok: boolean): void;
  /** Messages the conversation was too long for wait in the queue, and can be looked after now. */
  tooLong(id: string): void;
  /** How many open tasks and questions the chat has: all of them come along, in the carry-over or with its next turn. */
  openThings(id: string): number;
  /** What the carry-over after the condensing at `at` (ms) left out, as a note for the chat's next turn; null when it holds everything. */
  leftOut(id: string, at: number): string | null;
}
/** A condensing under way: true once Claude Code condensed the chat, false when it did not. */
export interface Condensing { ended: Promise<boolean> }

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
  private readonly now: () => number;

  constructor(private readonly d: CondenserDeps) {
    this.now = d.now ?? Date.now;
    d.reg.useCondenser(this);
    // Only what is due: a round spaced out after a failure keeps its time.
    d.reg.connectionBack = () => d.reg.list().forEach((m) => this.look(m.id));
  }

  turnEnded(id: string, _ok: boolean): void {
    this.tries.delete(id);
    this.look(id); // a message may have waited for just this turn to end
  }

  tooLong(id: string): void {
    void this.repair(id);
  }

  /** Looks after the refused message of `id`, if one waits and its time has come. */
  private look(id: string): void {
    const k = this.d.reg.repairOf(id);
    if (!k) return this.d.reg.dropWaiting(id); // nothing waits any more: a hand-over or another turn took it
    if (!k.gaveUp && this.now() >= k.at) void this.repair(id);
  }

  /** One round for the refused message of `id`; what does not work out is tried again later, and after REPAIRS_MAX rounds he is told it was not sent. */
  private async repair(id: string): Promise<void> {
    if (this.repairing.has(id)) return;
    this.repairing.add(id);
    const { reg, log } = this.d;
    try {
      if (reg.refusalRoute()?.holds(id)) return; // the connection switch sends it
      if ((reg.repairOf(id)?.failed ?? 0) >= REPAIRS_MAX) return this.giveUp(id);
      const done = await this.round(id).catch((err: unknown) => (log(`manager ${id}: looking after its refused message failed: ${msg(err)}`), "failed" as const));
      if (done === "stopped") return this.giveUp(id);
      if (done === "done") reg.dropWaiting(id); // it went
      if (done !== "failed") return;
      const failed = (reg.repairOf(id)?.failed ?? 0) + 1;
      reg.noteRepair(id, { failed, at: this.now() + QUIET_MS, condensed: undefined });
      if (failed >= REPAIRS_MAX) return this.giveUp(id);
      this.tell(id, `${this.what(id)} Your message is kept; the app tries again by itself in a quiet moment`, "ignore");
    } finally {
      this.repairing.delete(id);
    }
  }

  /** Gone, or he pressed Stop, or it ended in a way that leaves the next step to him: nothing goes on by itself then. */
  private stopped(id: string): boolean {
    const m = this.d.reg.list().find((x) => x.id === id);
    return !m || !!m.ownerStopHeld || (m.pid === null && !!m.exit && !COMES_BACK.has(m.exit.reason));
  }

  /**
   * Condense and send it again; when that was done already or does not work, it goes the way of a refusal that is not about size. Never
   * a new chat: only the owner's click starts one. "busy": nothing could be begun now.
   */
  private async round(id: string): Promise<"done" | "busy" | "failed" | "stopped"> {
    const { reg, log, paused } = this.d;
    if (!reg.keepsRefused(id)) return "done"; // another turn took it along
    const rec = reg.list().find((m) => m.id === id);
    if (rec?.resumeAt) return "busy"; // the crash resume brings it back
    if (this.stopped(id)) return "stopped";
    if (paused(id)) return reg.dropWaiting(id), "busy"; // the budget holds it, not a connection
    if (this.notAboutSize(id)) {
      const k = reg.repairOf(id)!;
      if (k.lastTry) return "stopped";
      // The known size is the last answer's: tool results read since may have filled the chat, so look once before giving up.
      const last = k.failed === REPAIRS_MAX - 1 && k.away !== "wait" && !k.condensed && reg.condensedToday(id) < CONDENSE_DAY_MAX;
      return last ? this.condenseLast(id) : this.elsewhere(id);
    }
    // Asked before anything that costs. The message is due again at every look, so it goes as soon as this says yes.
    if (reg.connectionHeld(id)) return await this.waits(id), "busy";
    if (rec!.pid === null && !(await this.wake(id))) return "busy"; // put to sleep meanwhile
    if (!reg.repairOf(id)?.condensed && reg.condensedToday(id) < CONDENSE_DAY_MAX) {
      const run = await reg.condense(id, () => !paused(id), true);
      if (!run) return "busy";
      log(`manager ${id}: the conversation was refused as too long; condensing its memory (known tokens ${reg.condenseTokens(id) ?? "unknown"}, small under ${this.smallUnder(id)})`);
      const ok = await run.ended;
      if (!ok && this.stopped(id)) return "stopped";
      if (!ok) return paused(id) ? "busy" : this.elsewhere(id, "condensing failed");
      if (!reg.keepsRefused(id)) return log(`manager ${id}: memory condensed; the refused message went along with another turn`), "done";
    }
    if (reg.repairOf(id)?.condensed === "fresh") {
      const n = await reg.resendRefused(id);
      log(`manager ${id}: memory condensed; ${n} refused message(s) sent again`);
      return "done";
    }
    return this.elsewhere(id, "condensing did not help");
  }

  /** False while no connection is usable: the message waits for one, and that is no failed round. */
  private async wake(id: string): Promise<boolean> {
    try {
      await this.d.reg.resume(id);
      return true;
    } catch (err) {
      if (noConnection(err)) return await this.waits(id), false;
      throw err;
    }
  }

  /** The chat says why its message waits, once. Only over the refusal itself: any other error is newer and stays. */
  private async waits(id: string): Promise<void> {
    await Promise.resolve(); // the refused turn may still be being recorded
    const stands = this.d.reg.list().find((m) => m.id === id)?.lastError;
    if (!stands || (stands.class === "context" && stands.message !== KEPT_WAITS)) this.tell(id, KEPT_WAITS, "ignore");
  }

  /** One condensing, then the message once more, as the last try. */
  private async condenseLast(id: string): Promise<"done" | "busy" | "stopped"> {
    const { reg, log, paused } = this.d;
    await Promise.resolve(); // the refused turn is still being recorded
    if (reg.connectionHeld(id)) return await this.waits(id), "busy";
    if (reg.list().find((m) => m.id === id)?.pid === null && !(await this.wake(id))) return "busy";
    const run = await reg.condense(id, () => !paused(id), true);
    if (!run) return "busy";
    reg.noteRepair(id, { lastTry: true });
    log(`manager ${id}: still refused as too long; condensing its memory once before giving up (known tokens ${reg.condenseTokens(id) ?? "unknown"}, small under ${this.smallUnder(id)})`);
    if (!(await run.ended)) return "stopped";
    log(`manager ${id}: memory condensed; ${await reg.resendRefused(id)} refused message(s) sent again`);
    return "done";
  }

  /** Under this many tokens "too long" is wrong: a share of the chat's known window, else of the default one. */
  private smallUnder(id: string): number {
    return (this.d.reg.refusalRoute()?.window?.(id) ?? DEFAULT_CONTEXT_WINDOW) * SMALL_SHARE;
  }

  /**
   * Evidence that "too long" is wrong: it was decided already, or the request is known to be small. A new chat, or one just moved,
   * holds little but the waiting text. An unknown size in an older chat proves nothing: condensing is tried then.
   */
  private notAboutSize(id: string): boolean {
    const { reg } = this.d;
    const k = reg.repairOf(id)!;
    if (k.condensed === "fresh") return false; // no refusal since the condensing: they only wait to go
    if (k.away) return true;
    const fresh = k.moved || !!reg.list().find((m) => m.id === id)?.takesOver;
    const tokens = fresh ? 0 : reg.condenseTokens(id);
    const waiting = k.turns.reduce((n, t) => n + (t.sent ? 0 : t.text.length), 0) / CHARS_PER_TOKEN;
    return tokens !== undefined && tokens + waiting < this.smallUnder(id);
  }

  /** Not about size, or condensing is no help: the connection failover switches or waits and sends it; without one it waits here and goes as it is. */
  private async elsewhere(id: string, why = "not about size"): Promise<"done" | "busy" | "stopped"> {
    const { reg, log } = this.d;
    await Promise.resolve(); // the refused turn is still being recorded
    const k = reg.repairOf(id);
    if (!k) return "done";
    if (k.away === "wait") {
      if (this.now() < k.at) return "busy";
      if (reg.list().find((m) => m.id === id)?.pid === null && !(await this.wake(id))) return "busy";
      reg.noteRepair(id, { away: "gone" });
      log(`manager ${id}: ${await reg.resendRefused(id)} refused message(s) sent again`);
      return "done";
    }
    const shells = reg.refusalRoute() ? reg.workNow(id).shells : [];
    if (reg.refusalRoute() && this.holdsForWork(id, k)) return "busy";
    const tokens = reg.condenseTokens(id) ?? "unknown";
    const failed = k.failed + 1; // read now: noting it changes `k`
    reg.shortenRefused(id);
    reg.noteRepair(id, { away: "gone", failed, at: this.now() + QUIET_MS });
    const moved = !!reg.refusalRoute()?.refused(id);
    if (moved && shells.length) this.noteStopped(id, shells);
    log(`manager ${id}: refused as too long, ${why} (known tokens ${tokens}, small under ${this.smallUnder(id)}); ${moved ? "connection failover" : "waiting to send it again"}`);
    if (!moved) {
      if (failed >= REPAIRS_MAX) return "stopped"; // no try is left, so none is promised
      reg.noteRepair(id, { away: "wait" });
      this.tell(id, `${REFUSED} Your message is kept; the app waits and sends it again by itself`, "ignore");
    }
    return "done";
  }

  /**
   * The switch stops the chat, so it waits for running work, and that uses up no round: for helpers until they end, for background
   * shells alone (a server or a watcher may never end) at most QUIET_MS.
   */
  private holdsForWork(id: string, k: KeptChat): boolean {
    const { reg } = this.d;
    if (!stillWorks(reg, id)) return false;
    let waiting = `${REFUSED} Your message is kept; it goes when the running helpers are done`;
    if (!helpersWork(reg, id)) {
      const of = k.turns.at(-1)?.uuid ?? "";
      const since = k.shells?.of === of ? k.shells.since : this.now();
      if (this.now() - since >= QUIET_MS) return false;
      reg.noteRepair(id, { shells: { of, since } });
      waiting = `${REFUSED} Your message is kept; it goes within ${QUIET_MS / MINUTE_MS} minutes, and background commands still running then are stopped`;
    }
    reg.noteRepair(id, { away: "gone" });
    if (reg.list().find((m) => m.id === id)?.lastError?.message !== waiting) this.tell(id, waiting, "ignore");
    return true;
  }

  /**
   * Which background shells the switch stopped goes ahead of the kept message, as a note of the app; the page still shows the message
   * alone. Helpers are named by the registry (workers.outage.ts).
   */
  private noteStopped(id: string, shells: readonly { cmd: string }[]): void {
    const { reg } = this.d;
    const [first, ...rest] = reg.repairOf(id)?.turns ?? [];
    if (!first) return;
    const names = shells.map((s) => `- ${redactSecrets(s.cmd).replace(/\s+/g, " ").trim().slice(0, LEFT_OUT_CHARS)}`);
    const note = ["[claude-manager] Background commands stopped to switch the Claude connection (start again what is still needed):", ...names].join("\n");
    const tail = first.tail ?? (first.app ? undefined : { chars: first.text.length });
    reg.noteRepair(id, { turns: [{ ...first, text: markApp(`${note}\n\n${first.text}`), app: true, ...(tail ? { tail } : {}) }, ...rest] });
  }

  private what(id: string): string {
    return this.d.reg.repairOf(id)?.away ? REFUSED : TOO_LONG;
  }

  private giveUp(id: string): void {
    const { reg, log } = this.d;
    if (!reg.keepsRefused(id) || !reg.list().some((m) => m.id === id)) return;
    log(`manager ${id}: its refused message is kept and goes with the next one`);
    reg.noteRepair(id, { gaveUp: true });
    reg.showRefused(id);
    this.tell(id, `${this.what(id)} Your message is kept and goes with your next one`, "owner");
  }

  private tell(id: string, message: string, next: "ignore" | "owner"): void {
    this.d.reg.noteTurn(id, { ok: false, error: { class: "context", message, at: new Date(this.now()).toISOString(), next, retry: null } });
  }

  private openWork(id: string): { ref: string; text: string }[] {
    const desk = this.d.reg.condenseDesk();
    if (!desk) return [];
    const { requests, tasks, questions } = openWorkOf(desk.db, id);
    const task = (r: { id: number; title: string }) => ({ ref: taskRef(r.id), text: r.title });
    return [...requests.map(task), ...questions.map((q) => ({ ref: `Q-${q.id}`, text: q.text })), ...tasks.map(task)];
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
    const { reg, log } = this.d;
    const chats = reg.list();
    reg.forgetGone();
    for (const id of this.tries.keys()) if (!chats.some((m) => m.id === id)) this.tries.delete(id);
    reg.checkCondensing();
    for (const m of chats) this.look(m.id);
    await Promise.all(chats.map((m) => this.quiet(m).catch((err: unknown) => log(`manager ${m.id}: condensing not started: ${msg(err)}`))));
  }

  private async quiet(m: ManagerRecord): Promise<void> {
    const { reg, log } = this.d;
    const tries = this.tries.get(m.id) ?? 0;
    // After a failed turn the next one would likely fail too.
    if (tries >= TRIES_MAX || m.lastTurnOk === false || reg.condensedToday(m.id) >= CONDENSE_DAY_MAX || !this.due(m.id) || !this.mayCondense(m)) return;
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
