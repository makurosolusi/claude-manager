import type {
  ConnBackupView, ConnHistoryView, ConnectionsInput, ConnectionsView, ConnEntryInput, ConnEntryView, ConnMode, ConnTestResult,
} from "../../claude/connections.types.ts";
import { parseBaseUrl } from "../../claude/connection.parse.ts";
import { shortTokens } from "../../claude/connection.tokens.ts";
import { currentLang, words } from "../../lang/lang.ts";
import { ApiRequestError, withQuery } from "./api.client.ts";
import { getSession, loadSession, sendJson } from "./api.write.ts";

// Client and pure view logic of the Connections card. No token value ever passes through here except the one the owner
// types into a write-only field; the server answers fingerprints only.

export const CONN_PATH = "/api/claude/connections";
export const CONN_NOTE = "Only for chats started from claude-manager. Claude in your terminal is unchanged.";
export const TERMS_NOTE = "Meant for your own proxy tokens and API keys. Rotating several Claude subscription accounts to get around usage limits may break Anthropic's terms.";
export const APPLIES_NEW = "Applies to new chats and restarts. Chats already running move over only if their connection fails.";
export const HELP = {
  mode: "Auto uses the first healthy connection from the top. Manual prefers the one you pick; if it fails, claude-manager still switches to the next healthy one and tells you.",
  state: "Health comes from real errors. Rejected (401/403) stays red until you replace the token. No balance left (402) needs a top-up and is checked again by itself. Exhausted (usage limit or 429) is rechecked at its reset time, sooner while a chat waits for it, and clears at once when a real call works (Test, Recheck, Switch now or a chat turn); your own message always tries it. Proxy down or 5xx is just retried. Active is the connection in use: it stays until it fails or you pick another, so chats do not flip back and forth.",
} as const;
/** Days before an expiry date from which the card warns (the server notifies from the same point). */
export const EXPIRY_WARN_DAYS = 3;

/** GET with the page token like the other guarded reads. */
async function read<T>(path: string, query: Record<string, string | undefined> = {}): Promise<T> {
  const url = withQuery(path, query);
  const token = (getSession() ?? (await loadSession())).token;
  let res: Response;
  try {
    res = await fetch(url, { cache: "no-store", headers: token ? { "X-CM-Token": token } : {} });
  } catch (err) {
    throw new Error(`GET ${path} failed: network error (${(err as Error).message})`, { cause: err });
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiRequestError(path, res.status, body?.error ?? res.statusText);
  }
  return (await res.json()) as T;
}

export const loadConnections = (cwd?: string) => read<ConnectionsView>(CONN_PATH, { cwd });
export const loadBackups = () => read<ConnBackupView[]>(`${CONN_PATH}/backups`);
export const saveConnections = (body: ConnectionsInput, etag: string) => sendJson<ConnectionsView>("PUT", CONN_PATH, body, etag);
export const testConnection = (id: string, etag: string) => sendJson<ConnTestResult>("POST", `${CONN_PATH}/test`, { id }, etag);
/** Owner pick: the entry becomes the sticky current one. */
export const switchNow = (id: string, etag: string) => sendJson<ConnectionsView>("POST", `${CONN_PATH}/use`, { id }, etag);
/** A connection variable found in claude-manager's own environment that is not in the list (name and masked fingerprint only). */
export interface HostEnvFinding { name: string; fp: string; baseUrlHost?: string }
export const loadHostEnv = () => read<{ found: HostEnvFinding[] }>(`${CONN_PATH}/host-env`).then((r) => r.found);
export const importHostEnv = (etag: string) => sendJson<ConnectionsView>("POST", `${CONN_PATH}/import-host-env`, {}, etag);
/** The banner's plain words for a host variable: no variable name, token tail or fingerprint. */
export const hostEnvText = (f: HostEnvFinding): string =>
  `${f.name === "ANTHROPIC_API_KEY" ? "an API key" : "a sign-in key"} from this computer's settings${f.baseUrlHost ? ` (for ${f.baseUrlHost})` : ""}`;
