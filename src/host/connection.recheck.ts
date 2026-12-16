import { TestThrottledError } from "../claude/connection.check.ts";
import type { ConnEntry, ConnHealthNow, ConnTestResult } from "../claude/connections.types.ts";
import type { ConnectionsPort } from "./connections.port.ts";

// The cheap automatic recheck of marked connections: a mark is a prediction, so once an exhausted entry's reset time
// passes, every REJECTED_RECHECK_MS for a rejected one, or when the owner changes the list, one tiny real call (the Test
// ping) checks each marked token entry. An ok call clears the mark (recordResult) and parked chats resume; a usage limit
// marks it again with the next backoff; a rejected entry keeps its mark on another 401/403, and a network-type failure
// on it is not recorded at all (it says nothing about the token).

/** How often a rejected (401/403) token entry gets one real call to see whether it works again. */
export const REJECTED_RECHECK_MS = 5 * 60_000;
/** Failures of a rejected entry's recheck that say something about its token: only these are recorded. */
const TOKEN_CLASSES: ReadonlySet<string> = new Set(["auth", "billing"]);

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const isRejected = (h: ConnHealthNow) => h.status === "dead" && h.reason === "rejected";

export interface RecheckDeps {
  port: ConnectionsPort;
  /** One real call through `entry` (connection.check.ts testConnection); throws TestThrottledError inside its cooldown. `signal` kills it. */
  probe: (entry: ConnEntry, signal: AbortSignal) => Promise<ConnTestResult>;
  /** A recheck went through: chats waiting for a usable connection go now. */
  onOk: () => void;
  log: (line: string) => void;
  now?: () => number;
}

export class ConnectionRecheck {
  /** Token entries seen exhausted, with their reset time; one whose time passed is rechecked at the next tick. */
  private readonly watched = new Map<string, string>();
  /** Token entries seen rejected, with when they were first seen or last checked (ms): due REJECTED_RECHECK_MS later. */
  private readonly rejected = new Map<string, number>();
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

  /** Each host minute: notes marked entries and rechecks exhausted ones past their reset time, rejected ones every REJECTED_RECHECK_MS. */
  tick(): Promise<void> {
    const now = new Date(this.now());
    const due = [...this.retry];
    this.retry.clear();
    for (const e of this.d.port.list().entries) {
      if (e.kind !== "token" || due.includes(e.id)) continue;
      const h = this.d.port.health(e, now);
      if (isRejected(h)) {
        const since = this.rejected.get(e.id);
        if (since === undefined) this.rejected.set(e.id, now.getTime());
        else if (now.getTime() - since >= REJECTED_RECHECK_MS) due.push(e.id);
        continue;
      }
      this.rejected.delete(e.id); // cleared by a real call, or its token replaced
      const seen = this.watched.get(e.id);
      if (h.status === "exhausted" && h.until) this.watched.set(e.id, h.until);
      else if (seen !== undefined && h.status === "ok" && Date.parse(seen) <= now.getTime()) due.push(e.id);
      else this.watched.delete(e.id); // cleared early by a real call, rejected, or its token replaced
    }
    return this.check(due);
  }

  /** The owner changed the list: every token entry exhausted or rejected now gets one real call. */
  ownerChanged(): Promise<void> {
    const now = new Date(this.now());
    const marked = (e: ConnEntry) => {
      const h = this.d.port.health(e, now);
      return h.status === "exhausted" || isRejected(h);
    };
    return this.check(this.d.port.list().entries.filter((e) => e.kind === "token" && marked(e)).map((e) => e.id));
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
        this.watched.delete(id);
        if (this.rejected.has(id)) this.rejected.set(id, this.now()); // the next check of a rejected entry is one interval on
        const entry = this.d.port.list().entries.find((e) => e.id === id);
        if (entry && !(await this.one(entry))) return later(ids.slice(i));
      }
    } finally {
      this.busy = false;
    }
  }

  /** False when the probe was refused by the Test cooldown (retry later); every other outcome is recorded or logged. */
  private async one(entry: ConnEntry): Promise<boolean> {
    const wasRejected = isRejected(this.d.port.health(entry, new Date(this.now())));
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
    const at = new Date(this.now());
    const cls = r.errorClass ?? "unknown";
    const mark = wasRejected ? "rejected" : "exhausted";
    if (!r.ok && wasRejected && !TOKEN_CLASSES.has(cls)) {
      this.d.log(`connection ${entry.id}: recheck of the rejected mark inconclusive (${cls}); mark kept, checked again later`);
      return true;
    }
    this.d.port.result(entry, r.ok ? { ok: true } : { ok: false, errorClass: cls }, at);
    if (r.ok) this.rejected.delete(entry.id);
    this.d.log(`connection ${entry.id}: recheck ${r.ok ? `ok, ${mark} mark cleared` : `failed (${cls}), ${mark} mark kept`}`);
    if (r.ok) this.d.onOk();
    else if (r.errorClass === "rate_limit") this.d.port.mark(entry, { kind: "rate_limit" }, at);
    return true;
  }
}
