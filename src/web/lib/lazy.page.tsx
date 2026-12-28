import { useEffect, useSyncExternalStore, type ComponentType, type JSX } from "react";
import { Button } from "@/components/ui/button.tsx";
import { pageArrived, pageMissing, retryMissingPage } from "@/lib/build.watch.ts";
import { words } from "../../lang/lang.ts";

// Pages whose code is downloaded when needed (docs/plans/fast-dashboard.md F8): the first load carries only the landing page.
// The rest follows quietly after first paint, and at once for a link under the pointer or the focus, so a click rarely waits.
// Code that did not arrive (a dropped line) is loaded again in place while its page is on screen; lib/build.watch.ts says
// when that is no use any more.

/** The first quiet download starts this long after the page runs, so the landing page's own reads go first. */
export const PRELOAD_DELAY_MS = 1500;
/** Between two quiet downloads where the browser cannot say it is idle (Safari). */
const PRELOAD_GAP_MS = 200;
/** The waits before a failed download is tried again; the last one repeats. */
export const RETRY_WAITS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 15_000];

const SAY = words(
  { loading: "Loading…", failed: "This page did not load.", retry: "Try again", codeFailed: "A part of the dashboard did not load. Reload the page and try again." },
  { loading: "Memuat…", failed: "Halaman ini tidak termuat.", retry: "Coba lagi", codeFailed: "Sebagian dashboard tidak termuat. Muat ulang halaman, lalu coba lagi." },
);

export type LazyPage<P> = ((props: P) => JSX.Element) & { preload(): Promise<void> };

const pages: { preload(): Promise<void> }[] = [];

/**
 * A component that loads its page on first use, and renders it in the same pass once loaded. `name` stays the element's type name.
 * `quiet`: for a panel or dialog, which draws nothing until loaded, so the layout around it never moves.
 * `fallback`: drawn instead until loaded; `problem` is the failed load's line with Try again.
 * `waits`: between tries after a failed download (tests pass short ones).
 */
export function lazyPage<P extends object>(name: string, load: () => Promise<ComponentType<P>>, { quiet = false, fallback, waits = RETRY_WAITS_MS }: { quiet?: boolean; fallback?: (props: P, problem: JSX.Element | null) => JSX.Element; waits?: readonly number[] } = {}): LazyPage<P> {
  let state: { Page?: ComponentType<P>; failed: boolean } = { failed: false };
  let pending: Promise<void> | undefined;
  const id = {}; // this page, for the watcher's count of failures
  let trying = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let tries = 0;
  const listeners = new Set<() => void>();
  const set = (next: typeof state) => { state = next; listeners.forEach((l) => l()); };
  const rest = () => { clearTimeout(timer); timer = undefined; tries = 0; };
  const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => { listeners.delete(l); if (!listeners.size) rest(); }; // off screen: the next use starts again
  };
  const snapshot = () => state;
  const preload = () => (pending ??= load().then(
    (Page) => { rest(); pageArrived(id); set({ Page, failed: false }); },
    (err: Error) => {
      pending = undefined; // the next use asks again
      throw new Error(`load page ${name}: ${err.message}`, { cause: err });
    },
  ));
  // One download and one timer per page, however many of it are on screen.
  const show = () => {
    if (trying || timer !== undefined) return;
    trying = true;
    void preload().catch(async (err: Error) => {
      console.warn(err.message);
      const next = await pageMissing(id);
      if (state.Page) return;
      if (next === "stuck") set({ failed: true });
      else if (listeners.size) timer = setTimeout(() => { timer = undefined; show(); }, waits[Math.min(tries++, waits.length - 1)]);
    }).finally(() => { trying = false; });
  };
  function Lazy(props: P) {
    const { Page, failed } = useSyncExternalStore(subscribe, snapshot, snapshot);
    useEffect(() => { if (!Page) show(); }, [Page]);
    if (Page) return <Page {...props} />;
    if (!failed && fallback) return fallback(props, null);
    if (!failed && quiet) return <></>;
    if (!failed) return <p role="status" className="p-4 text-sm text-muted-foreground">{SAY().loading}</p>;
    const problem = (
      <div role="alert" className="flex flex-col items-start gap-3 p-4 text-sm">
        <p>{SAY().failed}</p>
        {/* A browser may remember a failed import for good: with the server there, only a reload brings the page. */}
        <Button variant="outline" size="sm" onClick={() => void retryMissingPage().then((reloading) => { if (!reloading) show(); })}>{SAY().retry}</Button>
      </div>
    );
    return fallback ? fallback(props, problem) : problem;
  }
  Object.defineProperty(Lazy, "name", { value: name });
  const page = Object.assign(Lazy, { preload });
  pages.push(page);
  return page;
}

