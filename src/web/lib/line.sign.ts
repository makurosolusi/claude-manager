import { useEffect, useState } from "react";
import { useLasting, useLine } from "./line.ts";
import { useWide } from "./workspace.use.ts";

// When a page says "Reconnecting…" itself, so that it is said once (docs/plans/calm-connection-t2047.md B).

/** Once the line is back, a page's own socket has this long to return before the page says it is away. */
export const FIRST_NEWS_MS = 10_000;

/** True for that long from the end of a shown loss. */
function useJustBack(backAt: number | undefined): boolean {
  const [settled, setSettled] = useState<number>();
  useEffect(() => {
    if (backAt === undefined) return;
    const timer = setTimeout(() => setSettled(backAt), backAt + FIRST_NEWS_MS - Date.now());
    return () => clearTimeout(timer);
  }, [backAt]);
  return backAt !== undefined && settled !== backAt;
}

/** Only this page's socket is `down`, and has been for a while: a lost line is said elsewhere, and after it the socket gets its time to return. */
export function useDropSign(down: boolean): boolean {
  const { lost, backAt } = useLine();
  const justBack = useJustBack(backAt);
  return useLasting(down && !lost && !justBack);
}

/** A chat's own strip or banner: also for a lost line, except where the status bar is there to say it. */
export function useChatSign(down: boolean): boolean {
  const { lost } = useLine();
  const wide = useWide();
  const dropped = useDropSign(down);
  return dropped || (lost && !wide);
}
