import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { writeSecretFile } from "./connection.file.ts";
import { entryFp } from "./connection.fingerprint.ts";
import { readList } from "./connection.store.ts";
import type { ConnEntry, ConnErrorClass, ConnFailure, ConnHealth, ConnHealthNow, ConnQuota, ConnResult, ConnStateFile } from "./connections.types.ts";

// Health of each connection, `<appDir>/claude-connection.state.json`, marked only from real errors and written only by
// the host (the one decider). A record applies only while its fingerprint equals the entry's current token: replacing a
// token resets its health without a write. No token value is ever stored here.

/** Rate-limit backoff by strike (1st, 2nd, 3rd and later) when the error gives no reset time. */
export const BACKOFF_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000] as const;

export const statePath = (): string => join(appDir(), "claude-connection.state.json");
const OK: ConnHealthNow = { status: "ok", until: null, reason: null };

const empty = (): ConnStateFile => ({ version: 1, entries: {} });

/** The state file; absent or another version reads as empty. A malformed file is a 409 naming the file. */
export function readState(): ConnStateFile {
  const path = statePath();
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return empty();
    throw new CliError(`cannot read ${path}: ${(err as Error).message}`, 1, "conflict");
  }
  let o: Partial<ConnStateFile>;
  try {
    o = JSON.parse(text) as Partial<ConnStateFile>;
  } catch {
    throw new CliError(`${path} is not valid JSON; delete it to reset connection health`, 1, "conflict");
  }
  if (o?.version !== 1 || typeof o.entries !== "object" || o.entries === null) return empty();
  const results = typeof o.results === "object" && o.results !== null ? { results: o.results } : {};
  const quotas = typeof o.quotas === "object" && o.quotas !== null ? { quotas: o.quotas } : {};
  return { version: 1, ...(typeof o.current === "string" && o.current ? { current: o.current } : {}), entries: o.entries, ...results, ...quotas };
}

const writeState = (state: ConnStateFile) => writeSecretFile(statePath(), `${JSON.stringify(state, null, 2)}\n`);

/** The sticky connection id new spawns prefer, or null. */
export const getCurrent = (): string | null => readState().current ?? null;

/** Host only: makes `id` the sticky connection (null clears it). No write when unchanged. */
export function setCurrent(id: string | null): void {
  const state = readState();
  if ((state.current ?? null) === id) return;
  if (id === null) delete state.current;
  else state.current = id;
  writeState(state);
}

/** The health `e` has at `now`: its record when the fingerprint matches and an exhausted `until` has not passed, else ok. */
export function healthNow(e: ConnEntry, state: ConnStateFile, now = new Date()): ConnHealthNow {
  const h = state.entries[e.id];
  if (!h || h.fp !== entryFp(e) || h.status === "ok") return OK;
  if (h.status === "exhausted" && (!h.until || Date.parse(h.until) <= now.getTime())) return OK;
  return { status: h.status, until: h.until ?? null, reason: h.reason ?? null, ...(h.quota ? { quota: true } : {}) };
}

/**
 * The record after `failure` on `e` at `now`, or null when nothing changes. Idempotent per (id, fingerprint): an entry
 * already dead, or already exhausted past now, is not marked again, so ten sessions failing at once count as one strike.
 */
export function nextHealth(e: ConnEntry, prev: ConnHealth | undefined, failure: ConnFailure, now = new Date()): ConnHealth | null {
  const fp = entryFp(e);
  if (fp === null) return null;
  const same = prev?.fp === fp ? prev : undefined;
  const at = now.toISOString();
  if (failure.kind === "rejected" || failure.kind === "billing") {
    if (same?.status === "dead") return null;
    return { fp, status: "dead", reason: failure.kind, strikes: same?.strikes ?? 0, at };
  }
  if (same?.status === "dead") return null;
  const quota = failure.kind === "rate_limit" && failure.quota;
  // A quota reading replaces a shorter guess on an entry already marked.
  if (same?.status === "exhausted" && same.until && Date.parse(same.until) > now.getTime() && !(quota && !same.quota)) return null;
  const strikes = (same?.strikes ?? 0) + 1;
  const limit: { resetsAt?: string; retryDelayMs?: number } = failure.kind === "rate_limit" ? failure : {};
  const reset = limit.resetsAt ? Date.parse(limit.resetsAt) : NaN;
  const untilMs = reset > now.getTime() ? reset : now.getTime() + Math.max(limit.retryDelayMs ?? 0, BACKOFF_MS[Math.min(strikes, BACKOFF_MS.length) - 1]!);
  return { fp, status: "exhausted", until: new Date(untilMs).toISOString(), reason: failure.kind, strikes, at, ...(quota ? { quota } : {}) };
}

