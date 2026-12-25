import { words } from "../../lang/lang.ts";
import { withQuery, type Query } from "./api.client.ts";
import { whenFresh } from "./api.store.ts";
import { getSession, loadSession, WRITE_WAIT_MS } from "./api.write.ts";
import { hostDownLoad, isHostDownText } from "./host.down.ts";

const BASE = "/api/workspace";

export interface TreeItem { name: string; path: string; kind: "file" | "dir" | "blocked"; size: number | null; mtime: string | null }
export interface TreePage { dir: string; items: TreeItem[]; next: string | null }
export interface TextFile { path: string; text: string; etag: string; size: number }
export interface SaveResult { path: string; etag: string; size: number; tracked: boolean }
export type FileOp =
  | { op: "mkdir" | "create"; path: string; text?: string }
  | { op: "copy"; from: string; /** Folder to copy into ("" = project folder); the server picks a free name. */ dir: string }
  | { op: "rename"; from: string; to: string }
  | { op: "delete"; path: string; confirm?: true };

const SAY = words(
  {
    request: (method: string, path: string, status: number, why: string) => `${method} ${path} failed (${status}): ${why}`,
    noAnswer: "The dashboard did not answer",
    hostOff: "Claude's background service is off",
    halfSent: "The dashboard stopped sending the file",
    refused: (status: string) => `The dashboard refused this download (${status}). Download it again from the Files panel`,
  },
  {
    request: (method, path, status, why) => `${method} ${path} gagal (${status}): ${why}`,
    noAnswer: "Dashboard tidak menjawab",
    hostOff: "Layanan latar belakang Claude sedang mati",
    halfSent: "Dashboard berhenti mengirim file",
    refused: (status) => `Dashboard menolak download ini (${status}). Download lagi dari panel Files`,
  },
);

/** A failed workspace files/changes call: HTTP status, the server's `code`, and the whole JSON body (`etag`, `count`, `conflicts`). */
export class FilesError extends Error {
  constructor(readonly method: string, readonly path: string, readonly status: number, readonly serverMessage: string, readonly code?: string, readonly body: Record<string, unknown> = {}) {
    super(isHostDownText(serverMessage) ? serverMessage : SAY().request(method, path, status, serverMessage));
    this.name = "FilesError";
  }
}

/** An error in the owner's words: what the server said, without the request it was about. */
export const whyFailed = (e: unknown): string => (e instanceof FilesError ? e.serverMessage : e instanceof Error ? e.message : String(e));

const query = (root: string, extra: Record<string, string | number | undefined> = {}) => {
  const q = new URLSearchParams({ root });
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== "") q.set(k, String(v));
  return q.toString();
};

async function once(method: string, url: string, init: { body?: string; headers?: Record<string, string>; keepalive?: boolean }): Promise<Response> {
  const token = (getSession() ?? (await loadSession())).token;
  try {
    return await fetch(url, { method, cache: "no-store", headers: { ...(token ? { "X-CM-Token": token } : {}), ...init.headers }, body: init.body, keepalive: init.keepalive });
  } catch (cause) {
    throw new FilesError(method, url, 0, SAY().noAnswer, "network",{ cause: String(cause) });
  }
}

/** One call with the token on every method (GETs need it here); a 403 about the token refetches the session and retries once. */
async function send(method: string, url: string, init: { json?: unknown; headers?: Record<string, string>; keepalive?: boolean } = {}): Promise<Response> {
  const body = init.json === undefined ? undefined : JSON.stringify(init.json);
  const headers = { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...init.headers };
  const keepalive = init.keepalive;
  // A write acts on what is true now; a keepalive one is sent by a closing page, which cannot wait.
  if (method !== "GET" && !keepalive) await whenFresh(WRITE_WAIT_MS);
  let res = await once(method, url, { body, headers, keepalive });
  if (res.status === 403 && /token/i.test(await res.clone().text().catch(() => ""))) {
    await loadSession();
    res = await once(method, url, { body, headers, keepalive });
  }
  if (res.ok) return res;
  const err = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const hostDown = res.status === 503 || err.hostDown === true;
  const why = typeof err.error === "string" ? err.error : res.statusText;
  throw new FilesError(method, url, res.status, method === "GET" && err.action === "start-host" ? hostDownLoad(url, why) : why, hostDown ? "host-down" : typeof err.code === "string" ? err.code : undefined, err);
}

export async function apiJson<T>(method: string, url: string, init?: Parameters<typeof send>[2]): Promise<T> {
  const data = (await (await send(method, url, init)).json()) as T & { hostDown?: boolean; error?: string; action?: string };
  // While the host is down the server answers 200 `{ hostDown: true }` to a GET.
  if (data && typeof data === "object" && data.hostDown === true) {
    const why = data.error ?? SAY().hostOff;
    throw new FilesError(method, url, 503, data.action === "start-host" ? hostDownLoad(url, why) : why, "host-down", data);
  }
  return data;
}

