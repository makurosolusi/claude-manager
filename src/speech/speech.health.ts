import type { ProviderStatus, SpeechFail, SpeechProviderId } from "./speech.types.ts";

// The health of who listens and speaks, in memory per process (the host and the dashboard server each keep their own). The clock is injected.
//   rate (429)                   cool down for retry-after, clamped 30 s to 24 h; without it 60 s x 2^strikes, max 30 min
//   billing (402)                cool down 1 h
//   server / network / timeout   move on now; a 2nd failure in a row cools down 5 min
//   auth (401 / 403)             refused until a call succeeds
//   input (400 / 413 / 415 / 422) no cooldown

const COOLDOWN_S = { rateMin: 30, rateMax: 86_400, rateBase: 60, rateBackoffMax: 1_800, billing: 3_600, down: 300 } as const;

interface State {
  until: number | null;
  /** What the running cooldown is for. */
  kind: "limit" | "down" | null;
  rateStrikes: number;
  downStrikes: number;
  refused: boolean;
}

interface HealthView {
  status: ProviderStatus;
  until: number | null;
}

export class SpeechHealth {
  private readonly states = new Map<SpeechProviderId, State>();

  constructor(private readonly now: () => number = Date.now) {}

  private state(id: SpeechProviderId): State {
    let s = this.states.get(id);
    if (!s) this.states.set(id, (s = { until: null, kind: null, rateStrikes: 0, downStrikes: 0, refused: false }));
    return s;
  }

  /** Records a failure; returns the time (ms) it cools down until, null when it does not. */
  fail(id: SpeechProviderId, cls: SpeechFail, o: { retryAfterS?: number | null } = {}): number | null {
    const s = this.state(id);
    const now = this.now();
    const cool = (seconds: number, kind: State["kind"]) => {
      s.until = now + seconds * 1000;
      s.kind = kind;
      return s.until;
    };
    if (cls === "rate") {
      const after = o.retryAfterS;
      const seconds = after != null && Number.isFinite(after) ? Math.min(Math.max(after, COOLDOWN_S.rateMin), COOLDOWN_S.rateMax) : Math.min(COOLDOWN_S.rateBase * 2 ** s.rateStrikes, COOLDOWN_S.rateBackoffMax);
      s.rateStrikes++;
      return cool(seconds, "limit");
    }
    if (cls === "billing") return cool(COOLDOWN_S.billing, "limit");
    if (cls === "auth") {
      s.refused = true;
      return null;
    }
    if (cls === "input") return null;
    s.downStrikes++;
    return s.downStrikes >= 2 ? cool(COOLDOWN_S.down, "down") : null;
  }

  /** A success clears strikes, cooldown and refusal. */
  ok(id: SpeechProviderId): void {
    this.states.delete(id);
  }

  /** Its state for a caller's `print` (null = needs a key). A refusal holds only for "", the callers that name no access. */
  view(id: SpeechProviderId, print: string | null): HealthView {
    if (print === null) return { status: "needs-key", until: null };
    const s = this.states.get(id);
    if (!s) return { status: "ready", until: null };
    if (s.refused && print === "") return { status: "refused", until: null };
    if (s.until !== null && s.until > this.now()) return { status: s.kind === "down" ? "down" : "limit", until: s.until };
    return { status: "ready", until: null };
  }
}
