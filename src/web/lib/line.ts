import { useEffect, useState, useSyncExternalStore } from "react";
import type { ManagersSocket } from "./managers.socket.ts";
import type { PollTimers } from "./poll.visible.ts";

// Whether anything answers at the dashboard's address, and the reads that wait until something does
// (docs/plans/calm-connection-t2047.md A, B): a dropped connection is one calm sign, not an error in every part of the page.

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/** Answered by every server version, also to a browser that is not paired: any status proves the line. */
export const PROBE_PATH = "/api/session";
/** The wait before the next probe after each one that failed; the last repeats. */
export const PROBE_WAITS_MS = [1_000, 2_000, 3_000] as const;
/** A probe that neither answers nor fails is given up after this. */
export const PROBE_LIMIT_MS = 10_000;
/** A line lost for less than this shows nothing. */
export const SIGN_AFTER_MS = 1_500;
/** A read that failed this often, with the line proven good in between, has a fault of its own. */
export const MAX_TRIES = 3;

/** What the signs show. `lost` is true once the line was away for `SIGN_AFTER_MS`; `backAt` is when the last such loss ended. */
export interface LineView { lost: boolean; backAt?: number }

interface LineEnv {
  /** The browser's own fetch: a probe takes no turn in the read queue and is never held itself. */
  send: Fetch;
  timers: PollTimers;
  now: () => number;
  /** Calls `fn` when the network returns or the tab shows again; returns the way to stop. */
  onReturn: (fn: () => void) => () => void;
}

function browserReturn(fn: () => void): () => void {
  const shown = () => { if (document.visibilityState === "visible") fn(); };
  window.addEventListener("online", fn);
  document.addEventListener("visibilitychange", shown);
  return () => {
    window.removeEventListener("online", fn);
    document.removeEventListener("visibilitychange", shown);
  };
}

export function createLine(env: LineEnv) {
  const { timers } = env;
  let view: LineView = { lost: false };
  const listeners = new Set<() => void>();
  const waiting = new Set<() => void>();
  /** Set while the line is lost. */
  let stopReturn: (() => void) | undefined;
  let signTimer: unknown;
  /** One at a time: the limit of the probe under way, or the wait before the next. */
  let probeTimer: unknown;
  let probing: AbortController | undefined;
  let misses = 0;

  const show = (next: LineView) => {
    view = next;
    for (const cb of listeners) cb();
  };

  function probe(): void {
    timers.clear(probeTimer);
    probing?.abort();
    const mine = (probing = new AbortController());
    const missed = () => {
      if (probing !== mine) return;
      probing = undefined;
      timers.clear(probeTimer);
      probeTimer = timers.set(probe, PROBE_WAITS_MS[Math.min(misses++, PROBE_WAITS_MS.length - 1)]!);
      mine.abort();
    };
    probeTimer = timers.set(missed, PROBE_LIMIT_MS);
    env.send(PROBE_PATH, { cache: "no-store", signal: mine.signal }).then(() => { if (probing === mine) found(); }, missed);
  }

  function found(): void {
    probing = undefined;
    timers.clear(probeTimer);
    timers.clear(signTimer);
    stopReturn?.();
    stopReturn = undefined;
    if (view.lost) show({ lost: false, backAt: env.now() });
    const held = [...waiting];
    waiting.clear();
    for (const go of held) go();
  }

  /** Something got no answer: asks at once whether the line is lost, unless that is already being asked. */
  function lose(): void {
    if (stopReturn) return;
    misses = 0;
    stopReturn = env.onReturn(probe);
    signTimer = timers.set(() => show({ ...view, lost: true }), SIGN_AFTER_MS);
    probe();
  }

  /** Resolves when the line has answered; rejects with the abort's reason as soon as `signal` is aborted. */
  function back(signal?: AbortSignal | null): Promise<void> {
    lose();
    return new Promise((resolve, reject) => {
      const leave = () => {
        waiting.delete(go);
        reject(signal!.reason);
      };
      const go = () => {
        signal?.removeEventListener("abort", leave);
        resolve();
      };
      signal?.addEventListener("abort", leave, { once: true });
      waiting.add(go);
    });
  }

  return {
    lose,
    back,
    view: (): LineView => view,
    on: (cb: () => void): (() => void) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
  };
}

/** Calls `fn` each time a shown loss ends, and never for a good line as it is; returns the way to stop. */
export function onLineBack(of: Pick<ReturnType<typeof createLine>, "on" | "view">, fn: () => void): () => void {
  let seen = of.view().backAt;
  return of.on(() => {
    const { backAt } = of.view();
    if (backAt === seen) return;
    seen = backAt;
    fn();
  });
}

/** The page's own line. `fetch` is taken here, before main.tsx puts its wrappers around it. */
export const line = createLine({
  send: globalThis.fetch.bind(globalThis),
  timers: { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) },
  now: Date.now,
  onReturn: browserReturn,
});

export const useLine = (): LineView => useSyncExternalStore(line.on, () => line.view(), () => line.view());

/** Ties the shared socket to the line: a drop asks whether the line is lost, and the end of a shown loss reconnects at once. Any other drop keeps its backoff. */
export function useSocketLine(socket: Pick<ManagersSocket, "on" | "retryNow">): LineView {
  const view = useLine();
  useEffect(() => socket.on("connection", ({ up }: { up: boolean }) => { if (!up) line.lose(); }), [socket]);
  useEffect(() => { if (view.backAt !== undefined) socket.retryNow(); }, [socket, view.backAt]);
  return view;
}

/** `on`, once it has lasted as long as a loss must before a sign says so. */
export function useLasting(on: boolean): boolean {
  const [lasted, setLasted] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setLasted(true), SIGN_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setLasted(false);
    };
  }, [on]);
  return on && lasted;
}

/** Their callers rely on a failure: they wait for the dashboard to stop and come back within a time of their own, or never end. */
const NEVER_HELD = ["/api/session", "/api/service", "/api/update/run", "/api/remotes/events"];

function mayHold(input: RequestInfo | URL, init?: RequestInit): boolean {
  if (typeof input !== "string" || !input.startsWith("/api/") || init?.keepalive || (init?.method ?? "GET") !== "GET") return false;
  return !NEVER_HELD.includes(input.split("?", 1)[0]!);
}

/** Waits for the end of a good JSON answer, so one cut in the middle fails here. Streams, files and errors are handed over at once. */
async function whole(res: Response): Promise<Response> {
  const json = /^application\/json\s*(;|$)/i.test(res.headers.get("content-type") ?? "");
  if (res.ok && json && !/^attachment/i.test(res.headers.get("content-disposition") ?? "")) await res.clone().arrayBuffer();
  return res;
}

/** `inner`, where a read that nobody answered waits for the line and is asked again: its caller sees a slow answer, not an error. */
export function holdingFetch(inner: Fetch, on: Pick<ReturnType<typeof createLine>, "back">): Fetch {
  return async (input, init) => {
    if (!mayHold(input, init)) return inner(input, init);
    const signal = init?.signal;
    for (let tries = 1; ; tries++) {
      try {
        return await whole(await inner(input, init));
      } catch (err) {
        if (signal?.aborted) throw signal.reason;
        if (tries >= MAX_TRIES) throw err; // as fetch reported it: the caller names the read
        await on.back(signal);
      }
    }
  };
}