/** `getJson` with the page token, for read routes that check it (a session's transcript and worker logs). */
export const getJsonWithToken = <T>(path: string, query: Query = {}): Promise<T> => apiJson<T>("GET", withQuery(path, query));

export const listDir = (root: string, dir: string, cursor?: string) => apiJson<TreePage>("GET", `${BASE}/files/tree?${query(root, { dir, cursor })}`);
export const readText = (root: string, path: string) => apiJson<TextFile>("GET", `${BASE}/files/text?${query(root, { path })}`);
/** `etag` is the version you opened, or `"*"` to overwrite whatever is there. A 409 `changed-since` carries the current etag in `body.etag`. */
/** `edit.editId` joins an autosave burst into one Changes entry; `edit.keepalive` lets the request outlive a closing page (the browser caps it at 64 KiB). */
export const saveText = (root: string, path: string, text: string, etag: string, edit: { editId?: string; keepalive?: boolean } = {}) =>
  apiJson<SaveResult>("PUT", `${BASE}/files/text?${query(root, { path })}`, { json: { text }, headers: { "If-Match": etag, ...(edit.editId ? { "X-CM-Autosave": edit.editId } : {}) }, keepalive: edit.keepalive });
export const fileOp = (root: string, op: FileOp) => apiJson<{ path: string; tracked: boolean }>("POST", `${BASE}/files/ops?${query(root)}`, { json: op });
/** A whole file as a Blob (image previews). The body is read inside the same guard as the request: a connection that drops mid-body
 *  made `blob()` reject with the browser's bare "Failed to fetch", which the panel showed as is. */
export async function fetchRaw(root: string, path: string): Promise<Blob> {
  const url = `${BASE}/files/raw?${query(root, { path })}`;
  const res = await send("GET", url);
  try {
    return await res.blob();
  } catch (cause) {
    throw new FilesError("GET", url, 0, SAY().halfSent, "network",{ cause: String(cause) });
  }
}

/** A link to a file, or to a folder as a zip, to open within `expiresInMs` (the server answers it as an attachment, with no token header needed, and keeps it alive for the browser's own retries and resumes). */
export interface DownloadLink { url: string; name: string; filename: string; kind: "file" | "dir"; expiresInMs: number; /** A folder's zip size if nothing changes while it is sent. */ estimate?: number }
export const mintDownload = (root: string, path: string) => apiJson<DownloadLink>("POST", `${BASE}/files/dl?${query(root)}`, { json: { path } });

/** The server sets `cm-dl-<ticket>=<status>` when it answers a link that carries `?t=<ticket>` (workspace.files.api.ts). */
const START_COOKIE = "cm-dl-";
const START_POLL_MS = 100;
const HTTP_OK = 200;
const HTTP_PARTIAL = 206; // a browser's resume of a download is answered under the same ticket
/** How the page watches for that cookie; injectable for tests. */
export interface DownloadEnv { cookies: () => string; wait: (ms: number) => Promise<void>; now: () => number }
const browserEnv: DownloadEnv = { cookies: () => document.cookie, wait: (ms) => new Promise((r) => setTimeout(r, ms)), now: Date.now };

/** Saves a file, or a folder as a zip, through the browser. The bytes stream from the dashboard to the browser's own download
 *  (nothing is held in the page), so size does not matter, and the link is not revoked behind the browser's back.
 *  Resolves once the dashboard has answered the link, that is when the browser's download starts (or after the link's lifetime
 *  with no answer); rejects when the dashboard refused it, which the browser alone would only show as a failed download. */
export async function downloadFile(root: string, path: string, env: DownloadEnv = browserEnv, onLink?: (link: DownloadLink) => void): Promise<void> {
  const link = await mintDownload(root, path);
  onLink?.(link);
  const { url, filename, expiresInMs } = link;
  const ticket = crypto.randomUUID().replaceAll("-", "");
  const a = Object.assign(document.createElement("a"), { href: `${url}?t=${ticket}`, download: filename, hidden: true });
  document.body.append(a);
  const until = env.now() + expiresInMs;
  a.click();
  a.remove();
  const mine = new RegExp(`(?:^|; )${START_COOKIE}${ticket}=(\\d+)`);
  while (env.now() < until) {
    const status = mine.exec(env.cookies())?.[1];
    if (status !== undefined) {
      if (Number(status) !== HTTP_OK && Number(status) !== HTTP_PARTIAL) throw new Error(SAY().refused(status));
      return;
    }
    await env.wait(START_POLL_MS);
  }
}

export const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i;
/** Joins a folder and a name the way tree paths are written (no leading slash; "" is the project root). */
export const joinPath = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name);
export const parentOf = (path: string): string => path.split("/").slice(0, -1).join("/");
export const baseName = (path: string): string => path.split("/").pop() ?? path;
