import { getUrl, identityOf, keepRef } from "./api.client.ts";
import { createRetry, isPassing, type Retry } from "./read.retry.ts";

/** One resource held for every component that reads it. Replaced (never edited, `okAt` aside) when what is shown changes. */
export interface Entry {
  url: string;
  path: string;
  data?: unknown;
  error?: Error;
  okAt?: number;
  /** Set by `seed`: shown from an earlier visit and not read again yet. */
  restored?: boolean;
  /** Changes with every replacement, so a reader of many entries can tell that one moved. */
  rev?: number;
}

export const FRESH_MS = 2_000;
export const MAX_ENTRIES = 200;
export const MAX_BYTES = 24 * 1024 * 1024;
/** Shown data older than this, whose read is not back after LATE_MS, says how old it is. */
export const OLD_MS = 60_000;
export const LATE_MS = 3_000;

/** What is allowed or waiting, and who is signed in or connected: an old answer would mislead, so these start empty. */
export const NEVER_OLD: readonly string[] = [
  "/api/approvals", "/api/needs", "/api/policy", "/api/authority", "/api/privacy", "/api/session", "/api/devices",
  "/api/workspace/shells", "/api/browser", "/api/claude/auth", "/api/claude/connections",
];
export const neverOld = (path: string): boolean => NEVER_OLD.some((p) => path === p || path.startsWith(`${p}/`));

/** The keys of answers given to `hold`, so they never mix with the ones `read` gets. */
const HELD = "cm:";

interface Flight {
  url: string;
  at: number;
  ctrl: AbortController;
  epoch: number;
  /** True during the synchronous turn that started it: the readers of one commit share it even when forced. */
  young: boolean;
}

interface Slot {
  entry?: Entry;
  flight?: Flight;
  listeners: Set<() => void>;
  /** The listeners somebody reads this entry for now, and since when there is one. */
  readers: Set<() => void>;
  readSince?: number;
  release?: ReturnType<typeof setTimeout>;
  /** Set while the last read failed and somebody still shows it: one for all its readers. */
  retry?: Retry;
  /** A write or a failure happened since the last good read: the next mount reads again however young the data. */
  dirty: boolean;
  bytes: number;
  usedAt: number;
}

const slots = new Map<string, Slot>();
const waiters = new Set<() => void>();
let epoch = 0;
let revs = 0;
let held = 0;

function endRetry(s: Slot): void {
  s.retry?.done();
  s.retry = undefined;
}

function drop(key: string): void {
  const s = slots.get(key);
  if (!s) return;
  clearTimeout(s.release);
  endRetry(s);
  s.flight?.ctrl.abort();
  s.flight = undefined; // a settling answer must not land in a dropped slot
  held -= s.bytes;
  slots.delete(key);
}

/** Drops the least recently used entries over the bound; an entry on screen stays. */
function trim(): void {
  if (slots.size <= MAX_ENTRIES && held <= MAX_BYTES) return;
  const unused = [...slots].filter(([, s]) => !s.listeners.size && !s.flight).sort((a, b) => a[1].usedAt - b[1].usedAt);
  for (const [key] of unused) {
    if (slots.size <= MAX_ENTRIES && held <= MAX_BYTES) return;
    drop(key);
  }
}

function slotOf(key: string): Slot {
  let s = slots.get(key);
  if (!s) slots.set(key, (s = { listeners: new Set(), readers: new Set(), dirty: false, bytes: 0, usedAt: Date.now() }));
  return s;
}

function put(s: Slot, entry: Entry): void {
  if (entry.data !== s.entry?.data) {
    const bytes = entry.data === undefined ? 0 : JSON.stringify(entry.data).length;
    held += bytes - s.bytes;
    s.bytes = bytes;
  }
  s.entry = { ...entry, rev: ++revs };
  for (const cb of s.listeners) cb();
}

export const peek = (key: string): Entry | undefined => slots.get(key)?.entry;

export const heldKey = (name: string): string => identityOf(`${HELD}${name}`);

/** Keeps an answer read outside `useApi`, for `useHeld(name)`. `name` is the URL it came from, or `chat:<id>`, `ui:<what>`. */
export function hold(name: string, data: unknown): void {
  const path = name.split("?", 1)[0]!;
  const key = heldKey(name);
  if (neverOld(path) && !slots.get(key)?.listeners.size) return;
  const s = slotOf(key);
  s.usedAt = Date.now();
  const prev = s.entry;
  const next = keepRef(prev?.data, data);
  if (prev && next === prev.data && !prev.restored) prev.okAt = Date.now();
  else put(s, { url: `${HELD}${name}`, path, data: next, okAt: Date.now() });
  trim();
}

/** After the last listener is gone: stop the read, forget the failure, and forget what must not be shown again. */
function release(key: string, s: Slot): void {
  s.release = undefined;
  endRetry(s);
  s.flight?.ctrl.abort();
  s.flight = undefined;
  if (!s.entry || s.entry.data === undefined || neverOld(s.entry.path)) return drop(key);
  if (s.entry.error) {
    s.entry = { ...s.entry, error: undefined, rev: ++revs };
    s.dirty = true;
  }
  trim();
}

/** `reads` false: this listener shows the entry, but nobody reads it for him now, so it cannot be late for him. */
export function subscribe(key: string, cb: () => void, reads = true): () => void {
  const s = slotOf(key);
  clearTimeout(s.release);
  s.listeners.add(cb);
  if (reads) {
    if (!s.readers.size) s.readSince = Date.now();
    s.readers.add(cb);
  }
  return () => {
    s.listeners.delete(cb);
    s.readers.delete(cb);
    s.usedAt = Date.now();
    // One tick later, so a remount or a page switch in the same commit keeps the read.
    if (!s.listeners.size && slots.get(key) === s) s.release = setTimeout(() => release(key, s), 0);
  };
}

