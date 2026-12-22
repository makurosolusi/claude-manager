import type { ProviderStatus, SpeechFail, SpeechProviderId, SpeechRole } from "./speech.types.ts";

// Per-provider health, in memory per process (the host and the dashboard server each keep their own). The clock is injected.
//   rate (429)                   cool down for retry-after, clamped 30 s to 24 h; without it 60 s x 2^strikes, max 30 min
//   billing (402)                cool down 1 h
//   server / network / timeout   move on now; a 2nd failure in a row cools down 5 min
//   auth (401 / 403)             refused until the fingerprint changes
//   input (400 / 413 / 415 / 422) no cooldown
// The fingerprint (speech.address.ts `accessPrint`) covers the key and the address: once either changes, nothing above holds.

export const COOLDOWN_S = { rateMin: 30, rateMax: 86_400, rateBase: 60, rateBackoffMax: 1_800, billing: 3_600, down: 300 } as const;

interface State {
  until: number | null;
  /** What the running cooldown is for. */
  kind: "limit" | "down" | null;
  rateStrikes: number;
  downStrikes: number;
  /** Fingerprint the provider refused; a different one is tried again. */
  refused: string | null;
  /** Fingerprint the failures were seen with; undefined = they hold for any. */
  print?: string;
}

/** A short fingerprint of a key: tells a changed key from the refused one without keeping the key. */
export const keyPrint = (key: string): string => new Bun.CryptoHasher("sha256").update(key).digest("hex").slice(0, 16);

export interface HealthView {
  status: ProviderStatus;
  until: number | null;
}

export class SpeechHealth {
  private readonly states = new Map<SpeechProviderId, State>();
  private readonly firstSeen = new Map<SpeechRole, string>();

  constructor(private readonly now: () => number = Date.now) {}

  private state(id: SpeechProviderId): State {
    let s = this.states.get(id);
    if (!s) this.states.set(id, (s = { until: null, kind: null, rateStrikes: 0, downStrikes: 0, refused: null }));
    return s;
  }

  /** Records a failure; returns the time (ms) the provider cools down until, null when it does not. */
  fail(id: SpeechProviderId, cls: SpeechFail, o: { retryAfterS?: number | null; keyPrint?: string } = {}): number | null {
    if (o.keyPrint !== undefined && this.state(id).print !== o.keyPrint) this.ok(id); // failures of another key or address don't add up with this one
    const s = this.state(id);
    s.print = o.keyPrint;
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
      s.refused = o.keyPrint ?? "";
      return null;
    }
    if (cls === "input") return null;
    s.downStrikes++;
    return s.downStrikes >= 2 ? cool(COOLDOWN_S.down, "down") : null;
  }

  /** A success clears strikes, cooldown and refusal. */
  ok(id: SpeechProviderId): void {
    this.states.set(id, { until: null, kind: null, rateStrikes: 0, downStrikes: 0, refused: null });
  }

  /** The provider's state for a fingerprint (null = no key saved). */
  view(id: SpeechProviderId, print: string | null): HealthView {
    if (print === null) return { status: "needs-key", until: null };
    const s = this.states.get(id);
    if (!s || (s.print !== undefined && s.print !== print)) return { status: "ready", until: null };
    if (s.refused !== null && s.refused === print) return { status: "refused", until: null };
    if (s.until !== null && s.until > this.now()) return { status: s.kind === "down" ? "down" : "limit", until: s.until };
    return { status: "ready", until: null };
  }

  /**
   * Providers to try, in list order: those with a key, not refused and not cooling down. When every keyed one is cooling
   * down, only the one that recovers first (tried once). A refused key is never tried.
   */
  plan(ids: readonly SpeechProviderId[], print: (id: SpeechProviderId) => string | null): SpeechProviderId[] {
    const views = ids.map((id) => ({ id, v: this.view(id, print(id)) }));
    const ready = views.filter((x) => x.v.status === "ready").map((x) => x.id);
    if (ready.length) return ready;
    const cooling = views.filter((x) => x.v.until !== null).sort((a, b) => a.v.until! - b.v.until!);
    return cooling.length ? [cooling[0]!.id] : [];
  }

  /** True when `state` of the role's first provider differs from the last one seen (the first call only reports a problem). */
  firstChanged(role: SpeechRole, state: string): boolean {
    const was = this.firstSeen.get(role) ?? "ready";
    this.firstSeen.set(role, state);
    return was !== state;
  }
}
