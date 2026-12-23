import { useEffect, useRef, useState, type CSSProperties } from "react";
import { AppWindow, ChevronDown, ChevronUp, Eye, EyeOff, Volume2, VolumeX, X } from "lucide-react";
import { BrowserCanvas } from "@/components/browser.canvas.tsx";
import { isLoopbackHost } from "@/components/devices.pair.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { openBreak, rememberBreak, SITES, type BreakSite } from "@/lib/break.window.ts";
import { cn } from "@/lib/cn.ts";
import { isAppWindow } from "@/lib/install.app.ts";
import { useBrowserFeed } from "@/lib/use.browser.feed.hooks.ts";
import { setVideoSound, startVideoStream, unlockVideoSound, useVideoSound, type Shown } from "@/lib/video.stream.client.ts";
import { actVideo, closeVideo, hideVideo, openVideo, videoEnded, type VideoState } from "@/lib/video.widget.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    sites: "Video site", prev: "Previous video", next: "Next video", hide: "Hide and pause", show: "Show and play", small: "Open in a small window", close: "Close video",
    loading: "Opening the video", failed: "The video did not respond.", retry: "Try again", waiting: "Waiting for a picture…", hidden: "The video is hidden and paused.",
    picture: (name: string) => `${name} video`, soundOn: "Turn on sound", soundOff: "Turn off sound", noSound: "No sound here for now.",
  },
  {
    sites: "Situs video", prev: "Video sebelumnya", next: "Video berikutnya", hide: "Sembunyikan dan jeda", show: "Tampilkan dan putar", small: "Buka di jendela kecil", close: "Tutup video",
    loading: "Membuka video", failed: "Video tidak merespons.", retry: "Coba lagi", waiting: "Menunggu gambar…", hidden: "Video disembunyikan dan dijeda.",
    picture: (name) => `Video ${name}`, soundOn: "Nyalakan suara", soundOff: "Matikan suara", noSound: "Belum ada suara di sini.",
  },
);

const TOUCH = "max-sm:min-h-11 pointer-coarse:min-h-11";
const TOUCH_ICON = "max-sm:size-11 pointer-coarse:size-11";
const SHORT: Record<BreakSite, string> = { youtube: "YouTube", tiktok: "TikTok", instagram: "Instagram", facebook: "Facebook" };

/** While the smooth video lies over it, the live picture only has to follow what is around the video. */
const SMOOTH_LIVE_FPS = 3;
/** With the site's controls seen through holes, a like or an opened comment has to show within half a second. */
const HOLES_LIVE_FPS = 5;
/** After a click, wheel or key in the picture, the live picture comes at its full rate this long. */
const TOUCHED_MS = 2_000;
const HOLE_RADIUS = 6;

/** The overlay's box (the drawn picture, which clips it) and the video's place in it. */
interface Laid { box: CSSProperties; video: CSSProperties }

/** A clip that keeps a w by h box except the holes, each with rounded corners. */
function cutOut(w: number, h: number, holes: Shown["rect"][]): string {
  const n = (v: number) => Math.round(v * 10) / 10;
  const paths = holes.map((hole) => {
    const r = n(Math.min(HOLE_RADIUS, hole.w / 2, hole.h / 2));
    const left = n(hole.x), top = n(hole.y), right = n(hole.x + hole.w), bottom = n(hole.y + hole.h);
    const corner = (x: number, y: number) => `A${r} ${r} 0 0 1 ${n(x)} ${n(y)}`;
    return `M${n(left + r)} ${top}H${n(right - r)}${corner(right, top + r)}V${n(bottom - r)}${corner(right - r, bottom)}H${n(left + r)}${corner(left, bottom - r)}V${n(top + r)}${corner(left + r, top)}Z`;
  });
  return `path(evenodd, "M0 0H${n(w)}V${n(h)}H0Z${paths.join("")}")`;
}

