import { useEffect, useRef, useState, type RefObject } from "react";
import { Eye } from "lucide-react";
import { BrowserCanvas } from "@/components/browser.canvas.lazy.tsx";
import { BrowserZoom, useZoom, ZoomTrigger, type Zoom } from "@/components/browser.zoom.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { elapsedText } from "@/lib/browser.card.ts";
import { placeLabel } from "@/lib/browser.labels.ts";
import { cn } from "@/lib/cn.ts";
import type { BrowserFeed } from "@/lib/use.browser.feed.ts";
import { useOnScreen } from "@/lib/use.browser.feed.hooks.ts";
import { words } from "../../lang/lang.ts";
import type { SeenView } from "../../server/browser.seen.hub.ts";

// A browser we only detected (started outside claude-manager), seen read-only: a live picture when it has a debugging
// port on this machine, else a plain sentence saying why there is none. Used by the dock's Browser card and the Live tab.

const SAY = words(
  {
    noPort: "This browser runs without a way to watch it, so only its details can be shown.",
    noPicture: "This browser can't be watched right now, so only its details are shown.",
    outside: "outside claude-manager", agent: "Agent", started: (who: string, known: boolean) => `Started ${known ? "by " : ""}${who}`,
    copy: (name: string) => `Opened by a test copy of claude-manager (${name})`,
    closeThere: "It can only be closed where it was opened.",
    live: (place: string) => `Live view of ${place}`, page: "the page", waiting: "Waiting for a picture…", browser: "Browser",
    tile: (title: string) => `Browser started outside claude-manager: ${title}`,
    watchOnly: "Watch only", whyWatchOnly: "Not started here, so it is never closed automatically.", closeIt: "Close it where it was opened.", seenFor: (age: string) => `Seen for ${age}`,
  },
  {
    noPort: "Browser ini berjalan tanpa jalur untuk ditonton, jadi hanya keterangannya yang bisa ditampilkan.",
    noPicture: "Browser ini belum bisa ditonton, jadi hanya keterangannya yang ditampilkan.",
    outside: "di luar claude-manager", agent: "Agent", started: (who, known) => `Dimulai ${known ? "oleh " : ""}${who}`,
    copy: (name) => `Dibuka oleh salinan uji claude-manager (${name})`,
    closeThere: "Hanya bisa ditutup di tempat ia dibuka.",
    live: (place) => `Tampilan langsung ${place}`, page: "halaman", waiting: "Menunggu gambar…", browser: "Browser",
    tile: (title) => `Browser yang dimulai di luar claude-manager: ${title}`,
    watchOnly: "Hanya ditonton", whyWatchOnly: "Tidak dimulai dari sini, jadi tidak pernah ditutup otomatis.", closeIt: "Tutup di tempat ia dibuka.", seenFor: (age) => `Terlihat selama ${age}`,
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

/** "Started by claude · site", else the test copy that opened it, else "Started outside claude-manager". */
export function seenStartedText(s: Pick<SeenView, "starter" | "copy">): string {
  const known = s.starter?.agentType || s.starter?.cwd;
  return !known && s.copy ? SAY().copy(s.copy) : SAY().started(seenStarterText(s), !!s.starter);
}

/** True for a detected browser's id (b-seen-N): its own card says what is wrong with it, so no banner does. */
export const isDetectedId = (id: string): boolean => /^b-seen-\d+$/.test(id);

/** Why a detected browser has no Stop button; nothing when it has one (or an older server did not say). */
export function CloseThere({ seen: b }: { seen: Pick<SeenView, "canStop"> }) {
  return b.canStop === false ? <p className="min-w-0 break-words text-xs text-muted-foreground">{SAY().closeThere}</p> : null;
}

/** Where a card's page is, in plain words, this machine as "This computer (port 5981)/login". */
export const cardPlace = (url: string | null | undefined): string => placeLabel(url);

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
 * Watches detected browser `b` while `ref` is on screen (thumbnail rate) or shown large (`zoomed`, full rate, same
 * subscription) and follows its page title and URL. Does nothing for a browser that cannot be watched.
 */
export function useSeenWatch(feed: BrowserFeed | null, b: Pick<SeenView, "id" | "kind">, ref: RefObject<Element | null>, zoomed = false): SeenPage {
  const visible = useOnScreen(ref);
  const watch = !!feed && (visible || zoomed) && seenCanWatch(b);
  const [page, setPage] = useState<SeenPage>(() => pageOf(feed, b.id, { title: "", url: "" }));
  useEffect(() => {
    if (!feed || !watch) return;
    return watchSeen(feed, b.id, () => setPage((before) => pageOf(feed, b.id, before)));
  }, [feed, b.id, watch]);
  useEffect(() => {
    if (feed && watch) feed.subscribe(b.id, zoomed ? "stage" : "thumb");
  }, [feed, b.id, watch, zoomed]);
  return page;
}

/** The one sentence shown in place of a picture that cannot be had; nothing while one is shown or on its way. */
export function NoPicture({ seen: b, page }: { seen: Pick<SeenView, "kind">; page: SeenPage }) {
  const watchable = seenCanWatch(b);
  if (watchable && !page.outside) return null;
  return <p className="min-w-0 break-words text-xs text-muted-foreground">{watchable ? SAY().noPicture : SAY().noPort}</p>;
}

/** The live picture of a detected browser (never takes input), or the sentence saying why there is none. */
export function SeenPicture({ seen: b, feed, connected, page, zoom, className }: { seen: SeenView; feed: BrowserFeed | null; connected: boolean; page: SeenPage; zoom: Zoom; className?: string }) {
  const t = SAY();
  const { close } = zoom;
  // A view that ended has nothing to show large.
  useEffect(() => {
    if (page.outside) close();
  }, [page.outside, close]);
  if (!seenCanWatch(b)) return <NoPicture seen={b} page={page} />;
  const place = cardPlace(page.url);
  const label = t.live(place || t.page);
  // With no picture the canvas stays mounted but hidden, so the first frame of a retried view is not missed.
  return (
    <>
      <NoPicture seen={b} page={page} />
      <div className={page.outside ? "hidden" : (className ?? "relative aspect-video w-full overflow-hidden rounded-md bg-muted")}>
        <ZoomTrigger zoom={zoom} site={place.split("/")[0] || page.title}>
          <BrowserCanvas feed={feed} id={b.id} connected={connected} input={false} variant="thumb" label={label} placeholder={t.waiting} />
        </ZoomTrigger>
      </div>
      {zoom.open && <BrowserZoom feed={feed} id={b.id} connected={connected} title={page.title || b.program || t.browser} place={place} label={label} placeholder={t.waiting} opener={zoom.opener} onClose={zoom.close} />}
    </>
  );
}

/** A live card's frame: stacked in the grid; `wide` (the only card) puts the picture left of the facts when there is room. */
export const cardFrame = (wide: boolean): string => cn("flex min-w-0 flex-col gap-2 rounded-lg bg-card p-3", wide && "@2xl:grid @2xl:grid-cols-[360px_minmax(0,1fr)] @2xl:items-start @2xl:gap-3");

/** One detected browser in the Live tab: its live picture, page title and place, who started it, and how long it has been seen. Watch only. */
export function SeenTile({ seen: b, feed, connected, now, wide = false }: { seen: SeenView; feed: BrowserFeed | null; connected: boolean; now: number; wide?: boolean }) {
  const ref = useRef<HTMLElement>(null);
  const zoom = useZoom();
  const page = useSeenWatch(feed, b, ref, zoom.open);
  const t = SAY();
  const title = page.title || b.program || t.browser;
  return (
    <article ref={ref} aria-label={t.tile(title)} className={cardFrame(wide)}>
      <div className="flex min-w-0 flex-col gap-2"><SeenPicture seen={b} feed={feed} connected={connected} page={page} zoom={zoom} /></div>
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex min-w-0 flex-col">
          <p className="truncate text-sm font-semibold text-foreground" title={page.title || undefined}>{title}</p>
          {page.url && <p className="truncate text-xs text-muted-foreground" title={page.url}>{cardPlace(page.url) || page.url}</p>}
        </div>
        <p className="line-clamp-3 min-w-0 break-words text-sm" title={seenStartedText(b)}>{seenStartedText(b)}</p>
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Tooltip content={t.whyWatchOnly} focusable><Badge variant="outline"><Eye aria-hidden />{t.watchOnly}</Badge></Tooltip>
          <span className="min-w-0 break-words">{t.closeIt}</span>
        </div>
        <p className="text-xs text-muted-foreground tabular-nums">{t.seenFor(elapsedText(now - b.firstSeen))}</p>
      </div>
    </article>
  );
}
