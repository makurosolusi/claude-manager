import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import type { ApiError } from "../../server/dashboard.types.ts";
import { TOPICS, topicOf, type Versions } from "../../server/topics.ts";
import { peek, read, subscribe } from "./api.store.ts";

/** Query values; an array repeats the key (`a=1&a=2`), empty values are dropped. */
export type Query = Record<string, string | number | readonly string[] | undefined>;

/** `path` with `query` appended; arrays become repeated keys, undefined and empty strings are skipped. */
export function withQuery(path: string, query: Query = {}): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (typeof v === "object") for (const item of v) params.append(k, item);
    else if (v !== undefined && v !== "") params.set(k, String(v));
  }
  return params.size ? `${path}?${params}` : path;
}

/** A non-2xx GET: the message keeps the `GET path failed (status): reason` format, `status` is for callers that branch on it (404). */
export class ApiRequestError extends Error {
  /** `unanswered`: the body held no reason of the server's own (read.retry.ts). */
  constructor(readonly path: string, readonly status: number, reason: string, readonly unanswered = false) {
    super(`GET ${path} failed (${status}): ${reason}`);
    this.name = "ApiRequestError";
  }
}

/** True when `err` is a 404 from `getJson`. */
export const isNotFound = (err: unknown): boolean => err instanceof ApiRequestError && err.status === 404;

/**
 * A data tick (`dataVersion`, sync.meta.ts) moves in steps of this, so a `tick` that moved by a whole number of steps
 * holds no retry, reload or timer of the page's own.
 */
export const DATA_STEP = 2 ** 32;
const MAX_STAMPS = 500;

/** The server's topic counters as last heard; undefined with an older server, and then nothing is ever skipped. */
let server: Versions | undefined;
/** Per resource, the counters when its held answer was asked for. */
const stamps = new Map<string, Versions>();

export const topicsDiffer = (a: Versions | undefined, b: Versions | undefined): boolean =>
  a?.boot !== b?.boot || TOPICS.some((t) => a?.v[t] !== b?.v[t]);

/** Records the server's counters; true when they moved since the ones heard before. */
export function noteTopics(next: Versions | undefined): boolean {
  const changed = server !== undefined && topicsDiffer(server, next);
  server = next;
  return changed;
}

export const knownTopics = (): Versions | undefined => server;

/** Makes the next data tick read everything. */
export function forgetReads(): void {
  stamps.clear();
}

/** True only when the server is known to hold nothing newer for `url` than the answer last read. */
export function isUnchanged(url: string): boolean {
  const then = stamps.get(identityOf(url));
  if (!server || !then || then.boot !== server.boot) return false;
  const topic = topicOf(url.split("?", 1)[0]!);
  // "other" has no list of sources, so any change counts for it.
  return topic === "other" ? !topicsDiffer(then, server) : then.v[topic] === server.v[topic];
}

/** GETs a dashboard API path and parses JSON; non-2xx responses throw with the server's `{error}` message. */
export function getJson<T>(path: string, query: Query = {}, signal?: AbortSignal): Promise<T> {
  return fetchJson<T>(withQuery(path, query), path, signal);
}

/** `getJson` for a URL already built, for a reader that holds the answer (api.store.ts): it is noted for `isUnchanged`. */
export async function getUrl<T>(url: string, path: string, signal?: AbortSignal): Promise<T> {
  const key = identityOf(url);
  const at = server;
  stamps.delete(key);
  const body = await fetchJson<T>(url, path, signal);
  if (at) {
    if (stamps.size >= MAX_STAMPS) stamps.clear();
    stamps.set(key, at);
  }
  return body;
}

/** Errors name `path`. */
async function fetchJson<T>(url: string, path: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { signal });
  } catch (err) {
    // Aborts are expected (superseded request); rethrow untouched so callers can still recognise them.
    if (signal?.aborted) throw err;
    // Network failures arrive as a bare "Failed to fetch"; name the endpoint so the UI error is actionable.
    throw new Error(`GET ${path} failed: network error (${(err as Error).message})`, { cause: err });
  }
  if (!res.ok) {
    // A non-JSON error body (e.g. proxy page) falls back to statusText; the request still throws below.
    const body = (await res.json().catch(() => null)) as ApiError | null;
    throw new ApiRequestError(path, res.status, body?.error ?? res.statusText, !body?.error);
  }
  return (await res.json()) as T;
}

/** Result of `useApi`: data, error and loading flag. `loading` is true only while there is nothing to show yet (first load or a new resource); a background refresh keeps `data` and leaves `loading` false. `stale` is true while the data still belongs to the previous query of the same endpoint (a user changed range, filter or page): keep it on screen but dim it. */
export interface ApiState<T> {
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
  stale: boolean;
  /** When this resource was last read without error (ms); a failed refresh says how old the shown data is. */
  okAt?: number;
  /** Shown from the last browser view, not read on this page yet. */
  restored?: boolean;
}

/** From before a reload and still being read again: nothing may start or be saved from it yet. A read that failed holds nothing off. */
export const rereading = (s: Pick<ApiState<unknown>, "restored" | "error">): boolean => !!s.restored && !s.error;

/** Query params that slide on every refresh (the range's lower bound) and so don't identify the resource. Callers also pass `range`, which does: a new range is a new resource, the same range recomputing `since` is a refresh. */
const VOLATILE_PARAMS = ["since"];

