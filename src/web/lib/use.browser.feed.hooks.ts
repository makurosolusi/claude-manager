import { useEffect, useState, type RefObject } from "react";
import { withoutVideo, type BrowserError, type BrowserSession } from "./browser.view.ts";
import { BrowserFeed } from "./use.browser.feed.ts";

/** What the page shows from the feed. */
export interface BrowserFeedState {
  feed: BrowserFeed | null;
  /** Latest pushed sessions; null until the first push (the page shows the GET list meanwhile). */
  sessions: BrowserSession[] | null;
  connected: boolean;
  /** Latest refusal from the server, until the next push replaces it or `clearError` runs. */
  error: BrowserError | null;
  clearError: () => void;
}

/** One feed per page mount, closed on unmount. Opens only in an effect, so a static render opens no socket; `enabled` false keeps it closed (the Workspace panel until the owner watches an agent). */
export function useBrowserFeed(create: () => BrowserFeed = () => new BrowserFeed(), enabled = true): BrowserFeedState {
  const [feed, setFeed] = useState<BrowserFeed | null>(null);
  const [sessions, setSessions] = useState<BrowserSession[] | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<BrowserError | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const f = create();
    const stops = [f.on("sessions", (rows) => setSessions(withoutVideo(rows))),f.on("connection", setConnected), f.on("error", setError)];
    setFeed(f);
    return () => { stops.forEach((s) => s()); f.close(); setFeed(null); setConnected(false); setSessions(null); };
  }, [enabled]);
  return { feed, sessions, connected, error, clearError: () => setError(null) };
}

/** True while the element is on screen and the tab is visible; hidden tiles unsubscribe so the server stops its upstream stream. */
export function useOnScreen(ref: RefObject<Element | null>): boolean {
  const [inView, setInView] = useState(true);
  const [shown, setShown] = useState(() => typeof document === "undefined" || document.visibilityState !== "hidden");
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => setInView(entries.some((e) => e.isIntersecting)));
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  useEffect(() => {
    const on = () => setShown(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return inView && shown;
}