/** The technical line for the closed "Details" fold: the variable name and server only, never the token tail or fingerprint. */
export const hostEnvDetail = (f: HostEnvFinding): string => `${f.name}${f.baseUrlHost ? ` (${f.baseUrlHost})` : ""}`;
export const restoreBackup = (id: string, etag: string) => sendJson<ConnectionsView>("POST", `${CONN_PATH}/restore`, { id }, etag);
export const importEnv = (scope: "user" | "project" | "local", cwd: string | undefined, etag: string) =>
  sendJson<ConnectionsView>("POST", `${CONN_PATH}/import-env`, { scope, ...(cwd ? { cwd } : {}) }, etag);

/** The list as the PUT body: ids and fields, no token (undefined = the server keeps each saved token). */
export const inputsOf = (v: ConnectionsView): ConnEntryInput[] =>
  v.entries.map((e) => ({ id: e.id, name: e.name, kind: e.kind, ...(e.baseUrl ? { baseUrl: e.baseUrl } : {}), ...(e.expiresOn ? { expiresOn: e.expiresOn } : {}) }));

/** Why the one connection still active offers no Pause (or Remove while paused ones remain). */
export const LAST_ACTIVE_NOTE = "The only active connection can't be paused, or removed while others are paused.";

/** True when `id` is the only entry not paused: the server refuses to pause it. */
export const onlyActive = (entries: readonly ConnEntryView[], id: string): boolean => {
  const live = entries.filter((e) => !e.paused);
  return live.length === 1 && live[0]!.id === id;
};

/** A PUT body from the current view with `entries` (default: unchanged) and optional mode/preferred changes. */
export function bodyOf(v: ConnectionsView, change: { entries?: ConnEntryInput[]; mode?: ConnMode; preferred?: string | null } = {}): ConnectionsInput {
  const mode = change.mode ?? v.mode;
  const preferred = change.preferred !== undefined ? change.preferred : v.preferred;
  return { mode, ...(mode === "manual" && preferred ? { preferred } : {}), entries: change.entries ?? inputsOf(v) };
}

/** Moves `id` before/after `targetId`; returns the same array when nothing moves. */
export function reorder<T extends { id?: unknown }>(list: T[], id: string, targetId: string, edge: "before" | "after"): T[] {
  if (id === targetId) return list;
  const item = list.find((e) => e.id === id);
  if (!item) return list;
  const rest = list.filter((e) => e !== item);
  const at = rest.findIndex((e) => e.id === targetId);
  if (at < 0) return list;
  const next = [...rest.slice(0, edge === "before" ? at : at + 1), item, ...rest.slice(edge === "before" ? at : at + 1)];
  return next.every((e, i) => e === list[i]) ? list : next;
}

/** One step up (-1) or down (+1) for the keyboard and touch buttons. */
export function nudge<T extends { id?: unknown }>(list: T[], id: string, by: -1 | 1): T[] {
  const i = list.findIndex((e) => e.id === id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= list.length) return list;
  return reorder(list, id, String(list[j]!.id), by < 0 ? "before" : "after");
}

