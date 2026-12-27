// One file sent in parts that survive a bad link (docs/plans/upload-resume-t2047.md): a lost connection is waited out and only
// the missing bytes go again. The request, the timer, the wake signal and the session renewal are passed in.
import { words } from "../../lang/lang.ts";
import { isUnpaired } from "./api.write.ts";
import { RETRY_MS } from "./rec.upload.ts";

/** The most bytes per request, what the server takes. */
export const PART_BYTES = 64 * 1024;
const FIRST_PART_BYTES = 16 * 1024;
const MIN_PART_BYTES = 8 * 1024;
/** A part answered this fast makes the next one twice as big; one that took longer than SLOW_PART_MS half as big. */
const FAST_PART_MS = 1000;
const SLOW_PART_MS = 3000;
/** Parts on the way at once, over all uploads of the page: the rest of the page shares the same narrow line and must stay alive. */
const PARTS_AT_ONCE = 1;
/** A request that shows no progress this long is aborted and sent again. */
export const STALL_MS = 30_000;
/** The answers of a tunnel or proxy that could not reach the dashboard. */
const RETRY_STATUS = new Set([502, 503, 504]);

const SAY = words(
  { failed: (status: number) => `Upload failed (${status}).`, unreadable: "The file could not be read. Add it again." },
  { failed: (status) => `Gagal meng-upload (${status}).`, unreadable: "File tidak bisa dibaca. Tambahkan lagi." },
);

export interface Part {
  url: string;
  token: string;
  body: ArrayBuffer;
  signal: AbortSignal;
  /** Bytes of this part sent so far. */
  onProgress: (loaded: number) => void;
}

export interface PartsDeps {
  /** Resolves with any answer the server gave; rejects when there was none. */
  send: (part: Part) => Promise<{ status: number; body: string }>;
  /** Runs `fn` after `ms`; returns the way to cancel. */
  later: (fn: () => void, ms: number) => () => void;
  /** Calls `fn` when trying at once is worth it; returns the way to stop. */
  wake: (fn: () => void) => () => void;
  /** A new session token, after the dashboard refused the old one. */
  renew: () => Promise<string>;
  /** Milliseconds, to time each part. */
  now: () => number;
}

export interface PartsUpload {
  file: Blob;
  /** The address of the part that starts at `offset`. */
  url: (offset: number) => string;
  token: string;
  signal?: AbortSignal;
  /** 0-100, never going down; 100 only once the server has the whole file. */
  onProgress: (pct: number) => void;
  /** True while the connection is lost and another try is coming. */
  onWaiting?: (waiting: boolean) => void;
}

/** A random UUID; `crypto.randomUUID` is missing on a phone that opens the page over plain http. */
export function uploadId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

let open = 0;
/** Requests waiting for a place, first come first. */
const line: (() => void)[] = [];
const leave = () => { open--; line.shift()?.(); };

/** Resolves at this request's turn with the way to give its place back; rejects when aborted, and leaves the line. */
function turn(signal: AbortSignal | undefined): Promise<() => void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const go = () => { signal?.removeEventListener("abort", gone); open++; resolve(leave); };
    const gone = () => { line.splice(line.indexOf(go), 1); reject(signal!.reason); };
    if (open < PARTS_AT_ONCE) return go();
    line.push(go);
    signal?.addEventListener("abort", gone, { once: true });
  });
}

/** What the line carried last, for every upload of the page. */
let partBytes = FIRST_PART_BYTES;
const resize = (factor: number) => { partBytes = Math.min(PART_BYTES, Math.max(MIN_PART_BYTES, partBytes * factor)); };
/** Test hook: the size of a freshly loaded page. */
export const resetPartSize = (): void => { partBytes = FIRST_PART_BYTES; };

class Stalled extends Error {}

/** `run`, given up when `outer` aborts or when it shows no sign of life (`alive`) for STALL_MS. */
function bounded<T>(run: (signal: AbortSignal, alive: () => void) => Promise<T>, outer: AbortSignal | undefined, later: PartsDeps["later"]): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (outer?.aborted) return reject(outer.reason);
    const cut = new AbortController();
    let over = false;
    let cancel = () => {};
    const done = () => { over = true; cancel(); outer?.removeEventListener("abort", gone); };
    const stop = (why: unknown) => { done(); cut.abort(); reject(why); };
    const gone = () => stop(outer!.reason);
    const alive = () => {
      if (over) return;
      cancel();
      cancel = later(() => stop(new Stalled(`no progress for ${STALL_MS} ms`)), STALL_MS);
    };
    outer?.addEventListener("abort", gone, { once: true });
    alive();
    run(cut.signal, alive).then((v) => { done(); resolve(v); }, (e) => { done(); reject(e); });
  });
}