/** Host only: marks `e` after a real failure. Returns the new record, or null when it was already marked. */
export function markFailure(e: ConnEntry, failure: ConnFailure, now = new Date()): ConnHealth | null {
  const state = readState();
  const next = nextHealth(e, state.entries[e.id], failure, now);
  if (!next) return null;
  state.entries[e.id] = next;
  writeState(state);
  return next;
}

/**
 * Drops the marks of `e` and of every listed entry with the same token (fingerprint) through the same base URL: one
 * account on one route. Another base URL with that token is another route (a proxy's 5xx is not the direct API's), so
 * its mark stays. A mark from a quota reading stays until its `until` unless the call is the owner's own (`owner`): a small
 * call still fits in a used-up quota. True when one was dropped.
 */
function clearMarks(state: ConnStateFile, e: ConnEntry, owner = false, now = new Date()): boolean {
  const fp = entryFp(e);
  const same = new Set(readList().entries.filter((p) => fp !== null && entryFp(p) === fp && (p.baseUrl ?? null) === (e.baseUrl ?? null)).map((p) => p.id));
  const held = (h: ConnHealth) => !owner && !!h.quota && !!h.until && Date.parse(h.until) > now.getTime();
  const ids = Object.keys(state.entries).filter((id) => (id === e.id || (same.has(id) && state.entries[id]!.fp === fp)) && !held(state.entries[id]!));
  for (const id of ids) delete state.entries[id];
  return ids.length > 0;
}

/** Host only: a turn went through on `e`, so its record (and strike count) is cleared, with those of the same token. No write when there is none. */
export function markOk(e: ConnEntry): void {
  const state = readState();
  if (clearMarks(state, e)) writeState(state);
}

/** Host only: keeps the latest quota numbers of `e`'s current token. */
export function noteQuota(e: ConnEntry, quota: ConnQuota): void {
  const fp = entryFp(e);
  if (fp === null) return;
  const state = readState();
  state.quotas = { ...state.quotas, [e.id]: { ...quota, fp } };
  writeState(state);
}

/** The result record of `e` for its current token, or null (none yet, or recorded for an older token). */
export function resultNow(e: ConnEntry, state: ConnStateFile): ConnResult | null {
  const r = state.results?.[e.id];
  return r && r.fp === entryFp(e) ? r : null;
}

/**
 * Host only: records a real call's outcome on `e` (ok, or the error class). Keeps the first 401/403 time per token. An ok
 * call also drops `e`'s health mark, and that of every entry with the same token: the mark is a prediction, and a call
 * that went through proves that token usable now. Except a quota mark, which only the owner's Test (`owner`) drops early.
 */
export function recordResult(e: ConnEntry, outcome: { ok: true } | { ok: false; errorClass: ConnErrorClass }, now = new Date(), owner = false): void {
  const fp = entryFp(e);
  if (fp === null) return;
  const state = readState();
  const at = now.toISOString();
  const prev = resultNow(e, state) ?? { fp };
  const next: ConnResult = outcome.ok
    ? { ...prev, lastOk: at }
    : { ...prev, lastError: { class: outcome.errorClass, at }, ...(outcome.errorClass === "auth" && !prev.first401At ? { first401At: at } : {}) };
  state.results = { ...state.results, [e.id]: next };
  if (outcome.ok) clearMarks(state, e, owner, now);
  writeState(state);
}
