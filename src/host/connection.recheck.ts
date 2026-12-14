import { TestThrottledError } from "../claude/connection.check.ts";
import type { ConnEntry, ConnTestResult } from "../claude/connections.types.ts";
import type { ConnectionsPort } from "./connections.port.ts";

// The cheap automatic recheck of exhausted connections: an exhausted mark is a prediction (a reset time), so once that
// time passes, or the owner changes the list, one tiny real call (the Test ping) checks each marked token entry. An ok
// call clears the mark (recordResult) and parked chats resume; a usage limit marks it again with the next backoff.

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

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

  /** Each host minute: notes exhausted entries and rechecks those whose reset time has passed. */
  tick(): Promise<void> {
    const now = new Date(this.now());
    const due = [...this.retry];
    this.retry.clear();
    for (const e of this.d.port.list().entries) {
      if (e.kind !== "token" || due.includes(e.id)) continue;
      const h = this.d.port.health(e, now);
      const seen = this.watched.get(e.id);
      if (h.status === "exhausted" && h.until) this.watched.set(e.id, h.until);
      else if (seen !== undefined && h.status === "ok" && Date.parse(seen) <= now.getTime()) due.push(e.id);
      else this.watched.delete(e.id); // cleared early by a real call, rejected, or its token replaced
    }
    return this.check(due);
  }

  /** The owner changed the list: every token entry exhausted now gets one real call. */
  ownerChanged(): Promise<void> {
    const now = new Date(this.now());
    return this.check(this.d.port.list().entries.filter((e) => e.kind === "token" && this.d.port.health(e, now).status === "exhausted").map((e) => e.id));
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
        const entry = this.d.port.list().entries.find((e) => e.id === id);
        if (entry && !(await this.one(entry))) return later(ids.slice(i));
      }
    } finally {
      this.busy = false;
    }
  }

  /** False when the probe was refused by the Test cooldown (retry later); every other outcome is recorded or logged. */
  private async one(entry: ConnEntry): Promise<boolean> {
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
    this.d.port.result(entry, r.ok ? { ok: true } : { ok: false, errorClass: r.errorClass ?? "unknown" }, at);
    this.d.log(`connection ${entry.id}: recheck ${r.ok ? "ok, exhausted mark cleared" : `failed (${r.errorClass ?? "unknown"})`}`);
    if (r.ok) this.d.onOk();
    else if (r.errorClass === "rate_limit") this.d.port.mark(entry, { kind: "rate_limit" }, at);
    return true;
  }
}
