import type { ConnEntry, ConnList, ConnPick, ConnStateFile, ExpiryWarning, Fingerprint } from "./connections.types.ts";
import { entryFp } from "./connection.fingerprint.ts";
import { healthNow } from "./connections.state.ts";

// Which connection the next spawn uses. Pure: the host is the only decider and passes the list and state it read.

/** Expiry dates warn from this many days before (owner order: H-3). */
export const EXPIRY_WARN_DAYS = 3;
const DAY_MS = 86_400_000;

/** The entries in the order they are tried: manual puts `preferred` first, then the rest in list order; paused ones never. */
export function tryOrder(list: ConnList): ConnEntry[] {
  const live = list.entries.filter((e) => !e.paused);
  const pref = list.mode === "manual" ? live.find((e) => e.id === list.preferred) : undefined;
  return pref ? [pref, ...live.filter((e) => e !== pref)] : live;
}

/**
 * `fromTop`: skip the sticky current entry; `tryExhausted`: fall back to an exhausted entry rather than none; `skipSame`:
 * never pick an entry with this entry's token fingerprint and base URL (a failover away from a failed token, which a
 * duplicate entry shares; the rule that clears marks); `avoid`: never pick these entry ids (a chat blocked on them).
 */
export interface PickOptions { fromTop?: boolean; tryExhausted?: boolean; skipSame?: ConnEntry; avoid?: readonly string[] }

/** True when `a` and `b` are one route: the same token (or login) fingerprint and the same base URL. */
export const sameRoute = (a: ConnEntry, b: ConnEntry): boolean => {
  const fp = entryFp(a);
  return fp !== null && entryFp(b) === fp && (a.baseUrl ?? null) === (b.baseUrl ?? null);
};

/**
 * The sticky `state.current` while it is in the list and usable, else the first usable entry in try order (dead ones
 * skipped, exhausted ones only once their reset time passed). Only listed entries are ever picked. `failedOver` when the
 * pick is not the first in try order; `fromTop` ignores `current` (after it failed); with none usable, `waitUntil` is when the earliest one frees up.
 * `tryExhausted` (the owner's own message): with none usable, an exhausted entry (current first) is tried anyway, since
 * its mark is only a prediction and the turn itself is the real call that proves or refutes it.
 */
export function pickConnection(list: ConnList, state: ConnStateFile, now = new Date(), o: PickOptions = {}): ConnPick {
  const all = tryOrder(list);
  const order = all.filter((e) => !(o.skipSame && sameRoute(e, o.skipSame)) && !o.avoid?.includes(e.id));
  const usable = (e: ConnEntry) => healthNow(e, state, now).status === "ok";
  const exhausted = (e: ConnEntry) => healthNow(e, state, now).status === "exhausted";
  const current = o.fromTop ? undefined : order.find((e) => e.id === state.current);
  const entry = (current && usable(current) ? current : order.find(usable))
    ?? (o.tryExhausted ? (current && exhausted(current) ? current : order.find(exhausted)) : undefined) ?? null;
  if (entry) return { entry, failedOver: entry !== all[0], waitUntil: null, allUnusable: false };
  const untils = order.map((e) => healthNow(e, state, now)).filter((h) => h.status === "exhausted" && h.until).map((h) => h.until!).sort();
  return { entry: null, failedOver: order.length > 0, waitUntil: untils[0] ?? null, allUnusable: order.length > 0 };
}

/**
 * Entries that are one account: groups of two or more with the same fingerprint (the token's, or the login), in list
 * order. One is never the other's backup: a failover skips the failed fingerprint, and an ok clears the whole group.
 */
export function sameAccount(entries: readonly ConnEntry[]): ConnEntry[][] {
  const groups = new Map<Fingerprint, ConnEntry[]>();
  for (const e of entries) {
    const fp = entryFp(e);
    if (fp !== null) groups.set(fp, [...(groups.get(fp) ?? []), e]);
  }
  return [...groups.values()].filter((g) => g.length > 1);
}

/** Whole days from `now` (UTC date) to the "YYYY-MM-DD" date; negative once past; null for a malformed date. */
export function daysUntil(date: string, now = new Date()): number | null {
  const t = Date.parse(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(t)) return null;
  return Math.round((t - Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`)) / DAY_MS);
}

/** Entries whose expiry date is at most EXPIRY_WARN_DAYS away (or past). The date never changes health. */
export function expiryWarnings(list: ConnList, now = new Date()): ExpiryWarning[] {
  const out: ExpiryWarning[] = [];
  for (const e of list.entries) {
    const daysLeft = e.expiresOn ? daysUntil(e.expiresOn, now) : null;
    if (daysLeft !== null && daysLeft <= EXPIRY_WARN_DAYS) out.push({ id: e.id, name: e.name, expiresOn: e.expiresOn!, daysLeft });
  }
  return out;
}
