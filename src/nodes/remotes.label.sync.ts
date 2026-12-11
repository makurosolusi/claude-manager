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
 * Called after every answered probe of a connected tunnel (`arrived` = the first after a (re)connect). Resolves to the accepted label
 * when it changed (null = back to 127.0.0.1), or undefined when nothing changed or no call was due.
 */
export function createLabelSync(d: LabelSyncDeps): (t: LabelTarget, arrived: boolean) => Promise<{ label: string | null } | undefined> {
  const check = d.checkLabel ?? labelAccepted;
  const lastTry = new Map<string, number>();
  const busy = new Set<string>();

  async function register(t: LabelTarget): Promise<{ label: string | null } | undefined> {
    lastTry.set(t.name, d.now());
    busy.add(t.name);
    try {
      const r = await d.registerLabel!(t.name, t.alias);
      if (!r.ok) d.log(`debug: ${t.name}: keeping 127.0.0.1: ${r.reason}`);
      const label = r.ok ? r.label : null;
      return label === t.label ? undefined : { label };
    } catch (err) {
      d.log(`debug: ${t.name}: keeping 127.0.0.1: ${(err as Error).message}`);
      return t.label === null ? undefined : { label: null };
    } finally {
      busy.delete(t.name);
    }
  }

  return async (t, arrived) => {
    if (!d.registerLabel || busy.has(t.name)) return undefined;
    if (arrived) return register(t);
    const due = d.now() - (lastTry.get(t.name) ?? -Infinity) >= LABEL_RETRY_MS;
    if (t.stored === null) return due ? register(t) : undefined;
    const accepted = await check(t.localPort, t.stored);
    if (accepted === null || (accepted && t.label === t.stored)) return undefined;
    // Not accepted (upgraded or reinstalled remote), or accepted while the laptop still shows 127.0.0.1: register to fix both sides.
    if (due) return register(t);
    // Inside the retry window a refused name is never shown: it answers 403 on every /api call.
    return !accepted && t.label !== null ? { label: null } : undefined;
  };
}