/** `url` without its volatile params: two URLs with the same identity are the same resource, refreshed. */
export function identityOf(url: string): string {
  const i = url.indexOf("?");
  if (i < 0) return url;
  const params = new URLSearchParams(url.slice(i + 1));
  for (const k of VOLATILE_PARAMS) params.delete(k);
  return params.size ? `${url.slice(0, i)}?${params}` : url.slice(0, i);
}

/** Whether to show a skeleton: only when the resource is active and nothing (data or error) is loaded for it yet. */
export function isLoading(cur: { data: unknown; error: unknown } | undefined, active: boolean): boolean {
  return active && (!cur || (cur.data === undefined && cur.error === undefined));
}

/** `prev` when `next` is structurally identical JSON, so identical refreshes don't re-render; Errors never match. */
export function keepRef<V>(prev: V | undefined, next: V): V {
  if (prev === undefined || prev instanceof Error || next instanceof Error) return next;
  return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
}

/** What to show for a fetched result: kept only while it belongs to the resource (path + query) now requested; a tick refresh keeps it. */
export function visibleFor<S extends { key: string }>(state: S, key: string): S | undefined {
  return state.key === key ? state : undefined;
}

/** What a hook should show: the state of the requested resource, else (same endpoint, different query, data held) the previous data flagged `stale`, else nothing (skeleton). */
export function viewOf<S extends { key: string; path: string; data: unknown; error: unknown }>(state: S, key: string, path: string): { cur: S | undefined; stale: boolean } {
  const cur = visibleFor(state, key);
  if (cur) return { cur, stale: false };
  const held = state.path === path && state.data !== undefined && state.error === undefined;
  return { cur: held ? state : undefined, stale: held };
}

/** A data tick (or a slid `since`) on a resource the server says is unchanged; anything less certain reads. */
export function skipsRead(last: { key: string; tick: number } | undefined, key: string, url: string, tick: number): boolean {
  if (last?.key !== key || (tick - last.tick) % DATA_STEP !== 0) return false;
  const held = peek(key);
  return held?.data !== undefined && !held.error && !held.restored && isUnchanged(url);
}

/** Fetches `path` whenever it, `query`, or `tick` changes (stale-while-revalidate): a refresh of the same resource (identity ignores the sliding `since`) keeps the old data silently; a new query on the same endpoint keeps it flagged `stale` until the new data lands; another endpoint drops it. The data is shared (api.store.ts), so a resource read before shows at once, and a read that failed for a passing reason is asked again by itself. A `null` path skips the fetch. */
export function useApi<T>(path: string | null, query: Query = {}, tick = 0): ApiState<T> {
  const url = path === null ? "" : withQuery(path, query);
  const key = identityOf(url);
  const listen = useCallback((cb: () => void) => (key ? subscribe(key, cb) : () => {}), [key]);
  const entry = useSyncExternalStore(listen, () => peek(key), () => undefined);
  const asked = useRef<{ key: string; url: string; tick: number }>(undefined);
  useEffect(() => {
    if (path === null) return;
    const last = asked.current;
    asked.current = { key, url, tick };
    if (skipsRead(last, key, url, tick)) return;
    // Coming to a resource may reuse what is held; a tick or retry on it always reads.
    read(url, { force: last?.key === key && (last.url !== url || last.tick !== tick) });
  }, [url, tick]);
  // The last thing shown, held for the stale view while a new query loads.
  const shown = useRef<{ key: string; path: string; data: unknown; error: Error | undefined; restored?: boolean }>(undefined);
  if (path !== null && entry && (entry.data !== undefined || entry.error)) shown.current = { key, path, data: entry.data, error: entry.error, restored: entry.restored };
  const { cur, stale } = path === null || !shown.current ? { cur: undefined, stale: false } : viewOf(shown.current, key, path);
  return { data: cur?.data as T | undefined, error: cur?.error, loading: isLoading(cur, path !== null), stale, okAt: entry?.okAt, restored: cur?.restored };
}

/** Fetches every full URL (results keyed by URL; an Error value marks a failed one, a missing key is still loading). Resources already held show at once. */
export function useApiMany<T>(urls: readonly string[], tick = 0): Record<string, T | Error> {
  const sig = urls.join("\n");
  const listen = useCallback((cb: () => void) => {
    const offs = urls.map((u) => subscribe(identityOf(u), cb));
    return () => offs.forEach((off) => off());
  }, [sig]);
  // Empty on the server render, which never shows held data.
  const revs = useSyncExternalStore(listen, () => urls.map((u) => peek(identityOf(u))?.rev ?? 0).join(), () => "");
  const asked = useRef(new Map<string, { url: string; tick: number }>());
  useEffect(() => {
    const before = asked.current;
    asked.current = new Map(urls.map((u) => [identityOf(u), { url: u, tick }]));
    for (const u of urls) {
      const key = identityOf(u);
      const last = before.get(key);
      if (skipsRead(last && { key, tick: last.tick }, key, u, tick)) continue;
      read(u, { force: !!last && (last.url !== u || last.tick !== tick) });
    }
  }, [sig, tick]);
  const results: Record<string, T | Error> = {};
  if (revs === "") return results;
  for (const u of urls) {
    const entry = peek(identityOf(u));
    const value = entry?.error ?? (entry?.data as T | undefined);
    if (value !== undefined) results[u] = value;
  }
  return results;
}
