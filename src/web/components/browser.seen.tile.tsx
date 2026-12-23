import { useEffect, useRef, useState, type RefObject } from "react";
import { BrowserCanvas } from "@/components/browser.canvas.tsx";
import { elapsedText } from "@/lib/browser.card.ts";
import { placeLabel } from "@/lib/browser.labels.ts";
import type { BrowserFeed } from "@/lib/use.browser.feed.ts";
import { useOnScreen } from "@/lib/use.browser.feed.hooks.ts";
import { words } from "../../lang/lang.ts";
import type { SeenView } from "../../server/browser.seen.hub.ts";

// A browser we only detected (started outside claude-manager), seen read-only: a live picture when it has a debugging
// port on this machine, else a plain sentence saying why there is none. Used by the dock's Browser card and the Live tab.

const SAY = words(
  {
    noPort: "Live view isn't possible for this browser (it was started without a debugging port)",
    noPicture: "No live picture of this browser right now.",
    outside: "outside claude-manager", agent: "Agent", started: (who: string, known: boolean) => `Started ${known ? "by " : ""}${who}`,
    live: (place: string) => `Live view of ${place}`, page: "the page", waiting: "Waiting for a picture…", waitingPage: "Waiting for the page…", browser: "Browser",
    tile: (title: string) => `Browser started outside claude-manager: ${title}`,
    watchOnly: "Watch only. Not started here, so it is never closed automatically.", seenFor: (age: string) => `Seen for ${age}`,
  },
  {
    noPort: "Browser ini tidak bisa ditonton (dijalankan tanpa port debug)",
    noPicture: "Gambar langsung browser ini belum bisa ditampilkan.",
    outside: "di luar claude-manager", agent: "Agen", started: (who, known) => `Dimulai ${known ? "oleh " : ""}${who}`,
    live: (place) => `Tampilan langsung ${place}`, page: "halaman", waiting: "Menunggu gambar…", waitingPage: "Menunggu halaman…", browser: "Browser",
    tile: (title) => `Browser yang dimulai di luar claude-manager: ${title}`,
    watchOnly: "Hanya bisa ditonton. Tidak dimulai dari sini, jadi tidak pernah ditutup otomatis.", seenFor: (age) => `Terlihat selama ${age}`,
  },
);

/** Shown instead of a picture for a browser with no port to watch (pipe, Firefox, WebKit). */
export const NO_LIVE_VIEW = SAY("en").noPort;

/** True when the server can stream a picture of this detected browser. */
export const seenCanWatch = (s: Pick<SeenView, "kind">): boolean => s.kind === "chrome-debug-port";

/** The detected browser's starter as text: the agent kind and folder, or "outside claude-manager" (never closed automatically). */
export function seenStarterText(s: Pick<SeenView, "starter">): string {
  if (!s.starter) return SAY().outside;
  const dir = s.starter.cwd?.split("/").filter(Boolean).pop();
  return [s.starter.agentType ?? SAY().agent, dir].filter(Boolean).join(" · ");
}

/** "Started by claude · site" or "Started outside claude-manager". */
export const seenStartedText = (s: Pick<SeenView, "starter">): string => SAY().started(seenStarterText(s), !!s.starter);

/** Where a card's page is, in plain words: placeLabel, with this machine as "This computer (port 5981)/login" instead of "local app :5981/login". */
export function cardPlace(url: string | null | undefined): string {
  const label = placeLabel(url);
  const local = /^local app(?: :(\d+))?(.*)$/.exec(label);
  if (!local) return label;
  return `This computer${local[1] ? ` (port ${local[1]})` : ""}${local[2]}`;
}

/** The page a detected browser shows, from the live view's page state; empty until it arrives. */
export interface SeenPage { title: string; url: string; /** No picture can be had: it runs outside this chat, so nothing here acts on it. */ outside?: boolean }

/** First wait before a view that ended is asked for again; each next one twice as long, up to SEEN_RETRY_MAX_MS. */
const SEEN_RETRY_MS = 1000;
const SEEN_RETRY_MAX_MS = 30_000;

/** The page after the feed's latest state. A view that ended stays "no picture" until it is live again, so retries do not flicker. */
function pageOf(feed: BrowserFeed | null, id: string, before: SeenPage): SeenPage {
  const s = feed?.state(id);
  if (!s) return before;
  return { title: s.tabs.find((t) => t.active)?.title ?? "", url: s.url, outside: s.stream === "ended" || (s.stream !== "live" && before.outside) };
}

