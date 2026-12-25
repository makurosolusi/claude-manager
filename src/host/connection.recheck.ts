import { TestThrottledError } from "../claude/connection.check.ts";
import { tryOrder } from "../claude/connections.pick.ts";
import type { ConnEntry, ConnHealthNow, ConnTestResult } from "../claude/connections.types.ts";
import type { ConnectionsPort } from "./connections.port.ts";

// The cheap automatic recheck of marked connections: a mark is a hypothesis, so once an exhausted entry's reset time
// passes, on the RECHECK_BACKOFF_MS schedule for a dead one (rejected or billing), or when the owner changes the list,
// one tiny real call (the Test ping) checks each marked entry, token or login. An ok call clears the mark (recordResult) and parked
// chats resume; a usage limit marks it again with the next backoff; a dead entry keeps its mark on another 401/403 or
// billing error, and a network-type failure on it is not recorded at all (it says nothing about the token).
//
// While a chat waits for a connection, an exhausted entry is also checked on RECHECK_BACKOFF_MS before its reset time:
// that time is a prediction, and the owner may have his quota back earlier. Not for a mark from a quota reading: a tiny
// call still fits there, so only the reset time or the owner's Test ends it. What one check costs: a refused one (still at
// its limit) uses nothing; one that goes through is a one-word turn without tools, a few thousand input tokens, capped at
// TEST_BUDGET_USD (connection.check.ts), and it is the last one, as the chat then goes on.

/** The wait before each next recheck of a dead entry (and of parked chats): 1, 2, 5, then every 10 min. */
export const RECHECK_BACKOFF_MS = [60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000] as const;
/** The wait before recheck number `step` (0-based), staying at the last one. */
export const recheckDelay = (step: number): number => RECHECK_BACKOFF_MS[Math.min(step, RECHECK_BACKOFF_MS.length - 1)]!;
/** Failures of a dead entry's recheck that say something about its token: only these are recorded. */
const TOKEN_CLASSES: ReadonlySet<string> = new Set(["auth", "billing"]);

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const isDead = (h: ConnHealthNow) => h.status === "dead";

export interface RecheckDeps {
  port: ConnectionsPort;
  /** One real call through `entry`, token or login (connection.check.ts probeConnection); a TestThrottledError means retry later. `signal` kills it. */
  probe: (entry: ConnEntry, signal: AbortSignal) => Promise<ConnTestResult>;
  /** A recheck of `entry` went through: chats waiting for a usable connection go now, and an entry above the current one takes over. */
  onOk: (entry: ConnEntry) => void;
  /** The owner picked the current entry himself: the top entry is not watched then (default never). */
  ownerKept?: () => boolean;
  /** A chat waits for a usable connection: exhausted entries are checked before their reset time too (default never). */
  parked?: () => boolean;
  log: (line: string) => void;
  now?: () => number;
}

export class ConnectionRecheck {
  /** Entries seen exhausted, with their reset time; one whose time passed is rechecked at the next tick. */
  private readonly watched = new Map<string, string>();
  /** Entries seen dead: when first seen or last checked (ms), and how many checks failed (the backoff step). */
  private readonly dead = new Map<string, { since: number; step: number }>();
  /** Exhausted entries while a chat is parked: the same backoff, until their reset time or the end of the wait. */
  private readonly early = new Map<string, { since: number; step: number }>();
  /** The unmarked top entry while a lower one is current: when first seen or last checked (ms), and how many checks ran. */
  private top: { id: string; since: number; step: number } | null = null;
  /** Checks that could not run (another check or a Test was running): run at the next tick. */
  private readonly retry = new Set<string>();
  private busy = false;
  private readonly now: () => number;
  /** Aborted by `dispose`: kills a running probe, and nothing is checked or written after it. */
  private readonly stop = new AbortController();

  constructor(private readonly d: RecheckDeps) {
    this.now = d.now ?? Date.now;
  }

  /** Host stop: the running probe is killed and its result never written; later ticks do nothing. */
  dispose(): void {
    this.stop.abort();
  }

  /** Each host minute: notes marked entries and rechecks exhausted ones past their reset time, dead ones on RECHECK_BACKOFF_MS. */
  tick(): Promise<void> {
    const now = new Date(this.now());
    const due = [...this.retry];
    this.retry.clear();
    const parked = this.d.parked?.() ?? false;
    /** Notes `id` the first time; due once its wait since then (or since its last check) passed. */
    const backoff = (map: Map<string, { since: number; step: number }>, id: string) => {
      const seen = map.get(id);
      if (!seen) map.set(id, { since: now.getTime(), step: 0 });
      else if (now.getTime() - seen.since >= recheckDelay(seen.step)) due.push(id);
    };
    for (const e of this.d.port.list().entries) {
      if (due.includes(e.id)) continue; // a login entry too: its mark is rechecked the same way
      const h = this.d.port.health(e, now);
      if (parked && h.status === "exhausted" && !h.quota) backoff(this.early, e.id);
      else this.early.delete(e.id);
      if (isDead(h)) {
        backoff(this.dead, e.id);
        continue;
      }
      this.dead.delete(e.id); // cleared by a real call, or its token replaced
      const seen = this.watched.get(e.id);
      if (h.status === "exhausted" && h.until) this.watched.set(e.id, h.until);
      else if (seen !== undefined && h.status === "ok" && Date.parse(seen) <= now.getTime()) due.push(e.id);
      else this.watched.delete(e.id); // cleared early by a real call, rejected, or its token replaced
    }
    this.watchTop(now, due);
    return this.check(due);
  }