/** Waits `ms`, less when woken; rejects when aborted. */
function pause(ms: number, signal: AbortSignal | undefined, deps: PartsDeps): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const end = () => { cancel(); unwake(); signal?.removeEventListener("abort", gone); };
    const go = () => { end(); resolve(); };
    const gone = () => { end(); reject(signal!.reason); };
    const cancel = deps.later(go, ms);
    const unwake = deps.wake(go);
    signal?.addEventListener("abort", gone, { once: true });
  });
}

type Answer = { id?: string; path?: string; received?: number; error?: string };

function parse(text: string): Answer {
  try { return (JSON.parse(text) as Answer | null) ?? {}; } catch { return {}; } // a proxy's error page: the status says enough
}

/** Sends `up.file` part by part until the server has all of it. Resolves with the server's `{ id }` or `{ path }`; rejects on a
 *  refusal, with the server's sentence, or when aborted. A lost connection never rejects: it is tried again until it works. */
export async function uploadInParts(up: PartsUpload, deps: PartsDeps): Promise<{ id?: string; path?: string }> {
  const size = up.file.size;
  let token = up.token;
  let offset = 0;
  let fails = 0;
  let renewed = false;
  let shown = 0;
  let waiting = false;
  const wait = (on: boolean) => { if (waiting !== on) up.onWaiting?.((waiting = on)); };
  const show = (bytes: number) => {
    const pct = size ? Math.min(99, Math.floor((bytes / size) * 100)) : 0;
    if (pct > shown) up.onProgress((shown = pct));
  };
  // A lost link also ends "twice in a row" for a 403: the token may have gone stale again meanwhile.
  const retry = () => { renewed = false; wait(true); return pause(RETRY_MS[Math.min(fails++, RETRY_MS.length - 1)]!, up.signal, deps); };
  try {
    for (;;) {
      up.signal?.throwIfAborted();
      const end = Math.min(offset + partBytes, size);
      let body: ArrayBuffer;
      try { body = await up.file.slice(offset, end).arrayBuffer(); } catch (cause) { throw new Error(SAY().unreadable, { cause }); }
      let answer: { status: number; body: string };
      const done = await turn(up.signal);
      const sent = deps.now();
      let took: number;
      try {
        answer = await bounded((signal, alive) => deps.send({
          url: up.url(offset), token, body, signal,
          onProgress: (loaded) => {
            alive();
            if (loaded > 0) { wait(false); show(offset + loaded); }
          },
        }), up.signal, deps.later).finally(done); // the place is free before any pause or session renewal
        took = deps.now() - sent;
      } catch (e) {
        if (e instanceof Stalled) resize(0.5);
        await retry(); // no answer or a stalled request; an abort rejects the pause
        continue;
      }
      up.signal?.throwIfAborted();
      if (RETRY_STATUS.has(answer.status)) { await retry(); continue; }
      wait(false);
      const r = parse(answer.body);
      const refused = () => new Error(r.error ?? SAY().failed(answer.status));
      if (answer.status === 403) {
        if (renewed) throw refused();
        try {
          token = await bounded(() => deps.renew(), up.signal, deps.later);
          renewed = true;
        } catch (e) {
          if (isUnpaired(e)) throw refused();
          await retry(); // the session could not be read either: the link again
        }
        continue;
      }
      renewed = false;
      const at = r.received;
      const known = typeof at === "number" && Number.isInteger(at) && at >= 0 && at <= size;
      if (answer.status === 409 && known) {
        if (at === offset) await retry(); // the server is still busy with this part: not at once
        offset = at;
        continue;
      }
      const ok = answer.status >= 200 && answer.status < 300;
      if (ok && took <= FAST_PART_MS) resize(2);
      else if (ok && took > SLOW_PART_MS) resize(0.5);
      if (ok && end === size && (r.id || r.path)) {
        up.onProgress(100);
        return { ...(r.id ? { id: r.id } : {}), ...(r.path ? { path: r.path } : {}) };
      }
      if (ok && end < size && known && at > offset) {
        offset = at;
        fails = 0;
        show(offset);
        continue;
      }
      throw refused();
    }
  } finally {
    wait(false);
  }
}

/** One part over XHR (fetch has no upload progress). */
export function xhrSend({ url, token, body, signal, onProgress }: Part, type: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => { xhr.abort(); reject(signal.reason); };
    xhr.open("POST", url);
    xhr.setRequestHeader("X-CM-Token", token);
    xhr.setRequestHeader("Content-Type", type);
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onerror = () => { signal.removeEventListener("abort", abort); reject(new Error("the request got no answer")); };
    xhr.onload = () => { signal.removeEventListener("abort", abort); resolve({ status: xhr.status, body: xhr.responseText }); };
    signal.addEventListener("abort", abort, { once: true });
    xhr.send(body);
  });
}
