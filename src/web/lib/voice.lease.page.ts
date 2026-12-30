import { LEASE_ASK_MS, leaseEnd, silentAt } from "../../server/voice.lease.ts";
import { holdForLine, pausedByOwner } from "./voice.stop.ts";

// This page's lease on the voice (docs/plans/one-voice-lease-t2345.md): it asks when it gets a reply and every second while it has one, and
// every player here is held while no lease runs. Without an answer it stays held where it is; the next yes lets it go on.

export interface PageLeaseDeps {
  /** Asks the dashboard server; false while the line is down. */
  ask: (n: number) => boolean;
  /** This page has a reply of the dashboard server to read. */
  holds: () => boolean;
  /** Another page has it: drop it here. */
  lose: () => void;
  askMs?: number;
}

/** A timeout stands still while the computer sleeps, so the lease is also looked at this often. */
const BEAT_MS = 250;

/** Time that passed, also asleep and when the computer's clock is set back. */
let wall = Date.now(), mono = performance.now(), passed = 0;
function clock(): number {
  const w = Date.now(), m = performance.now();
  passed += Math.max(0, w - wall, m - mono);
  [wall, mono] = [w, m];
  return passed;
}

export class PageLease {
  private readonly asked = new Map<number, number>(); // question -> when it was asked
  private n = 0;
  private end = -Infinity;
  private asking: ReturnType<typeof setInterval> | null = null;
  private beat: ReturnType<typeof setInterval> | null = null;
  private silence: ReturnType<typeof setTimeout> | null = null;
  /** The page closes, or rests in the browser's back/forward memory: it asks for nothing until it is shown again. */
  gone = false;
  constructor(private readonly d: PageLeaseDeps) {}

  fresh(): boolean { return clock() < silentAt(this.end, document.visibilityState === "hidden"); }

  /** Something changed here: a clip came, he paused or went on, the reply is over, the page was hidden. */
  check(): void {
    const holds = this.d.holds();
    if (!holds || this.gone || pausedByOwner()) {
      this.giveUp();
      return holdForLine(holds); // going on after his pause needs a new yes
    }
    if (!this.asking) {
      this.asking = setInterval(() => this.ask(), this.d.askMs ?? LEASE_ASK_MS);
      this.beat = setInterval(() => this.gate(), BEAT_MS);
      this.ask();
    }
    this.gate();
  }

  ask(): void {
    const at = clock();
    if (this.asking && this.d.ask(this.n + 1)) this.asked.set(++this.n, at);
    this.gate();
  }

  answer(n: number, ms: number): void {
    const at = this.asked.get(n);
    if (at === undefined) return; // asked before it gave the voice back
    for (const k of this.asked.keys()) if (k <= n) this.asked.delete(k);
    if (ms === 0) return this.d.lose();
    this.end = Math.max(this.end, leaseEnd(at, ms));
    this.gate();
  }

  /** No lease, and no answer still on its way counts. */
  giveUp(): void {
    this.asked.clear();
    this.end = -Infinity;
    if (this.asking) clearInterval(this.asking);
    if (this.beat) clearInterval(this.beat);
    if (this.silence) clearTimeout(this.silence);
    this.asking = this.beat = this.silence = null;
  }

  /** The page closes: silent, and no more questions, whoever calls `check` or `ask`. */
  leave(): void {
    this.gone = true;
    this.check();
  }

  private gate(): void {
    if (!this.asking) return;
    if (this.silence) clearTimeout(this.silence);
    this.silence = null;
    const left = silentAt(this.end, document.visibilityState === "hidden") - clock();
    if (left > 0) this.silence = setTimeout(() => this.gate(), left);
    holdForLine(left <= 0);
  }
}