  /**
   * While a lower entry is current and the top one is unmarked (its mark ran out or was never set), the top gets one real
   * call on RECHECK_BACKOFF_MS; an ok one hands it to `onOk`, which moves the chats back. Never while the owner kept his pick.
   */
  private watchTop(now: Date, due: string[]): void {
    const top = tryOrder(this.d.port.list())[0];
    const cur = this.d.port.pick(now).entry;
    if (!top || !cur || cur.id === top.id || this.d.port.health(top, now).status !== "ok" || this.d.ownerKept?.()) return void (this.top = null);
    if (this.top?.id !== top.id) return void (this.top = { id: top.id, since: now.getTime(), step: 0 });
    if (due.includes(top.id) || now.getTime() - this.top.since < recheckDelay(this.top.step)) return;
    this.top = { id: top.id, since: now.getTime(), step: this.top.step + 1 };
    due.push(top.id);
  }

  /** The owner changed the list: every entry exhausted or dead, or with no real call on its token yet (new or re-tokened), gets one real call now. */
  ownerChanged(): Promise<void> {
    const now = new Date(this.now());
    const due = (e: ConnEntry) => this.d.port.health(e, now).status !== "ok" || !this.d.port.tested(e);
    return this.check(this.d.port.list().entries.filter(due).map((e) => e.id));
  }

  /** One at a time; ids that can't run now (a check or a Test is already running) stay due for the next tick. */
  private async check(ids: string[]): Promise<void> {
    if (!ids.length || this.stop.signal.aborted) return;
    const later = (rest: string[]) => rest.forEach((id) => this.retry.add(id));
    if (this.busy) return later(ids);
    this.busy = true;
    try {
      for (const [i, id] of ids.entries()) {
        if (this.stop.signal.aborted) return;
        if (Date.parse(this.watched.get(id) ?? "") <= this.now()) this.watched.delete(id); // an early check leaves the one at the reset time
        for (const map of [this.dead, this.early]) {
          const seen = map.get(id);
          if (seen) map.set(id, { since: this.now(), step: seen.step + 1 }); // unless it clears, the next check waits longer
        }
        const entry = this.d.port.list().entries.find((e) => e.id === id);
        if (entry && !entry.paused && !(await this.one(entry))) return later(ids.slice(i));
      }
    } finally {
      this.busy = false;
    }
  }

  /** False when the probe was refused by the Test cooldown (retry later); every other outcome is recorded or logged. */
  private async one(entry: ConnEntry): Promise<boolean> {
    const health = () => this.d.port.health(entry, new Date(this.now()));
    if (health().quota) return true; // a tiny call still fits in a used-up quota: it proves nothing until the reset
    const wasDead = isDead(health());
    let r: ConnTestResult;
    try {
      r = await this.d.probe(entry, this.stop.signal);
    } catch (err) {
      if (this.stop.signal.aborted) return true; // host stopping: nothing to record
      if (err instanceof TestThrottledError) return false;
      this.d.log(`connection ${entry.id}: recheck could not run: ${msg(err)}`);
      return true;
    }
    if (this.stop.signal.aborted) return true; // the host stopped while it ran: never write after that
    if (health().quota) return true; // marked by a quota reading while it ran
    const at = new Date(this.now());
    const cls = r.errorClass ?? "unknown";
    const mark = wasDead ? "rejected" : "exhausted";
    if (!r.ok && wasDead && !TOKEN_CLASSES.has(cls)) {
      this.d.log(`connection ${entry.id}: recheck of the rejected mark inconclusive (${cls}); mark kept, checked again later`);
      return true;
    }
    this.d.port.result(entry, r.ok ? { ok: true } : { ok: false, errorClass: cls }, at);
    if (r.ok) this.dead.delete(entry.id);
    this.d.log(`connection ${entry.id}: recheck ${r.ok ? `ok, ${mark} mark cleared` : `failed (${cls}), ${mark} mark kept`}`);
    if (r.ok) this.d.onOk(entry);
    else if (r.errorClass === "rate_limit" || r.errorClass === "billing") this.d.port.mark(entry, { kind: r.errorClass }, at); // no change on one already marked so
    return true;
  }
}