/**
 * Subscribes to detected browser `id` and calls `show` on each state. A view that ended (a browser just started has not
 * written its port yet) is asked for again by itself. Returns the stop function.
 */
export function watchSeen(feed: BrowserFeed, id: string, show: () => void, firstMs: number = SEEN_RETRY_MS): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let delay = firstMs;
  const cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const changed = () => {
    show();
    const stream = feed.state(id)?.stream;
    if (stream !== "ended") {
      if (stream === "live") delay = firstMs;
      return cancel();
    }
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      feed.unsubscribe(id);
      feed.subscribe(id, "thumb");
    }, delay);
    delay = Math.min(delay * 2, SEEN_RETRY_MAX_MS);
  };
  const off = feed.on("state", (s) => s.id === id && changed());
  feed.subscribe(id, "thumb");
  changed();
  return () => {
    off();
    cancel();
    feed.unsubscribe(id);
  };
}

/**
 * Watches detected browser `b` while `ref` is on screen (thumbnail rate) and follows its page title and URL.
 * Does nothing for a browser that cannot be watched.
 */
export function useSeenWatch(feed: BrowserFeed | null, b: Pick<SeenView, "id" | "kind">, ref: RefObject<Element | null>): SeenPage {
  const visible = useOnScreen(ref);
  const watch = !!feed && visible && seenCanWatch(b);
  const [page, setPage] = useState<SeenPage>(() => pageOf(feed, b.id, { title: "", url: "" }));
  useEffect(() => {
    if (!feed || !watch) return;
    return watchSeen(feed, b.id, () => setPage((before) => pageOf(feed, b.id, before)));
  }, [feed, b.id, watch]);
  return page;
}

/** The one sentence shown in place of a picture that cannot be had; nothing while one is shown or on its way. */
export function NoPicture({ seen: b, page }: { seen: Pick<SeenView, "kind">; page: SeenPage }) {
  const watchable = seenCanWatch(b);
  if (watchable && !page.outside) return null;
  return <p className="min-w-0 break-words text-xs text-muted-foreground">{watchable ? SAY().noPicture : SAY().noPort}</p>;
}

/** The live picture of a detected browser (never takes input), or the sentence saying why there is none. */
export function SeenPicture({ seen: b, feed, connected, page, className }: { seen: SeenView; feed: BrowserFeed | null; connected: boolean; page: SeenPage; className?: string }) {
  const t = SAY();
  if (!seenCanWatch(b)) return <NoPicture seen={b} page={page} />;
  // With no picture the canvas stays mounted but hidden, so the first frame of a retried view is not missed.
  return (
    <>
      <NoPicture seen={b} page={page} />
      <div className={page.outside ? "hidden" : (className ?? "relative aspect-video w-full overflow-hidden rounded-md border bg-muted")}>
        <BrowserCanvas feed={feed} id={b.id} connected={connected} input={false} variant="thumb" label={t.live(cardPlace(page.url) || t.page)} placeholder={t.waiting} />
      </div>
    </>
  );
}

/** One detected browser in the Live tab: its live picture, page title and place, who started it, and how long it has been seen. Watch only. */
export function SeenTile({ seen: b, feed, connected, now }: { seen: SeenView; feed: BrowserFeed | null; connected: boolean; now: number }) {
  const ref = useRef<HTMLElement>(null);
  const page = useSeenWatch(feed, b, ref);
  const t = SAY();
  const title = page.title || (seenCanWatch(b) && !page.outside ? t.waitingPage : t.browser);
  return (
    <article ref={ref} aria-label={t.tile(title)} className="flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-3">
      <SeenPicture seen={b} feed={feed} connected={connected} page={page} />
      <div className="flex min-w-0 flex-col">
        <p className="truncate text-sm font-semibold text-foreground" title={page.title || undefined}>{title}</p>
        {page.url && <p className="truncate text-xs text-muted-foreground" title={page.url}>{cardPlace(page.url) || page.url}</p>}
      </div>
      <p className="min-w-0 truncate text-sm" title={seenStartedText(b)}>{seenStartedText(b)}</p>
      <p className="min-w-0 break-words text-xs text-muted-foreground">{t.watchOnly}</p>
      <p className="text-xs text-muted-foreground tabular-nums">{t.seenFor(elapsedText(now - b.firstSeen))}</p>
    </article>
  );
}
