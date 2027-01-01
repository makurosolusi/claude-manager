import { paceOf, routeOf, CENTRAL_WINDOWS, windowLive } from "../claude/connection.quota.ts";
import { readList } from "../claude/connection.store.ts";
import { quotaNow, readState } from "../claude/connections.state.ts";
import type { ConnEntry, ConnMeter, ConnStateFile, ConnTold } from "../claude/connections.types.ts";
import { connectionsView } from "../claude/connections.view.ts";
import { lookNow, usedByNow } from "./claude.connections.host.ts";

// The card beside a chat: the host asks the proxy, the numbers are read from what it kept. Never a token value.

const HOUR_MS = 3_600_000;
/** The last millisecond a Date holds: a very slow speed puts "empty" past it. */
const MAX_DATE_MS = 8.64e15;

/** The kept token quota of `e`; null while none was read from the proxy, or when it counts none. */
function quotaOf(e: ConnEntry, state: ConnStateFile, told: ConnTold, now: number): ConnMeter["quota"] {
  const q = told === "unlimited" || told === "untold" ? null : quotaNow(e, state);
  if (!q?.readings?.length || q.limit <= 0) return null;
  const left = Math.max(0, q.limit - q.used);
  const at = Date.parse(q.at);
  const perHour = paceOf(q.readings, { used: q.used, at }, now);
  const empty = perHour && left ? at + (left * HOUR_MS) / perHour : null;
  return {
    used: q.used, limit: q.limit, left, usedPct: Math.min(100, Math.round((q.used / q.limit) * 1000) / 10), at: q.at,
    perHour, emptyAt: empty !== null && empty <= MAX_DATE_MS ? new Date(empty).toISOString() : null,
  };
}

function centralOf(e: ConnEntry, state: ConnStateFile, now: number): ConnMeter["central"] {
  const record = e.kind === "token" && e.api !== "openai" ? state.central?.[routeOf(e)] : undefined;
  return Object.fromEntries(CENTRAL_WINDOWS.flatMap((k) => {
    const w = record?.[k];
    return w && windowLive(k, w, now) ? [[k, { pct: w.pct, resetsAt: w.resetsAt, at: w.at }] as const] : [];
  }));
}

/** `now` is a test seam. */
export async function connMeter(chat: string | undefined, now = Date.now): Promise<ConnMeter> {
  const { id, inUse, told } = await lookNow(chat);
  const entry = connectionsView(null, await usedByNow()).entries.find((e) => e.id === id) ?? null;
  const saved = readList().entries.find((e) => e.id === id);
  if (!entry || !saved) return { entry: null, inUse: false, told, quota: null, central: {} };
  const state = readState();
  return { entry, inUse, told, quota: quotaOf(saved, state, told, now()), central: centralOf(saved, state, now()) };
}
