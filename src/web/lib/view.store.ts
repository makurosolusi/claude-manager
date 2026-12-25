import type { ViewBoot } from "../../server/view.boot.ts";
import { identityOf } from "./api.client.ts";
import type { Entry } from "./api.store.ts";
import { keptData, mayKeepUrl } from "./view.allow.ts";

// The last view (docs/plans/fast-dashboard.md D2, F5): allowed answers are kept in this browser and shown at once after a
// reload, until they are read again. Storage that is missing, blocked or full only costs that head start.

// The server's names (server/view.boot.ts), which the browser cannot import; test/view.store.test.ts keeps them equal.
export const DB_NAME = "cm-view";
export const BOOT_ID = "cm-view-boot";
export const MAX_AGE_MS = 24 * 60 * 60_000;
export const MAX_ENTRY_BYTES = 512 * 1024;
export const MAX_TOTAL_BYTES = 4 * 1024 * 1024;
export const SAVE_DELAY_MS = 500;
const DB_TIMEOUT_MS = 1_000;
const TABLE = "view";
const RECORD = "last";
/** When the view was last cleared, by any tab. */
const CLEARED = "cleared";

/** Where the one record of the view lives; IndexedDB in the browser. `save` is refused if the view was cleared after `since`. */
export interface ViewStorage { load(): Promise<unknown>; save(record: unknown, since: number): Promise<void>; clear(): Promise<void> }

interface Kept { url: string; path: string; data: unknown; okAt: number }
interface Stored { v: string; schema: number; viewer: string; entries: Kept[] }

/** One request on the store, on a connection closed again afterwards so the pair page can delete the database. */
function inDb<T>(mode: IDBTransactionMode, run: (table: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${DB_NAME}: the browser database did not answer`)), DB_TIMEOUT_MS);
    const fail = (cause: unknown) => { clearTimeout(timer); reject(new Error(`${DB_NAME}: ${mode} failed`, { cause })); };
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(TABLE);
    open.onerror = () => fail(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction(TABLE, mode);
        const request = run(tx.objectStore(TABLE));
        tx.oncomplete = () => { clearTimeout(timer); db.close(); resolve(request.result); };
        tx.onabort = () => { db.close(); fail(tx.error); };
      } catch (err) {
        db.close();
        fail(err);
      }
    };
  });
}

const browserStorage: ViewStorage = {
  load: async () => (typeof indexedDB === "undefined" ? undefined : inDb("readonly", (t) => t.get(RECORD))),
  // Looked up and written in one transaction, so another tab's clear cannot fall between the two.
  save: async (record, since) => {
    if (typeof indexedDB === "undefined") return;
    await inDb("readwrite", (t) => {
      const cleared = t.get(CLEARED);
      cleared.onsuccess = () => { if (!((cleared.result as number) > since)) t.put(record, RECORD); };
      return cleared;
    });
  },
  clear: async () => {
    if (typeof indexedDB === "undefined") return;
    await inDb("readwrite", (t) => { t.delete(RECORD); return t.put(Date.now(), CLEARED); });
  },
};

let storage: ViewStorage = browserStorage;
/** Set while keeping is allowed: after a restore with privacy off, until a clear. */
let owner: Omit<Stored, "entries"> | undefined;
/** From when this page keeps: a clear after it, by any tab, stops its saves. */
let since = 0;
/** Anything but a plain "this computer" from the server counts as a paired device. */
let paired = true;
const kept = new Map<string, Kept>();
let timer: ReturnType<typeof setTimeout> | undefined;
/** Saves and clears run one after another, so a save under way never lands after a clear. */
let queue: Promise<void> = Promise.resolve();
let restored = false;

function enqueue(what: string, job: () => Promise<void>): Promise<void> {
  queue = queue.then(job).catch((err: unknown) => console.warn(`last view: ${what} failed: ${String(err)} ${String((err as Error).cause ?? "")}`));
  return queue;
}

/** The boot facts the server put into the page; undefined (keep nothing) if they are missing or unreadable. */
export function readBoot(page: Pick<Document, "getElementById"> = document): ViewBoot | undefined {
  const text = page.getElementById(BOOT_ID)?.textContent;
  if (!text) return undefined;
  try {
    const b = JSON.parse(text) as ViewBoot;
    return typeof b.viewer === "string" && typeof b.v === "string" && typeof b.schema === "number" && typeof b.privacy === "boolean" ? b : undefined;
  } catch (err) {
    console.warn(`last view: the page's boot tag is unreadable: ${String(err)}`);
    return undefined;
  }
}

const young = (e: Kept, now: number) => now - e.okAt < MAX_AGE_MS;

/**
 * The entries kept for this reader, in at most `maxMs`. Another version, schema or viewer, or privacy mode, drops what is
 * stored. From then on `keepView` keeps, except in privacy mode.
 */
