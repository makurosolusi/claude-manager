import { useEffect, useState } from "react";
import { SkeletonBar } from "@/components/ui/skeleton.tsx";
import { getSession, loadSession } from "@/lib/api.write.ts";
import { fmtClockSeconds } from "@/lib/format.ts";

/** Where a thumbnail is served (src/server/browser.history.api.ts). */
export const thumbUrl = (session: string, name: string) => `/api/browser/history/${encodeURIComponent(session)}/thumbs/${encodeURIComponent(name)}`;

/** HH:MM:SS of an epoch ms in the viewer's zone. */
export const clock = (ts: number) => fmtClockSeconds(new Date(ts));

/** The blob link of a thumbnail (null until it is fetched, or when it cannot be). The route needs the dashboard token, which an <img> cannot send; the link is freed on unmount. */
export function useThumbSrc(url: string): string | null {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let made: string | null = null;
    let live = true;
    void (async () => {
      const token = (getSession() ?? (await loadSession())).token;
      const res = await fetch(url, { headers: token ? { "X-CM-Token": token } : {} });
      if (!res.ok || !live) return;
      made = URL.createObjectURL(await res.blob());
      setSrc(made);
    })().catch(() => { /* no picture: the grey box stays, the row still reads */ });
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [url]);
  return src;
}

/** A thumbnail; until it arrives, or when it cannot be fetched, a grey box stands in. It sits inside a button that opens the lightbox, so it is a plain picture, not a link to the raw file. */
export function Thumb({ url, alt }: { url: string; alt: string }) {
  const src = useThumbSrc(url);
  return src
    ? <img src={src} alt={alt} className="h-14 w-24 shrink-0 rounded bg-muted object-cover object-top" />
    : <SkeletonBar className="h-14 w-24 shrink-0" />;
}
