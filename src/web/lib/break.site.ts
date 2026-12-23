// Short videos (docs/break.md): the sites, and the one picked last. The video plays in the right-hand panel (video.widget.ts).

export const SITES = {
  youtube: { name: "YouTube Shorts", url: "https://www.youtube.com/shorts" },
  tiktok: { name: "TikTok", url: "https://www.tiktok.com/foryou" },
  instagram: { name: "Instagram", url: "https://www.instagram.com/reels/" },
  facebook: { name: "Facebook", url: "https://www.facebook.com/reel/" },
} as const;
export type BreakSite = keyof typeof SITES;

const LAST_KEY = "cm-break-last";

/** Remembers the site for the next click. */
export function rememberBreak(site: BreakSite): void {
  try {
    localStorage.setItem(LAST_KEY, JSON.stringify({ site }));
  } catch (err) {
    console.warn(`video: cannot save ${LAST_KEY}: ${(err as Error).message}`);
  }
}

const isSite = (v: unknown): v is BreakSite => typeof v === "string" && Object.hasOwn(SITES, v);

/** The site picked last time, or null before the first pick. Older saves carry a `mode` beside the site; it is ignored. */
export function lastBreak(): BreakSite | null {
  try {
    const v = JSON.parse(localStorage.getItem(LAST_KEY) ?? "null") as { site?: unknown } | null;
    return isSite(v?.site) ? v.site : null;
  } catch (err) {
    console.warn(`video: cannot read ${LAST_KEY}: ${(err as Error).message}`);
    return null;
  }
}
