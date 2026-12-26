import { useEffect, useRef, useState } from "react";

// The one rule for a read that failed for a passing reason (the server restarts at every install): it is read again by itself,
// later each time, only while the page is visible, and at once when he is back or online.

/** Waits between tries of a failed read; the last one repeats. */
export const RETRY_WAITS_MS: readonly number[] = [2_000, 5_000, 15_000, 30_000];

const AWAY: readonly number[] = [0, 502, 503, 504];

/** Whether asking again may work: no answer (network, a proxy in front of a stopped server) or a stopped host. What the server itself said (400, 403, 404, a 500 with its reason) stays. */
export function isPassing(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const { status, unanswered } = err as { status?: number; unanswered?: boolean };
  return status === undefined || AWAY.includes(status) || (status === 500 && unanswered === true);
}

/** Tells one resource's reader when to ask again. A try is never asked for while another read of it is out. */
export interface Retry {
  /** A read went out, whoever asked for it: its outcome decides what comes next. */
  busy(): void;
  /** The read failed; `again` false: it is not asked for by itself. */
  failed(again: boolean): void;
  /** The read worked, or nobody needs it any more. */
  done(): void;
}

export function createRetry(read: () => void): Retry {
  let misses = 0;
  /** The last read failed and none is out. */
  let waiting = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unlisten: (() => void) | undefined;
  const visible = () => globalThis.document?.visibilityState !== "hidden";
  const now = () => {
    if (!waiting || !visible()) return;
    busy();
    read();
  };
  const busy = () => { waiting = false; clearTimeout(timer); };
  const listen = () => {
    const { window: page, document: doc } = globalThis;
    const turned = () => (visible() ? now() : clearTimeout(timer));
    page?.addEventListener?.("focus", now);
    page?.addEventListener?.("online", now);
    doc?.addEventListener?.("visibilitychange", turned);
    return () => {
      page?.removeEventListener?.("focus", now);
      page?.removeEventListener?.("online", now);
      doc?.removeEventListener?.("visibilitychange", turned);
    };
  };
  const done = () => { busy(); misses = 0; unlisten?.(); unlisten = undefined; };
  return {
    busy,
    done,
    failed(again) {
      if (!again) return done();
      busy();
      waiting = true;
      unlisten ??= listen();
      const wait = RETRY_WAITS_MS[Math.min(misses++, RETRY_WAITS_MS.length - 1)]!;
      if (visible()) timer = setTimeout(now, wait);
    },
  };
}

/** `createRetry` for a component that reads outside the shared store; it ends with the component. `read` may change between draws. */
export function useRetry(read: () => void): Retry {
  const latest = useRef(read);
  latest.current = read;
  const live = useRef(false);
  const [retry] = useState((): Retry => {
    const own = createRetry(() => latest.current());
    // An answer may land after the component is gone.
    return { ...own, failed: (again) => own.failed(again && live.current) };
  });
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; retry.done(); };
  }, [retry]);
  return retry;
}
