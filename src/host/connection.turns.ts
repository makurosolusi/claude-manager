import type { ConnEntry, ConnErrorClass } from "../claude/connections.types.ts";
import type { ConnectionsPort } from "./connections.port.ts";
import type { TurnError } from "./connection.types.ts";
import type { ManagerRegistry } from "./manager.registry.ts";

// How each chat turn ended, for the honest status: `lastTurnOk` / `lastError` on the manager record, and the latest real
// call result of the connection it ran on (the Connections card's "connected"). Used by connection.failover.ts.

type Outcome = { ok: true } | { ok: false; errorClass: ConnErrorClass };

export class TurnResults {
  /** The worst failure seen during each manager's running turn, for `lastError` at its end. */
  private readonly fails = new Map<string, Omit<TurnError, "at">>();
  /** `id|fp` of entries whose last recorded result is ok (this host run): later good turns write nothing. */
  private readonly okRecorded = new Set<string>();

  constructor(private readonly d: { registry: Pick<ManagerRegistry, "noteTurn">; port: ConnectionsPort; now: () => number; log: (line: string) => void }) {}

  /** A connection failure in `id`'s running turn (it wins over a server error). */
  seen(id: string, f: Omit<TurnError, "at">): void {
    this.fails.set(id, f);
  }

  /** A 5xx retry in `id`'s running turn; Claude Code retries it by itself. */
  server(id: string, status: number, error: string): void {
    if (!this.fails.has(id)) this.fails.set(id, { class: "server", message: `Claude API answered ${status} (${error}); Claude Code retries by itself` });
  }

  /** The turn ended: the record and the entry's result, unless the failover reports this turn itself (`own`). True when good. */
  end(id: string, isError: boolean, entry: ConnEntry | undefined, own: boolean): boolean {
    const fail = this.fails.get(id);
    this.fails.delete(id);
    if (own) return false;
    if (!isError) {
      if (entry) this.result(entry, { ok: true });
      this.d.registry.noteTurn(id, { ok: true });
      return true;
    }
    if (entry && fail?.class === "server") this.result(entry, { ok: false, errorClass: "server" });
    this.error(id, fail ?? { class: "unknown", message: "the turn ended with an error" });
    return false;
  }

  /**
   * The latest real call result of an entry (state file); a run of good turns on one token writes once, unless the entry
   * got marked meanwhile (a recheck or another process): then the good turn is written again and clears that mark.
   */
  result(entry: ConnEntry, outcome: Outcome): void {
    const key = `${entry.id}|${this.d.port.fp(entry) ?? ""}`;
    if (outcome.ok && this.okRecorded.has(key) && this.d.port.health(entry, new Date(this.d.now())).status === "ok") return;
    try {
      this.d.port.result(entry, outcome, new Date(this.d.now()));
    } catch (err) {
      return this.d.log(`connection ${entry.id}: recording the call result failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (outcome.ok) this.okRecorded.add(key);
    else this.okRecorded.delete(key);
  }

  /** `lastTurnOk: false` with `e` on the manager record now. */
  error(id: string, e: Omit<TurnError, "at">): void {
    try {
      this.d.registry.noteTurn(id, { ok: false, error: { ...e, at: new Date(this.d.now()).toISOString() } });
    } catch (err) {
      this.d.log(`manager ${id}: recording the turn error failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
