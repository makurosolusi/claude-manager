import type {
  ConnBackupView, ConnHistoryView, ConnectionsInput, ConnectionsView, ConnEntryInput, ConnEntryView, ConnMeter, ConnMode, ConnTestResult,
} from "../../claude/connections.types.ts";
import { parseBaseUrl } from "../../claude/connection.parse.ts";
import { shortTokens } from "../../claude/connection.tokens.ts";
import { currentLang, words } from "../../lang/lang.ts";
import { ApiRequestError, withQuery } from "./api.client.ts";
import { CONN_SAY } from "./claude.connection.words.ts";
import { fmtClock } from "./format.ts";
import { getSession, loadSession, sendJson } from "./api.write.ts";
import { getJsonWithToken } from "./workspace.files.ts";

// Client and pure view logic of the Connections card. No token value ever passes through here except the one the owner
// types into a write-only field; the server answers fingerprints only.

export const CONN_PATH = "/api/claude/connections";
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
export const loadMeter = (chat: string) => getJsonWithToken<ConnMeter>(`${CONN_PATH}/meter`, { chat });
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
  CONN_SAY().fromSettings(CONN_SAY().hostKey(f.name === "ANTHROPIC_API_KEY"), f.baseUrlHost ?? null);
/** The technical line for the closed "Details" fold: the variable name and server only, never the token tail or fingerprint. */
export const hostEnvDetail = (f: HostEnvFinding): string => `${f.name}${f.baseUrlHost ? ` (${f.baseUrlHost})` : ""}`;
export const restoreBackup = (id: string, etag: string) => sendJson<ConnectionsView>("POST", `${CONN_PATH}/restore`, { id }, etag);
export const importEnv = (scope: "user" | "project" | "local", cwd: string | undefined, etag: string) =>
  sendJson<ConnectionsView>("POST", `${CONN_PATH}/import-env`, { scope, ...(cwd ? { cwd } : {}) }, etag);

/** The list as the PUT body: ids and fields, no token (undefined = the server keeps each saved token). */
export const inputsOf = (v: ConnectionsView): ConnEntryInput[] =>
  v.entries.map((e) => ({ id: e.id, name: e.name, kind: e.kind, ...(e.baseUrl ? { baseUrl: e.baseUrl } : {}), ...(e.expiresOn ? { expiresOn: e.expiresOn } : {}) }));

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
export const clock = (iso: string): string => fmtClock(new Date(iso));

/** The host part of a base URL ("proxy.example.com"); a bad URL is shown as saved. */
export function hostOf(baseUrl: string | null): string {
  if (!baseUrl) return CONN_SAY().claudeLogin;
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
  return group.length > 1 && group[0]!.id === id ? CONN_SAY().sameAccount(group.slice(1).map((e) => e.name).join(", ")) : null;
}
/** What helps on a dead entry, under its row. */
export const deadHelp = (e: ConnEntryView): string =>
  e.health.reason === "billing" ? CONN_SAY().topUp : CONN_SAY().refused;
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
  const t = CONN_SAY();
  if (e.paused) return { tone: "neutral", text: t.stPaused };
  if (h.status === "dead" && e.expiredAt) return { tone: "danger", text: t.expiredAt(clock(e.expiredAt)) };
  if (h.status === "dead") return { tone: "danger", text: h.reason === "billing" ? t.noBalance : t.rejected };
  if (h.status === "exhausted" && h.reason === "server") return { tone: "warning", text: t.serversFailing };
  // With a usage reading the claimed reset time is not trusted: the mark follows what is left.
  if (h.status === "exhausted" && h.quota && e.quota !== "unknown") return { tone: "warning", text: QUOTA_SAY().out };
  if (h.status === "exhausted") return { tone: "warning", text: h.until ? t.exhaustedUntil(clock(h.until)) : t.exhausted };
  if (active && e.connected === false) return { tone: "danger", text: t.failing(e.lastError?.class ?? t.error) };
  if (active && e.connected === true) return { tone: "success", text: t.connected };
  return active ? { tone: "info", text: t.noCall } : { tone: "neutral", text: t.ok };
}

/** "Last real call: ok at HH:MM" or "Last real call: failed (rate_limit) at HH:MM", the newer of the two; "none yet" without one. */
export function lastCallText(e: ConnEntryView): string {
  const failed = e.lastError && (!e.lastOk || e.lastError.at > e.lastOk);
  const t = CONN_SAY();
  if (failed) return t.callFailed(e.lastError!.class === "billing" ? t.noBalanceShort : e.lastError!.class, clock(e.lastError!.at));
  return e.lastOk ? t.callOk(clock(e.lastOk)) : t.callNone;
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
  const t = CONN_SAY();
  if (d === null) return { text: t.expires(e.expiresOn), warn: false };
  if (d < 0) return { text: t.expired(e.expiresOn), warn: true };
  if (d === 0) return { text: t.expiresToday(e.expiresOn), warn: true };
  return { text: t.expiresIn(e.expiresOn, d), warn: d <= EXPIRY_WARN_DAYS };
}

/** "Next chats on this host, manager Max, worker Dev (of Max)" or "Not used right now". */
export function usedByText(e: ConnEntryView, known = true): string {
  const t = CONN_SAY();
  if (!known) return t.unknownHost;
  const u = e.usedBy;
  const parts = [
    ...(u.host ? [t.newChats] : []),
    ...u.managers.map((m) => t.managerNamed(m.name)),
    ...u.workers.map((w) => t.helperNamed(w.name)),
  ];
  return parts.length ? parts.join(", ") : t.unused;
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
