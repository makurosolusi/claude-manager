import { useEffect, useRef, useState } from "react";
import { Square } from "lucide-react";
import { DESKTOP_ID, type DesktopStatus } from "../../desktop/desktop.types.ts";
import { BrowserCanvas } from "@/components/browser.canvas.lazy.tsx";
import { Lightbox, type LightboxImage } from "@/components/chat.lightbox.tsx";
import { PictureButton } from "@/components/picture.button.tsx";
import { Button } from "@/components/ui/button.tsx";
import { actionLine, agoShort, queueLine, SAY, SEEN_URL, seenPicture, type DesktopView, type Run } from "@/lib/desktop.ts";
import { fmtClock } from "@/lib/format.ts";
import { usePhone } from "@/lib/phone.use.ts";
import { privacyHidden } from "@/lib/privacy.ts";
import { decoderFor } from "@/lib/use.browser.canvas.ts";
import { useBrowserFeed, useOnScreen } from "@/lib/use.browser.feed.hooks.ts";

/** Frames a second asked for the live picture on a wide and on a narrow screen. */
const FPS = { wide: 5, narrow: 2 };

/** Who has the Mac, what they do and who is next, with the large Stop. */
export function DesktopWho({ status, view, run }: { status: DesktopStatus; view: DesktopView; run: Run }) {
  const t = SAY();
  const held = status.state === "working" || status.state === "paused" || status.state === "asking" || status.state === "locked";
  if (!held) return null;
  return (
    <div className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        {status.user && (
          <p className="flex items-baseline gap-2">
            <span className="min-w-0 truncate font-medium" title={status.user.name}>{status.user.name}</span>
            {status.since !== null && <span className="shrink-0 text-sm font-normal text-muted-foreground">{t.since(fmtClock(new Date(status.since)))}</span>}
          </p>
        )}
        {/* "Now" only while it is going on: a question, a pause, a lock or a lost permission means it is over. */}
        {status.action && status.state === "working" && !status.lost && <p className="line-clamp-2 break-words text-sm text-muted-foreground">{t.action} {actionLine(status.action)}</p>}
        {status.queue.length > 0 && <p className="line-clamp-2 break-all text-xs text-muted-foreground">{t.next} {queueLine(status.queue.map((a) => a.name))}</p>}
      </div>
      <Button variant="destructive" size="lg" className="shrink-0" busy={view.pending.has("stop") && "run"} onClick={() => run("stop")}>
        <Square aria-hidden />{t.stop}
      </Button>
    </div>
  );
}

/** `onDrawn` hears whose window each drawn picture shows: null the display, undefined not known or no picture any more. */
function LivePicture({ empty, onDrawn }: { empty: string; onDrawn: (app: string | null | undefined) => void }) {
  const t = SAY();
  const ref = useRef<HTMLDivElement>(null);
  const { feed, connected } = useBrowserFeed();
  const shown = useOnScreen(ref);
  const phone = usePhone();
  useEffect(() => {
    if (!feed || !shown) return;
    feed.subscribe(DESKTOP_ID, "stage", phone ? FPS.narrow : FPS.wide);
    return () => feed.unsubscribe(DESKTOP_ID);
  }, [feed, shown, phone]);
  useEffect(() => {
    const stop = decoderFor(DESKTOP_ID).attach((d) => onDrawn(d.app));
    return () => { stop(); onDrawn(undefined); };
  }, [onDrawn]);
  return (
    <div ref={ref} className="size-full">
      <BrowserCanvas feed={feed} id={DESKTOP_ID} connected={connected} input={false} variant="zoom" label={t.picture} placeholder={empty} />
    </div>
  );
}

/** The box keeps one shape for the live view, the still and the empty text, so the page never jumps. */
export function DesktopPicture({ status, now, privacy }: { status: DesktopStatus; now: number; privacy?: boolean }) {
  const t = SAY();
  const [broken, setBroken] = useState<number | null>(null);
  // The server gives no still in privacy mode. Not known yet draws as off, so nothing flashes.
  const hidden = privacy === true && !status.canWatch;
  const seen = !hidden && status.seen && status.seen.at !== broken ? status.seen : null;
  const { behind } = status;
  // While the Mac is locked no picture is taken.
  const locked = status.state === "locked";
  // Nor of a window that is put away.
  const away = status.away !== null;
  const coming = !!behind && !locked && !away && !hidden;
  const ago = seen && agoShort(now - seen.at);
  const caption = seen && (status.state === "working" && behind === seen.app ? t.window(seen.app, ago!) : t.seen(seen.app, ago!));
  // The live words come from the picture on screen: the status may already name another window.
  const [drawn, setDrawn] = useState<string | null | undefined>();
  const live = drawn ? t.window(drawn, t.now) : drawn === null ? t.live : null;
  const line = status.canWatch ? live : caption;
  // Kept as it was pressed: the next status read may name a newer picture.
  const [viewed, setViewed] = useState<LightboxImage | null>(null);
  // Watched from elsewhere the live line stands ready, but at rest nothing comes over it.
  const large = seen || coming || (status.canWatch && (status.state !== "ready" || drawn !== undefined));
  return (
    <figure className="flex min-w-0 flex-col gap-1">
      {/* A whole screen's height only once there is something to show or on its way; an empty one reads as broken. */}
      <div className={`flex w-full items-center justify-center overflow-hidden rounded-lg bg-muted ${large ? "aspect-[16/10] max-h-[70vh]" : "h-40"}`}>
        {status.canWatch ? <LivePicture empty={coming ? t.first : away ? t.here : t.nothing} onDrawn={setDrawn} />
          : seen ? (
            <PictureButton name={caption!} onOpen={() => setViewed(seenPicture(`${SEEN_URL}?at=${seen.at}`, caption!))} pinned className="size-full">
              <img src={`${SEEN_URL}?at=${seen.at}`} alt={caption!} onError={() => setBroken(seen.at)} className="size-full object-contain" />
            </PictureButton>
          )
          : <p className="px-3 text-center text-sm text-muted-foreground">{hidden ? privacyHidden() : coming ? t.first : status.user && !locked && !away ? t.front : t.here}</p>}
      </div>
      {viewed && !hidden && <Lightbox images={[viewed]} start={0} onClose={() => setViewed(null)} />}
      {/* The line is there without a caption too, so it takes no new space later. */}
      <figcaption className="h-4 truncate text-xs text-muted-foreground" title={line ?? undefined}>{line}</figcaption>
    </figure>
  );
}
