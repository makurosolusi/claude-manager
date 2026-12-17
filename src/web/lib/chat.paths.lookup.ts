import type { FileInfo } from "../../server/files.serve.api.ts";
import { getSession, loadSession } from "./api.write.ts";
import { call, whyOf } from "./managers.client.ts";

/** What the server knows about a path the chat mentions (see GET /api/files/exists). */
export type { FileInfo };

const EXISTS = "/api/files/exists";
const SERVE = "/api/files/serve";
/** Paths asked for within this window go out as one request. */
const BATCH_MS = 25;
/** The server answers this many paths per request. */
const BATCH_MAX = 50;
/** A path's answer is kept this long: a file the agent writes a minute later is found by the next message. */
const TTL_MS = 60_000;
const FORBIDDEN = 403;

/** `fetch` with the page token; a 403 about the token refetches the session once. */
export async function authedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const go = async () => {
    const token = (getSession() ?? (await loadSession())).token;
    return fetch(path, { ...init, cache: "no-store", headers: { ...(token ? { "X-CM-Token": token } : {}), ...init.headers } });
  };
  let res = await go();
  if (res.status === FORBIDDEN && /token/i.test(await res.clone().text().catch(() => ""))) {
    await loadSession();
    res = await go();
  }
  return res;
}

type Wait = { root: string; path: string; done: (info: FileInfo | null) => void; fail: (err: Error) => void };
const cache = new Map<string, { at: number; value: Promise<FileInfo | null> }>();
let waiting: Wait[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;

/** Forgets every answer (tests). */
export function resetPathCache(): void {
  cache.clear();
  waiting = [];
  if (timer) clearTimeout(timer);
  timer = null;
}

async function ask(root: string, batch: Wait[]): Promise<void> {
  const q = new URLSearchParams(batch.map((w) => ["path", w.path]));
  if (root) q.set("root", root);
  try {
    const res = await authedFetch(`${EXISTS}?${q}`);
    if (!res.ok) throw new Error(`GET ${EXISTS} failed (${res.status})`);
    const { files } = (await res.json()) as { files: Record<string, FileInfo | null> };
    for (const w of batch) w.done(files[w.path] ?? null);
  } catch (err) {
    console.warn(`chat paths: could not check ${batch.length} path(s): ${(err as Error).message}`);
    for (const w of batch) w.fail(err as Error);
  }
}

function flush(): void {
  const batch = waiting;
  waiting = [];
  timer = null;
  const byRoot = new Map<string, Wait[]>();
  for (const w of batch) byRoot.set(w.root, [...(byRoot.get(w.root) ?? []), w]);
  for (const [root, all] of byRoot) for (let i = 0; i < all.length; i += BATCH_MAX) void ask(root, all.slice(i, i + BATCH_MAX));
}

/** The servable file or folder `path` names (absolute, ~/ or relative to project `root`), or null when there is none; calls within a few ms share one request, answers are cached. */
export function lookupPath(root: string | undefined, path: string): Promise<FileInfo | null> {
  const key = `${root ?? ""}\0${path}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = new Promise<FileInfo | null>((done, fail) => {
    waiting.push({ root: root ?? "", path, done, fail });
    timer ??= setTimeout(flush, BATCH_MS);
  });
  cache.set(key, { at: Date.now(), value });
  value.catch(() => cache.delete(key)); // a failed check is asked again next time
  return value;
}

/** The serve route's address for a file's real path; it needs the page token, so an element cannot load it directly: use `fetchServed`. */
export const serveUrl = (real: string): string => `${SERVE}?${new URLSearchParams({ path: real })}`;

/** The file's bytes (or its first `bytes` bytes, by a Range request) as a Blob. */
export async function fetchServed(real: string, bytes?: number): Promise<Blob> {
  const res = await authedFetch(serveUrl(real), bytes === undefined ? {} : { headers: { Range: `bytes=0-${bytes - 1}` } });
  if (!res.ok && res.status !== 206) throw new Error(`GET ${SERVE} failed (${res.status})`);
  return res.blob();
}

/** Shows the file in the computer's file manager, or opens it in its default app; resolves to a reason when it did not. */
export async function hostOpen(real: string, action: "reveal" | "open"): Promise<string | null> {
  try {
    await call("POST", "/api/files/reveal", { path: real, action });
    return null;
  } catch (err) {
    return whyOf(err);
  }
}