export interface LazyCode<T> {
  preload(): Promise<void>;
  /** One try: for work that has a way without this code. */
  once(): Promise<T>;
  /** Tries until the code is here; rejects when `signal` aborts, or with a sentence when the server is there and the code still does not come. `onWaiting` says that a try failed and another comes. */
  need(opts?: { signal?: AbortSignal; onWaiting?: (waiting: boolean) => void }): Promise<T>;
}

/** Code an action runs, downloaded like a page: ahead of need when the browser is idle, else at its first use. */
export function lazyCode<T>(name: string, load: () => Promise<T>, waits: readonly number[] = RETRY_WAITS_MS): LazyCode<T> {
  let pending: Promise<T> | undefined;
  const id = {}; // this code, for the watcher's count of failures
  const once = () => (pending ??= load().then(
    (code) => { pageArrived(id); return code; },
    (err: Error) => {
      pending = undefined; // the next use asks again
      throw new Error(`load code ${name}: ${err.message}`, { cause: err });
    },
  ));
  const need: LazyCode<T>["need"] = async ({ signal, onWaiting } = {}) => {
    let waiting = false;
    try {
      for (let tries = 0; ; tries++) {
        signal?.throwIfAborted();
        try {
          return await once();
        } catch (err) {
          console.warn((err as Error).message);
          if (!waiting) onWaiting?.((waiting = true));
          if ((await pageMissing(id)) === "stuck") throw new Error(SAY().codeFailed, { cause: err });
          await pause(waits[Math.min(tries, waits.length - 1)]!, signal);
        }
      }
    } finally {
      if (waiting) onWaiting?.(false);
    }
  };
  const code = { once, need, preload: () => once().then(() => {}) };
  pages.push(code);
  return code;
}

/** Waits `ms`; rejects when aborted. */
function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const gone = () => { clearTimeout(timer); reject(signal!.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", gone); resolve(); }, ms);
    signal?.addEventListener("abort", gone, { once: true });
  });
}

/** A download ahead of need: a failure only warns, and opening the page tries again and says so there. */
const quietly = (page: { preload(): Promise<void> }) => page.preload().then(() => true, (err: Error) => { console.warn(err.message); return false; });

/**
 * Downloads pages ahead of need: each in turn once the browser is idle, and the one behind a link the reader points at or
 * focuses. `pageAt` names the page of a `#/...` address. The first failure ends the background turn (the line is down).
 */
export function preloadPages(pageAt: (hash: string) => { preload(): Promise<void> } | undefined): void {
  const onLink = (e: Event) => {
    const href = (e.target as Element | null)?.closest?.('a[href^="#/"]')?.getAttribute("href");
    const page = href ? pageAt(href) : undefined;
    if (page) void quietly(page);
  };
  document.addEventListener("pointerover", onLink, { passive: true });
  document.addEventListener("focusin", onLink);
  const idle = (run: () => void) => (window.requestIdleCallback ? window.requestIdleCallback(run) : setTimeout(run, PRELOAD_GAP_MS));
  let at = 0;
  const next = () => {
    const page = pages[at++];
    if (page) idle(() => void quietly(page).then((ok) => { if (ok) next(); }));
  };
  setTimeout(next, PRELOAD_DELAY_MS);
}