/** Local clock time "HH:MM" of an ISO instant. */
export const clock = (iso: string): string => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** The host part of a base URL ("proxy.example.com"); a bad URL is shown as saved. */
export function hostOf(baseUrl: string | null): string {
  if (!baseUrl) return "Claude login";
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

export type StateTone = "success" | "warning" | "danger" | "neutral" | "info";

/** "Works: fingerprint, 120 ms" or "Failed (401): message" for a Test answer; fields the server leaves out are skipped. */
export function testText(r: ConnTestResult): string {
  const bits = [r.fp, `${r.latencyMs} ms`].filter(Boolean).join(", ");
  return r.ok ? `${r.message}${bits ? ` (${bits})` : ""}` : `${r.errorClass ? `${r.errorClass}: ` : ""}${r.message}${bits ? ` (${bits})` : ""}`;
}
/**
 * The note for the first entry of a group that shares one fingerprint (one account is never the other's backup), naming the
 * rest; null for any other entry. Mirrors `sameAccount` (src/claude/connections.pick.ts), which needs tokens and node:fs,
 * so the browser groups the views by their masked fingerprint instead.
 */
export function sameAccountNote(entries: readonly ConnEntryView[], id: string): string | null {
  const me = entries.find((e) => e.id === id);
  if (!me?.fingerprint) return null;
  const group = entries.filter((e) => e.fingerprint === me.fingerprint);
  return group.length > 1 && group[0]!.id === id ? `Same account as ${group.slice(1).map((e) => e.name).join(", ")}: not a backup.` : null;
}
/** What helps on a dead entry, under its row. */
export const deadHelp = (e: ConnEntryView): string =>
  e.health.reason === "billing" ? "Top up the balance; it is checked again by itself." : "The token was refused. Replace it here; it stays red until you do.";
const QUOTA_SAY = words(
  { out: "Quota used up", line: (pct: number, left: string, at: string) => `Quota: ${pct}% used, ${left} left (${at})` },
  { out: "Kuota habis", line: (pct: number, left: string, at: string) => `Kuota: ${pct}% terpakai, sisa ${left} (${at})` },
);
/** "14:05", with the day ahead when it is not from today: an idle connection is not asked again, so its number ages. */
function readAt(iso: string, now: number): string {
  const d = new Date(iso), today = new Date(now);
  if (d.toDateString() === today.toDateString()) return clock(iso);
  const year = d.getFullYear() === today.getFullYear() ? {} : { year: "numeric" as const };
  return `${d.toLocaleDateString(currentLang() === "id" ? "id-ID" : undefined, { day: "numeric", month: "short", ...year })}, ${clock(iso)}`;
}
/** "Quota: 82% used, 720k left (14:05)"; null without a usage reading. */
export const quotaText = (e: ConnEntryView, now = Date.now()): string | null =>
  e.quota === "unknown" ? null : QUOTA_SAY().line(e.quota.usedPct, shortTokens(e.quota.left, currentLang()), readAt(e.quota.at, now));

const CENTRAL_SAY = words(
  { name: "Central account", h5: "5 h", d7: "7 d" },
  { name: "Akun pusat", h5: "5 jam", d7: "7 hari" },
);
/** "Central account: 5 h 82%, 7 d 40%"; null without a current reading. */
export function centralText(e: ConnEntryView): string | null {
  const say = CENTRAL_SAY();
  const parts = [
    ...(e.central?.fiveHour === undefined ? [] : [`${say.h5} ${e.central.fiveHour}%`]),
    ...(e.central?.sevenDay === undefined ? [] : [`${say.d7} ${e.central.sevenDay}%`]),
  ];
  return parts.length ? `${say.name}: ${parts.join(", ")}` : null;
}

/** The one state chip of an entry: No balance left or Rejected (dead), Exhausted until HH:MM, Active (next spawn uses it) or OK. */
export function stateChip(e: ConnEntryView, active: boolean): { tone: StateTone; text: string } {
  const h = e.health;
  if (e.paused) return { tone: "neutral", text: "Paused" };
    if (h.status === "dead" && e.expiredAt) return { tone: "danger", text: `Expired at ${clock(e.expiredAt)}` };
  if (h.status === "dead") return { tone: "danger", text: h.reason === "billing" ? "No balance left" : "Expired or rejected" };
  if (h.status === "exhausted" && h.reason === "server") return { tone: "warning", text: "Claude servers failing; retrying by itself" };
  // With a usage reading the claimed reset time is not trusted: the mark follows what is left.
  if (h.status === "exhausted" && h.quota && e.quota !== "unknown") return { tone: "warning", text: QUOTA_SAY().out };
  if (h.status === "exhausted") return { tone: "warning", text: h.until ? `Exhausted until ${clock(h.until)}` : "Exhausted" };
  if (active && e.connected === false) return { tone: "danger", text: `Failing: ${e.lastError?.class ?? "error"}` };
  if (active && e.connected === true) return { tone: "success", text: "Connected" };
  return active ? { tone: "info", text: "Active, no call yet" } : { tone: "neutral", text: "OK" };
}

/** "Last real call: ok at HH:MM" or "Last real call: failed (rate_limit) at HH:MM", the newer of the two; "none yet" without one. */
export function lastCallText(e: ConnEntryView): string {
  const failed = e.lastError && (!e.lastOk || e.lastError.at > e.lastOk);
  if (failed) return `Last real call: failed (${e.lastError!.class === "billing" ? "no balance" : e.lastError!.class}) at ${clock(e.lastError!.at)}`;
  return e.lastOk ? `Last real call: ok at ${clock(e.lastOk)}` : "Last real call: none yet";
}

/** ISO time of the entry's latest real call, ok or failed ("" when none). */
const lastCallAt = (e: ConnEntryView): string => [e.lastOk ?? "", e.lastError?.at ?? ""].sort().at(-1)!;

/**
 * Merge or Replace of duplicate `dupId` with its original: the PUT entries and which id stays. Replace keeps the
 * duplicate in the original's place. Merge keeps the original's name and place, but under the id with the newer real
 * call, so its state (an ok call, not a stale exhausted mark) is what remains.
 */
export function dedupeInputs(v: ConnectionsView, dupId: string, how: "merge" | "replace"): { entries: ConnEntryInput[]; kept: string; gone: string } {
  const cur = inputsOf(v);
  const dupView = v.entries.find((e) => e.id === dupId);
  const origView = v.entries.find((e) => e.id === dupView?.duplicateOf?.id);
  const dup = cur.find((e) => e.id === dupId);
  const orig = cur.find((e) => e.id === origView?.id);
  if (!dupView || !origView || !dup || !orig) return { entries: cur, kept: dupId, gone: dupId };
  const keepDup = how === "replace" || lastCallAt(dupView) > lastCallAt(origView);
  const stay = keepDup ? (how === "merge" ? { ...dup, name: orig.name, paused: origView.paused === true } : dup) : orig;
  const entries = cur.filter((e) => e.id !== dupId).map((e) => (e.id === orig.id ? stay : e));
  return { entries, kept: stay.id as string, gone: keepDup ? orig.id as string : dupId };
}

/** "Expires 2026-12-20 (in 3 days)" with a warning flag from EXPIRY_WARN_DAYS before; null without a date. */
export function expiryText(e: ConnEntryView): { text: string; warn: boolean } | null {
  if (!e.expiresOn) return null;
  const d = e.expiresInDays;
  if (d === null) return { text: `Expires ${e.expiresOn}`, warn: false };
  if (d < 0) return { text: `Expired ${e.expiresOn}`, warn: true };
  if (d === 0) return { text: `Expires today (${e.expiresOn})`, warn: true };
  return { text: `Expires ${e.expiresOn} (in ${d} ${d === 1 ? "day" : "days"})`, warn: d <= EXPIRY_WARN_DAYS };
}

/** "Next chats on this host, manager Max, worker Dev (of Max)" or "Not used right now". */
export function usedByText(e: ConnEntryView, known = true): string {
  if (!known) return "unknown (host stopped)";
  const u = e.usedBy;
  const parts = [
    ...(u.host ? ["new chats on this host"] : []),
    ...u.managers.map((m) => `manager ${m.name}`),
    ...u.workers.map((w) => `worker ${w.name}`),
  ];
  return parts.length ? parts.join(", ") : "Not used right now";
}

export const HISTORY_LIMIT = 50;
export const loadHistory = (limit = HISTORY_LIMIT) => read<ConnHistoryView>(`${CONN_PATH}/history`, { limit: String(limit) }).then((r) => r.events);

/** Why a base URL is not usable, or null (also null while empty: the form checks required separately). */
export function urlProblem(url: string): string | null {
  if (!url.trim()) return null;
  try {
    parseBaseUrl(url);
    return null;
  } catch (err) {
    return (err as Error).message.replace(/^baseUrl: /, "");
  }
}
