import { useEffect, useRef } from "react";
import { AppWindow, ChevronDown, ChevronUp, Eye, EyeOff, X } from "lucide-react";
import { BrowserCanvas } from "@/components/browser.canvas.tsx";
import { isLoopbackHost } from "@/components/devices.pair.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { openBreak, rememberBreak, SITES, type BreakSite } from "@/lib/break.window.ts";
import { cn } from "@/lib/cn.ts";
import { isAppWindow } from "@/lib/install.app.ts";
import { useBrowserFeed } from "@/lib/use.browser.feed.hooks.ts";
import { actVideo, closeVideo, hideVideo, openVideo, videoEnded, type VideoState } from "@/lib/video.widget.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    sites: "Video site", prev: "Previous video", next: "Next video", hide: "Hide and pause", show: "Show and play", small: "Open in a small window", close: "Close video",
    loading: "Opening the video", failed: "The video did not respond.", retry: "Try again", waiting: "Waiting for a picture…", hidden: "The video is hidden and paused.",
    picture: (name: string) => `${name} video`, sound: "The sound comes from the computer that runs claude-manager.",
  },
  {
    sites: "Situs video", prev: "Video sebelumnya", next: "Video berikutnya", hide: "Sembunyikan dan jeda", show: "Tampilkan dan putar", small: "Buka di jendela kecil", close: "Tutup video",
    loading: "Membuka video", failed: "Video tidak merespons.", retry: "Coba lagi", waiting: "Menunggu gambar…", hidden: "Video disembunyikan dan dijeda.",
    picture: (name) => `Video ${name}`, sound: "Suara keluar dari komputer yang menjalankan claude-manager.",
  },
);

const TOUCH = "max-sm:min-h-11 pointer-coarse:min-h-11";
const TOUCH_ICON = "max-sm:size-11 pointer-coarse:size-11";
const SHORT: Record<BreakSite, string> = { youtube: "YouTube", tiktok: "TikTok", instagram: "Instagram", facebook: "Facebook" };

/** The live picture: asked for only while this is on screen, with the owner in control so clicks and keys reach the page. */
function Picture({ id, label }: { id: string; label: string }) {
  const { feed, connected } = useBrowserFeed();
  const seen = useRef(false);
  useEffect(() => {
    if (!feed) return;
    return feed.on("sessions", (rows) => {
      if (rows.some((r) => r.id === id)) seen.current = true;
      else if (seen.current) videoEnded(id);
    });
  }, [feed, id]);
  useEffect(() => {
    if (!feed || !connected) return;
    feed.subscribe(id, "stage");
    feed.control(id, true);
    return () => feed.unsubscribe(id);
  }, [feed, connected, id]);
  return (
    <div className="aspect-[500/890] w-full overflow-hidden rounded-md border" onPointerDownCapture={() => feed?.control(id, true)}>
      <BrowserCanvas feed={feed} id={id} connected={connected} input variant="stage" label={label} placeholder={SAY().waiting} />
    </div>
  );
}

export function VideoBody({ video, hostname = typeof location === "undefined" ? "127.0.0.1" : location.hostname }: { video: VideoState; /** Where the dashboard was opened from. */ hostname?: string }) {
  const t = SAY();
  const { id, site, loading, hidden, fail } = video;
  if (!site) return null;
  const smallWindow = () => {
    // The window is asked first, inside the click.
    if (openBreak(site, isAppWindow())) void hideVideo(true);
  };
  const icon = (label: string, Icon: typeof X, onClick: () => void, off = false) => (
    <Button size="icon-sm" variant="ghost" title={label} aria-label={label} className={TOUCH_ICON} disabled={off} onClick={onClick}><Icon aria-hidden /></Button>
  );
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="@container">
        {/* One line where all four names fit, else 2x2: never a lone name on its own line, never a cut one. */}
        <div role="group" aria-label={t.sites} className="grid grid-cols-2 gap-1 @min-[18rem]:grid-cols-4">
          {(Object.keys(SITES) as BreakSite[]).map((s) => (
            <Button key={s} size="sm" variant={s === site ? "secondary" : "ghost"} aria-pressed={s === site} className={cn("px-1", TOUCH)} onClick={() => { if (s !== site) { void openVideo(s); rememberBreak(s, "panel"); } }}>{SHORT[s]}</Button>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {icon(t.prev, ChevronUp, () => void actVideo("prev"), !id || hidden)}
        {icon(t.next, ChevronDown, () => void actVideo("next"), !id || hidden)}
        {icon(hidden ? t.show : t.hide, hidden ? Eye : EyeOff, () => void hideVideo(!hidden), !id)}
        {icon(t.small, AppWindow, smallWindow)}
        <span className="ml-auto">{icon(t.close, X, () => void closeVideo())}</span>
      </div>
      {fail && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-tone-danger-fg">
          <span title={fail.why}>{t.failed}</span>
          <Button size="sm" variant="outline" className={TOUCH} onClick={fail.retry}>{t.retry}</Button>
        </div>
      )}
      {loading ? <Skeleton label={t.loading} rows={3} className="p-0" />
        : hidden ? <p className="text-xs text-muted-foreground">{t.hidden}</p>
        : id && <Picture key={id} id={id} label={t.picture(SITES[site].name)} />}
      {!isLoopbackHost(hostname) && <p className="text-xs text-muted-foreground">{t.sound}</p>}
    </div>
  );
}