/** Asks the server for `url`, unless the same read is already under way or (unforced) the held data is only just read. */
export function read(url: string, o: { force: boolean }): void {
  const key = identityOf(url);
  const s = slotOf(key);
  s.usedAt = Date.now();
  const e = s.entry;
  if (!o.force && e && e.data !== undefined && !e.error && !e.restored && !s.dirty && Date.now() - (e.okAt ?? 0) < FRESH_MS) return;
  const running = s.flight;
  if (running && running.url === url && running.epoch === epoch && (!o.force || running.young)) return;
  running?.ctrl.abort();
  s.retry?.busy();
  const flight: Flight = { url, at: Date.now(), ctrl: new AbortController(), epoch, young: true };
  s.flight = flight;
  queueMicrotask(() => (flight.young = false));
  const path = url.split("?", 1)[0]!;
  const settle = (next: () => void) => {
    if (s.flight !== flight) return; // superseded or released: an older answer never replaces a newer one
    s.flight = undefined;
    next();
    for (const w of waiters) w();
  };
  getUrl(url, path, flight.ctrl.signal).then(
    (value) => settle(() => {
      const prev = s.entry;
      const data = keepRef(prev?.data, value);
      s.dirty = flight.epoch !== epoch;
      endRetry(s);
      if (prev && data === prev.data && !prev.error && !prev.restored) {
        prev.url = url;
        prev.okAt = Date.now();
      } else put(s, { url, path, data, okAt: Date.now() });
      trim();
    }),
    (cause: unknown) => settle(() => {
      const error = cause instanceof Error ? cause : new Error(`GET ${path} failed: ${String(cause)}`, { cause });
      put(s, { ...s.entry, url, path, error });
      s.retry ??= createRetry(() => read(s.entry?.url ?? url, { force: true }));
      s.retry.failed(isPassing(error) && s.listeners.size > 0);
    }),
  );
}

/** A write succeeded: reads under way may predate it, and what is not on screen may be out of date. */
export function noteWrite(): void {
  epoch++;
  for (const s of slots.values()) if (!s.listeners.size) s.dirty = true;
}

/** Everything held with data, for the copy of this tab (view.tab.ts). */
export const heldEntries = (): { entry: Entry; onScreen: boolean; usedAt: number }[] =>
  [...slots.values()].flatMap((s) => (s.entry?.data === undefined ? [] : [{ entry: s.entry, onScreen: s.listeners.size > 0, usedAt: s.usedAt }]));

/** When the newest answer held was read. */
export const lastHeard = (): number | null => heldEntries().reduce<number | null>((max, { entry }) => Math.max(max ?? 0, entry.okAt ?? 0) || null, null);

let seededAt = 0;

/** When the oldest answer on screen was read that is over OLD_MS old and whose read has not landed after LATE_MS; null when there is none. */
export function lateSince(now = Date.now()): number | null {
  let oldest: number | null = null;
  for (const { entry: e, readers, readSince = 0, flight } of slots.values()) {
    if (!readers.size || !e?.okAt || e.error || now - e.okAt <= OLD_MS || /^(ui|chat):/.test(e.path)) continue; // those two have no read that could be late
    const asked = flight?.at ?? (e.restored ? Math.max(seededAt, readSince) : now);
    if (now - asked >= LATE_MS) oldest = Math.min(oldest ?? e.okAt, e.okAt);
  }
  return oldest;
}

export function seed(entries: Entry[]): void {
  seededAt = Date.now();
  for (const e of entries) {
    const key = identityOf(e.url);
    if (neverOld(e.path) || slots.get(key)?.entry) continue;
    put(slotOf(key), { ...e, restored: true });
  }
  trim();
}

let elsewhere = 0;

/** A restored answer shown from outside this store: `whenFresh` also waits until the returned function is called. */
export function awaitRead(): () => void {
  let open = true;
  elsewhere++;
  return () => {
    if (!open) return;
    open = false;
    elsewhere--;
    for (const w of waiters) w();
  };
}

/**
 * Resolves once no restored entry on screen is still waiting for its read, and after `maxMs` at the latest. A page that is
 * closing or in the background does not wait: its timers may be slowed or never run. What `hold` keeps is not waited for: nothing
 * here knows when it is read again, so its reader disables what may not start from `restored` data.
 */
export function whenFresh(maxMs: number): Promise<void> {
  const fresh = () => !elsewhere && ![...slots.values()].some((s) => s.listeners.size && s.entry?.restored && !s.entry.error && !s.entry.url.startsWith(HELD));
  const page = globalThis.document;
  if (fresh() || page?.visibilityState === "hidden") return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      waiters.delete(check);
      page?.removeEventListener?.("visibilitychange", hidden);
      globalThis.window?.removeEventListener?.("pagehide", done);
      resolve();
    };
    const check = () => {
      if (fresh()) done();
    };
    const hidden = () => {
      if (page?.visibilityState === "hidden") done();
    };
    const timer = setTimeout(done, maxMs);
    waiters.add(check);
    page?.addEventListener?.("visibilitychange", hidden);
    globalThis.window?.addEventListener?.("pagehide", done);
  });
}

/** Forgets everything held and stops every read. An entry on screen is emptied and its readers told, so they stay connected. */
export function resetStore(): void {
  for (const [key, s] of [...slots]) {
    if (!s.listeners.size) {
      drop(key);
      continue;
    }
    endRetry(s);
    s.flight?.ctrl.abort();
    s.flight = undefined;
    held -= s.bytes;
    s.bytes = 0;
    s.dirty = false;
    s.entry = undefined;
    for (const cb of s.listeners) cb();
  }
  for (const w of waiters) w();
}
