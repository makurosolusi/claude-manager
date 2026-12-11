import { PROBE_TIMEOUT_MS } from "./remotes.probe.ts";

// On the laptop: keeps each connected remote's <label>.localhost registered. A remote upgraded (or reinstalled) while its tunnel stays
// up never saw a (re)connect, so the steady probe also asks the remote's dashboard whether it accepts the label and runs `nodes label`
// again when it does not: at once on every (re)connect, otherwise at most once per LABEL_RETRY_MS per remote.

/** Least gap between two `nodes label` calls for one remote outside a (re)connect: a remote that never accepts labels costs one ssh per gap. */
export const LABEL_RETRY_MS = 10 * 60_000;
/** The error the dashboard's Host guard answers with (dashboard.api.ts guard). */
const FORBIDDEN_HOST = "forbidden host";
const HTTP_FORBIDDEN = 403;
/** Host-guarded and the cheapest: the guard refuses a foreign Host (403) before the method check (405), so nothing runs. */
const CHECK_PATH = "/api/meta";
const CHECK_METHOD = "OPTIONS";

/** Result of `nodes label` over ssh (remotes.register.ts registerLabel). */
export type RegisterLabel = (name: string, alias: string) => Promise<{ label: string; ok: boolean; reason: string | null }>;
/** Whether the dashboard behind the tunnel on `port` accepts Host `<label>.localhost:<port>`; null = no answer (the tunnel probe decides). */
export type CheckLabel = (port: number, label: string) => Promise<boolean | null>;

/** One OPTIONS request over the tunnel with the name as Host: 403 "forbidden host" = the remote does not know the label. */
export async function labelAccepted(port: number, label: string): Promise<boolean | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}${CHECK_PATH}`, { method: CHECK_METHOD, headers: { host: `${label}.localhost:${port}` }, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    if (res.status !== HTTP_FORBIDDEN) { await res.body?.cancel(); return true; }
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
    return body?.error !== FORBIDDEN_HOST;
  } catch {
    return null; // no answer: the tunnel's own probe counts the miss
  }
}

/** What the sync needs to know of one connected tunnel: `label` is the accepted one (null = 127.0.0.1), `stored` the laptop's label for it. */
export interface LabelTarget { name: string; alias: string; localPort: number; label: string | null; stored: string | null }

export interface LabelSyncDeps { registerLabel?: RegisterLabel; checkLabel?: CheckLabel; now: () => number; log: (line: string) => void }

/**
 * Called after every answered probe of a connected tunnel (`arrived` = the first after a (re)connect). Resolves to the verdict on the
 * label (null = use 127.0.0.1), or undefined when it learned nothing. The HTTP check is trusted over the ssh result: a name the remote
 * answers to is shown even when `nodes label` just failed, and a refused one is hidden at once, inside the retry window too.
 * A reconnect while a call for the same remote is in flight shares that call's result instead of being dropped.
 */
export function createLabelSync(d: LabelSyncDeps): (t: LabelTarget, arrived: boolean) => Promise<{ label: string | null } | undefined> {
  const check = d.checkLabel ?? labelAccepted;
  const lastTry = new Map<string, number>();
  const inFlight = new Map<string, Promise<{ label: string | null } | undefined>>();

  /** `nodes label` over ssh: the accepted label, or null with the label the laptop keeps for it. */
  async function register(t: LabelTarget): Promise<{ ok: boolean; label: string | null }> {
    lastTry.set(t.name, d.now());
    try {
      const r = await d.registerLabel!(t.name, t.alias);
      if (!r.ok) d.log(`debug: ${t.name}: nodes label failed: ${r.reason}`);
      return { ok: r.ok, label: r.label };
    } catch (err) {
      d.log(`debug: ${t.name}: nodes label failed: ${(err as Error).message}`);
      return { ok: false, label: t.stored };
    }
  }

  async function step(t: LabelTarget, arrived: boolean): Promise<{ label: string | null } | undefined> {
    const due = arrived || d.now() - (lastTry.get(t.name) ?? -Infinity) >= LABEL_RETRY_MS;
    let stored = t.stored;
    if (d.registerLabel && arrived) {
      const r = await register(t);
      if (r.ok) return { label: r.label };
      stored = r.label; // failed: the HTTP check below still decides
    }
    if (stored === null) {
      if (!d.registerLabel || !due) return undefined;
      const r = await register(t);
      return { label: r.ok ? r.label : null };
    }
    const accepted = await check(t.localPort, stored);
    if (accepted === null) return undefined;
    if (accepted) return { label: stored };
    if (d.registerLabel && due && !arrived) {
      const r = await register(t);
      if (r.ok) return { label: r.label };
    }
    return { label: null };
  }

  return (t, arrived) => {
    const running = inFlight.get(t.name);
    if (running) return arrived ? running : Promise.resolve(undefined);
    const p = step(t, arrived).finally(() => inFlight.delete(t.name));
    inFlight.set(t.name, p);
    return p;
  };
}
