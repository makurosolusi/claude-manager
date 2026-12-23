import { useEffect, useRef, useState } from "react";
import type { ApiError } from "../../server/dashboard.types.ts";

/** Rows per page for every paginated table (server caps pageSize at 200). */
export const PAGE_SIZE = 50;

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
  constructor(readonly path: string, readonly status: number, reason: string) {
    super(`GET ${path} failed (${status}): ${reason}`);
    this.name = "ApiRequestError";
  }
}

/** True when `err` is a 404 from `getJson`. */
export const isNotFound = (err: unknown): boolean => err instanceof ApiRequestError && err.status === 404;

/** GETs a dashboard API path and parses JSON; non-2xx responses throw with the server's `{error}` message. */
export async function getJson<T>(path: string, query: Query = {}, signal?: AbortSignal): Promise<T> {
  const url = withQuery(path, query);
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
    throw new ApiRequestError(path, res.status, body?.error ?? res.statusText);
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
}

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

/** Fetches `path` whenever it, `query`, or `tick` changes (stale-while-revalidate): a refresh of the same resource (identity ignores the sliding `since`) keeps the old data silently; a new query on the same endpoint keeps it flagged `stale` until the new data lands; another endpoint drops it. A `null` path skips the fetch. */
export function useApi<T>(path: string | null, query: Query = {}, tick = 0): ApiState<T> {
  const url = path === null ? "" : withQuery(path, query);
  const key = identityOf(url);
  const [state, setState] = useState<{ key: string; path: string; data: T | undefined; error: Error | undefined }>({ key, path: path ?? "", data: undefined, error: undefined });
  const ok = useRef<{ key: string; at: number }>(undefined);
  useEffect(() => {
    if (path === null) return;
    const ctrl = new AbortController();
    getJson<T>(path, query, ctrl.signal).then(
      (data) => {
        ok.current = { key, at: Date.now() };
        setState((s) => {
          const d = keepRef(s.key === key ? s.data : undefined, data);
          return s.key === key && !s.error && d === s.data ? s : { key, path: path!, data: d, error: undefined };
        });
      },
      (error: unknown) => {
        if (ctrl.signal.aborted) return; // superseded by a newer request; its result will land instead
        setState((s) => ({ key, path: path!, data: s.key === key ? s.data : undefined, error: error instanceof Error ? error : new Error(String(error)) }));
      },
    );
    return () => ctrl.abort();
  }, [url, tick]);
  // The effect runs after the render that changed the key; hide the old resource's data in that render too.
  const { cur, stale } = path === null ? { cur: undefined, stale: false } : viewOf(state, key, path);
  return { data: cur?.data, error: cur?.error, loading: isLoading(cur, path !== null), stale, okAt: ok.current?.key === key ? ok.current.at : undefined };
}

/** Fetches every full URL (results keyed by URL; an Error value marks a failed one, a missing key is still loading). Results of resources no longer requested are dropped; the rest stay (even across a sliding `since`) until the refetch replaces them. */
export function useApiMany<T>(urls: readonly string[], tick = 0): Record<string, T | Error> {
  const [res, setRes] = useState<Record<string, T | Error>>({}); // keyed by identityOf(url)
  const sig = urls.join("\n");
  useEffect(() => {
    const ctrl = new AbortController();
    const ids = new Set(urls.map(identityOf));
    setRes((r) => (Object.keys(r).every((k) => ids.has(k)) ? r : Object.fromEntries(Object.entries(r).filter(([k]) => ids.has(k)))));
    for (const u of urls) {
      const id = identityOf(u);
      const put = (v: T | Error) => setRes((r) => { const k = keepRef(r[id], v); return k === r[id] ? r : { ...r, [id]: k }; });
      getJson<T>(u, {}, ctrl.signal).then(put, (e: unknown) => {
        if (!ctrl.signal.aborted) put(e instanceof Error ? e : new Error(String(e)));
      });
    }
    return () => ctrl.abort();
  }, [sig, tick]);
  return Object.fromEntries(urls.filter((u) => identityOf(u) in res).map((u) => [u, res[identityOf(u)]!]));
}