export async function restoreView(boot: ViewBoot, maxMs: number, from: ViewStorage = browserStorage): Promise<Entry[]> {
  storage = from;
  kept.clear();
  restored = false;
  if (boot.privacy) {
    await clearView();
    return [];
  }
  const mine = { v: boot.v, schema: boot.schema, viewer: boot.viewer };
  owner = mine;
  since = Date.now();
  paired = boot.paired !== false;
  const load = async (): Promise<Entry[]> => {
    const record = (await from.load()) as Stored | undefined;
    if (!record || owner !== mine) return [];
    if (record.v !== mine.v || record.schema !== mine.schema || record.viewer !== mine.viewer || !Array.isArray(record.entries)) {
      await enqueue("dropping another view", () => from.clear());
      since = Date.now(); // this page's own drop does not stop its saves
      return [];
    }
    const now = Date.now();
    return record.entries
      .filter((e) => mayKeepUrl(e.url, paired) && young(e, now))
      // The path follows the URL that was just checked, whatever the record says.
      .map((e) => ({ ...e, path: e.url.split("?", 1)[0]!, data: keptData(e.url.split("?", 1)[0]!, e.data) }))
      .filter((e) => e.data !== undefined);
  };
  let late = false;
  let limit: ReturnType<typeof setTimeout> | undefined;
  const entries = await Promise.race([
    load().catch((err: unknown) => {
      console.warn(`last view: reading failed: ${String(err)}`);
      return [] as Entry[];
    }),
    new Promise<Entry[]>((resolve) => { limit = setTimeout(() => { late = true; resolve([]); }, maxMs); }),
  ]);
  clearTimeout(limit);
  if (late || owner !== mine) return [];
  for (const e of entries) kept.set(identityOf(e.url), { url: e.url, path: e.path, data: e.data, okAt: e.okAt! });
  restored = entries.length > 0;
  return entries;
}

/** True when this page started from the kept view. */
export const viewWasRestored = (): boolean => restored;

/** Writes the newest entries that fit under the caps. */
function save(): Promise<void> {
  const mine = owner;
  if (!mine) return Promise.resolve();
  const now = Date.now();
  const entries: Kept[] = [];
  let total = 0;
  for (const [key, e] of [...kept].sort((a, b) => b[1].okAt - a[1].okAt)) {
    const size = JSON.stringify(e).length;
    if (!young(e, now) || total + size > MAX_TOTAL_BYTES) kept.delete(key);
    else {
      total += size;
      entries.push(e);
    }
  }
  return enqueue("saving", async () => { if (owner === mine) await storage.save({ ...mine, entries } satisfies Stored, since); });
}

/** Keeps the names and numbers of a good answer, if its URL may be kept; saved a moment later. */
export function keepView(e: Entry): void {
  if (!owner || e.data === undefined || e.error || !mayKeepUrl(e.url, paired)) return;
  const data = keptData(e.path, e.data);
  if (data === undefined) return;
  const key = identityOf(e.url);
  const next = { url: e.url, path: e.path, data, okAt: e.okAt ?? Date.now() };
  const held = kept.get(key)?.okAt ?? 0;
  // Asked before what is held: it may be older. A time still to come is from before the clock was set back, and counts as old.
  if (held > next.okAt && held <= Date.now()) return;
  if (JSON.stringify(next).length > MAX_ENTRY_BYTES) kept.delete(key);
  else kept.set(key, next);
  timer ??= setTimeout(() => { timer = undefined; void save(); }, SAVE_DELAY_MS);
}

function forget(): Promise<void> {
  owner = undefined;
  restored = false;
  kept.clear();
  clearTimeout(timer);
  timer = undefined;
  return enqueue("clearing", () => storage.clear());
}

// The other tabs stop keeping too. Without BroadcastChannel they go on collecting, but the store refuses their saves.
const tabs = typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel(DB_NAME);
(tabs as { unref?: () => void } | undefined)?.unref?.(); // never what keeps a test run alive
tabs?.addEventListener("message", () => void forget());

/** Forgets the kept view and keeps nothing more, on this page and every other tab of it. */
export function clearView(): Promise<void> {
  tabs?.postMessage("clear");
  return forget();
}

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/** A write whose answer is what a read of the same URL gives. */
const answersAsRead = (method: string, url: string) => method === "PUT" && url === "/api/workspace/sidebar";

/** `inner`, keeping a copy of the good answers that may be kept: every reader of the API goes through window.fetch. */
export function keepingFetch(inner: Fetch): Fetch {
  return async (input, init) => {
    const asked = Date.now(); // answers are ordered by when they were asked for, not by when they arrive
    const res = await inner(input, init);
    const method = init?.method ?? "GET";
    if (typeof input !== "string" || (method !== "GET" && !answersAsRead(method, input)) || !res.ok || !owner || !mayKeepUrl(input, paired)) return res;
    const path = input.split("?", 1)[0]!;
    res.clone().json().then(
      (data: unknown) => keepView({ url: input, path, data, okAt: asked }),
      (err: unknown) => {
        if (!init?.signal?.aborted) console.warn(`last view: ${method} ${path} was not kept: ${String(err)}`);
      },
    );
    return res;
  };
}
