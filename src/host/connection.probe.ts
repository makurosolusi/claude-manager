import type { ConnEntry, ConnTestResult } from "../claude/connections.types.ts";

// One cheap real call through an entry, shared by every chat waiting on that entry at the same time: before the session
// failover (connection.failover.ts) marks it after a 401/403, and before a parked chat resumes on it. Aborted on host stop.

/** ok: the call went through; failed: the token was refused (auth, billing); unknown: no answer about the token (network, 5xx, a probe that could not run). */
export type ProbeVerdict = "ok" | "failed" | "unknown";

/** Probe failures that say something about the token itself. */
const TOKEN_CLASSES: ReadonlySet<string> = new Set(["auth", "billing"]);

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** A verdict this young is reused rather than calling again: the host's own pacing, apart from the owner's Test cooldown. */
export const PROBE_REUSE_MS = 5_000;

export class ProbeGate {
  /** The running check per entry. */
  private readonly running = new Map<string, Promise<ProbeVerdict>>();
  /** The last verdict per entry and when it came (ms). */
  private readonly last = new Map<string, { at: number; verdict: ProbeVerdict }>();
  /** Aborted by `dispose`: kills a running check. */
  private readonly stop = new AbortController();

  constructor(private readonly d: { probe?: (entry: ConnEntry, signal: AbortSignal) => Promise<ConnTestResult>; log: (line: string) => void; now: () => number }) {}

  /** False when no probe is wired (tests): the failure is taken as it is. */
  get enabled(): boolean {
    return !!this.d.probe;
  }

  /** The verdict of one real call through `entry`, joined when one is already running, reused within PROBE_REUSE_MS. */
  check(entry: ConnEntry): Promise<ProbeVerdict> {
    const recent = this.last.get(entry.id);
    if (recent && this.d.now() - recent.at < PROBE_REUSE_MS) return Promise.resolve(recent.verdict);
    let check = this.running.get(entry.id);
    if (!check) {
      const verdict = (r: ConnTestResult): ProbeVerdict => (r.ok ? "ok" : TOKEN_CLASSES.has(r.errorClass ?? "") ? "failed" : this.unknown(entry, r.errorClass ?? "unknown"));
      const keep = (v: ProbeVerdict) => (this.last.set(entry.id, { at: this.d.now(), verdict: v }), v);
      check = this.d.probe!(entry, this.stop.signal).then(verdict, (err: unknown) => this.unknown(entry, `could not run: ${msg(err)}`)).then(keep).finally(() => this.running.delete(entry.id));
      this.running.set(entry.id, check);
    }
    return check;
  }

  dispose(): void {
    this.stop.abort();
  }

  private unknown(entry: ConnEntry, why: string): ProbeVerdict {
    this.d.log(`connection ${entry.id}: check inconclusive (${why}); no mark from it`);
    return "unknown";
  }
}