/** Page pixels to the picture as it is drawn inside `box`. */
export function layOn(shown: Shown, picture: DOMRect, box: DOMRect): Laid | null {
  if (!picture.width || !picture.height) return null;
  const kx = picture.width / shown.page.w;
  const ky = picture.height / shown.page.h;
  const video: CSSProperties = { left: shown.rect.x * kx, top: shown.rect.y * ky, width: shown.rect.w * kx, height: shown.rect.h * ky };
  if (shown.holes.length) {
    const inVideo = shown.holes.map((h) => ({ x: (h.x - shown.rect.x) * kx, y: (h.y - shown.rect.y) * ky, w: h.w * kx, h: h.h * ky }));
    video.clipPath = cutOut(shown.rect.w * kx, shown.rect.h * ky, inVideo);
  }
  return { box: { left: picture.left - box.left, top: picture.top - box.top, width: picture.width, height: picture.height }, video };
}

/** The live picture: asked for only while this is on screen, with the owner in control so clicks and keys reach the page. */
function Picture({ id, label }: { id: string; label: string }) {
  const { feed, connected } = useBrowserFeed();
  const seen = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [laid, setLaid] = useState<Laid | null>(null);
  const smooth = laid !== null;
  const holed = !!laid?.video.clipPath;
  const [touched, setTouched] = useState(false);
  const calm = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touch = () => {
    setTouched(true);
    if (calm.current) clearTimeout(calm.current);
    calm.current = setTimeout(() => setTouched(false), TOUCHED_MS);
  };
  useEffect(() => () => { if (calm.current) clearTimeout(calm.current); }, []);
  const liveFps = !smooth || touched ? undefined : holed ? HOLES_LIVE_FPS : SMOOTH_LIVE_FPS;
  useEffect(() => {
    if (!video.current) return;
    return startVideoStream(video.current, (shown) => {
      const picture = box.current?.querySelector("canvas")?.getBoundingClientRect();
      const next = shown && picture ? layOn(shown, picture, box.current!.getBoundingClientRect()) : null;
      setLaid((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
    });
  }, []);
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
  useEffect(() => {
    if (feed && connected) feed.subscribe(id, "stage", liveFps);
  }, [feed, connected, id, liveFps]);
  return (
    <div ref={box} className="relative aspect-[500/890] w-full overflow-hidden rounded-md border" onPointerDownCapture={() => { feed?.control(id, true); unlockVideoSound(); touch(); }} onWheelCapture={touch} onKeyDownCapture={touch}>
      <BrowserCanvas feed={feed} id={id} connected={connected} input variant="stage" label={label} placeholder={SAY().waiting} />
      {/* Clicks, wheel and keys pass through to the live picture, which stays underneath as the fallback. */}
      <div aria-hidden className={cn("pointer-events-none absolute overflow-hidden", !laid && "invisible")} style={laid?.box}>
        <video ref={video} playsInline className="absolute max-w-none object-cover" style={laid?.video} />
      </div>
    </div>
  );
}

/** Sound on or off; after a refusal by the browser, one clear button that brings it. */
function SoundButton() {
  const t = SAY();
  const { on, blocked } = useVideoSound();
  if (on && blocked) return <Button size="sm" variant="secondary" className={TOUCH} onClick={() => setVideoSound(true)}><VolumeX aria-hidden />{t.soundOn}</Button>;
  const label = on ? t.soundOff : t.soundOn;
  const Icon = on ? Volume2 : VolumeX;
  return <Button size="icon-sm" variant="ghost" title={label} aria-label={label} className={TOUCH_ICON} onClick={() => setVideoSound(!on)}><Icon aria-hidden /></Button>;
}

/** On another computer, and only once the smooth video was given up. */
function NoSound() {
  return useVideoSound().gone ? <p className="text-xs text-muted-foreground">{SAY().noSound}</p> : null;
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
        <SoundButton />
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
        : id && <Picture key={`${id}:${site}`} id={id} label={t.picture(SITES[site].name)} />}
      {!isLoopbackHost(hostname) && <NoSound />}
    </div>
  );
}
