import { useEffect, useRef, useState, type RefObject } from "react";
import { BrowserCanvas } from "@/components/browser.canvas.tsx";
import { elapsedText } from "@/lib/browser.card.ts";
import { placeLabel } from "@/lib/browser.labels.ts";
import type { BrowserFeed } from "@/lib/use.browser.feed.ts";
import { useOnScreen } from "@/lib/use.browser.feed.hooks.ts";
import type { SeenView } from "../../server/browser.seen.hub.ts";

// A browser we only detected (started outside claude-manager), seen read-only: a live picture when it has a debugging
// port on this machine, else a plain sentence saying why there is none. Used by the dock's Browser card and the Live tab.

/** Shown instead of a picture for a browser with no port to watch (pipe, Firefox, WebKit). */
export const NO_LIVE_VIEW = "Live view isn't possible for this browser (it was started without a debugging port)";

/** True when the server can stream a picture of this detected browser. */
export const seenCanWatch = (s: Pick<SeenView, "kind">): boolean => s.kind === "chrome-debug-port";

/** The detected browser's starter as text: the agent kind and folder, or "outside claude-manager" (never closed automatically). */
export function seenStarterText(s: Pick<SeenView, "starter">): string {
  if (!s.starter) return "outside claude-manager";
  const dir = s.starter.cwd?.split("/").filter(Boolean).pop();
  return [s.starter.agentType ?? "Agent", dir].filter(Boolean).join(" · ");
}

/** "Started by claude · site" or "Started outside claude-manager". */
export const seenStartedText = (s: Pick<SeenView, "starter">): string => `Started ${s.starter ? "by " : ""}${seenStarterText(s)}`;

/** Where a card's page is, in plain words: placeLabel, with this machine as "This computer (port 5981)/login" instead of "local app :5981/login". */
export function cardPlace(url: string | null | undefined): string {
  const label = placeLabel(url);
  const local = /^local app(?: :(\d+))?(.*)$/.exec(label);
  if (!local) return label;
  return `This computer${local[1] ? ` (port ${local[1]})` : ""}${local[2]}`;
}

/** The page a detected browser shows, from the live view's page state; empty until it arrives. */
export interface SeenPage { title: string; url: string; /** No picture can be had: it runs outside this chat, so nothing here acts on it. */ outside?: boolean }

/**
 * Watches detected browser `b` while `ref` is on screen (thumbnail rate) and follows its page title and URL.
 * Does nothing for a browser that cannot be watched.
 */
export function useSeenWatch(feed: BrowserFeed | null, b: Pick<SeenView, "id" | "kind">, ref: RefObject<Element | null>): SeenPage {
  const visible = useOnScreen(ref);
  const watch = !!feed && visible && seenCanWatch(b);
  const [page, setPage] = useState<SeenPage>({ title: "", url: "" });
  useEffect(() => {
    if (!feed || !watch) return;
    const show = () => {
      const s = feed.state(b.id);
      if (s) setPage({ title: s.tabs.find((t) => t.active)?.title ?? "", url: s.url, outside: s.stream === "ended" });
    };
    show();
    const off = feed.on("state", (s) => s.id === b.id && show());
    feed.subscribe(b.id, "thumb");
    return () => { off(); feed.unsubscribe(b.id); };
  }, [feed, b.id, watch]);
  return page;
}

/** The live picture of a detected browser (never takes input), or the sentence saying why there is none. */
export function SeenPicture({ seen: b, feed, connected, page, className }: { seen: SeenView; feed: BrowserFeed | null; connected: boolean; page: SeenPage; className?: string }) {
  if (!seenCanWatch(b)) return <p className="min-w-0 break-words text-xs text-muted-foreground">{NO_LIVE_VIEW}</p>;
  return (
    <div className={className ?? "relative aspect-video w-full overflow-hidden rounded-md border bg-muted"}>
      <BrowserCanvas feed={feed} id={b.id} connected={connected} input={false} variant="thumb" label={`Live view of ${cardPlace(page.url) || "the page"}`} placeholder="Waiting for a picture…" />
    </div>
  );
}

/** One detected browser in the Live tab: its live picture, page title and place, who started it, and how long it has been seen. Watch only. */
export function SeenTile({ seen: b, feed, connected, now }: { seen: SeenView; feed: BrowserFeed | null; connected: boolean; now: number }) {
  const ref = useRef<HTMLElement>(null);
  const page = useSeenWatch(feed, b, ref);
  const title = page.title || (seenCanWatch(b) ? "Waiting for the page…" : "Browser");
  return (
    <article ref={ref} aria-label={`Browser started outside claude-manager: ${title}`} className="flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-3">
      <SeenPicture seen={b} feed={feed} connected={connected} page={page} />
      <div className="flex min-w-0 flex-col">
        <p className="truncate text-sm font-semibold text-foreground" title={page.title || undefined}>{title}</p>
        {page.url && <p className="truncate text-xs text-muted-foreground" title={page.url}>{cardPlace(page.url) || page.url}</p>}
      </div>
      <p className="min-w-0 truncate text-sm" title={seenStartedText(b)}>{seenStartedText(b)}</p>
      <p className="min-w-0 break-words text-xs text-muted-foreground">Watch only. Not started here, so it is never closed automatically.</p>
      <p className="text-xs text-muted-foreground tabular-nums">Seen for {elapsedText(now - b.firstSeen)}</p>
    </article>
  );
}
