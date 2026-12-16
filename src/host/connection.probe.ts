import type { ConnEntry, ConnTestResult } from "../claude/connections.types.ts";

// One cheap real call through an entry before the session failover (connection.failover.ts) marks it, shared by every
// chat failing on that entry at the same time. Aborted on host stop.

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

export class ProbeGate {
  /** The running check per entry: true when the call went through. */
  private readonly running = new Map<string, Promise<boolean>>();
  /** Aborted by `dispose`: kills a running check. */
  private readonly stop = new AbortController();

  constructor(private readonly d: { probe?: (entry: ConnEntry, signal: AbortSignal) => Promise<ConnTestResult>; log: (line: string) => void }) {}

  /** False when no probe is wired (tests): the failure is taken as it is. */
  get enabled(): boolean {
    return !!this.d.probe;
  }

  /** The answer of one real call through `entry`, joined when one is already running. */
  check(entry: ConnEntry): Promise<boolean> {
    let check = this.running.get(entry.id);
    if (!check) {
      const failed = (err: unknown) => (this.d.log(`connection ${entry.id}: check before marking it rejected could not run: ${msg(err)}`), false);
      check = this.d.probe!(entry, this.stop.signal).then((r) => r.ok, failed).finally(() => this.running.delete(entry.id));
      this.running.set(entry.id, check);
    }
    return check;
  }

  dispose(): void {
    this.stop.abort();
  }
}
