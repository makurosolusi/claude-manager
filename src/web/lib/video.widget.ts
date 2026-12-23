// The video that plays in the right-hand panel (docs/break.md): one browser session kept by the server, drawn by
// components/video.widget.tsx. This store is what the header button, the panel and the widget share.
import { useSyncExternalStore } from "react";
import { getSession, loadSession } from "@/lib/api.write.ts";
import type { BreakSite } from "@/lib/break.window.ts";
import { call, whyOf } from "@/lib/managers.client.ts";

const VIDEO = "/api/browser/video";

export type VideoAct = "pause" | "play" | "next" | "prev";
export interface VideoState {
  /** The running session; null while it opens or when none runs. */
  id: string | null;
  /** The site of the widget; null: there is no widget. */
  site: BreakSite | null;
  loading: boolean;
  /** Paused and no picture asked for. */
  hidden: boolean;
  /** The last step that failed; `retry` does it again. */
  fail: { why: string; retry: () => void } | null;
  /** The owner just asked to see it: the panel brings the widget into view once. */
  asked: boolean;
}

const NONE: VideoState = { id: null, site: null, loading: false, hidden: false, fail: null, asked: false };
let state = NONE;
/** Counts opens and closes, so a slow answer never overwrites a newer choice. */
let turn = 0;
const listeners = new Set<() => void>();
const panels = new Set<() => void>();

const set = (next: Partial<VideoState>) => {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => { listeners.add(l); return () => void listeners.delete(l); };
export const videoState = (): VideoState => state;
export const useVideo = (): VideoState => useSyncExternalStore(subscribe, videoState, () => NONE);

/** A right-hand panel is on the page; `show` runs when the owner asks for the video, so it can open itself. */
export function onVideoShow(show: () => void): () => void {
  panels.add(show);
  return () => void panels.delete(show);
}
export const hasVideoPanel = () => panels.size > 0;
export const videoSeen = () => { if (state.asked) set({ asked: false }); };

const failed = (what: string, e: unknown, retry: () => void) => {
  console.warn(`video: ${what} failed: ${whyOf(e)}`);
  return { why: whyOf(e), retry };
};

/** Starts the video, or switches the running one to `site`, and asks the panel to show it. */
export async function openVideo(site: BreakSite): Promise<void> {
  const mine = ++turn;
  set({ site, loading: true, hidden: false, fail: null, asked: true });
  panels.forEach((show) => show());
  try {
    const video = await call<{ id: string; site: BreakSite }>("POST", VIDEO, { site });
    if (mine === turn) set({ id: video.id, site: video.site, loading: false });
  } catch (e) {
    if (mine === turn) set({ loading: false, fail: failed(`opening ${site}`, e, () => void openVideo(site)) });
  }
}

/** The running video. A guarded GET: it needs the token, which `call` sends on writes only. A 403 about the token retries once. */
async function readVideo(): Promise<{ id: string; site: BreakSite } | null> {
  for (let again = false; ; again = true) {
    const { token } = again ? await loadSession() : (getSession() ?? (await loadSession()));
    const res = await fetch(VIDEO, { cache: "no-store", headers: token ? { "X-CM-Token": token } : {} });
    if (res.ok) return (await res.json()) as { id: string; site: BreakSite } | null;
    const why = ((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? res.statusText;
    if (again || res.status !== 403 || !/token/i.test(why)) throw new Error(`GET ${VIDEO} failed (${res.status}): ${why}`);
  }
}

/** After a page reload: picks up the video that still runs. It opens nothing. */
export async function findVideo(): Promise<void> {
  if (state.site) return;
  const mine = turn;
  try {
    const video = await readVideo();
    if (video?.id && mine === turn) set({ id: video.id, site: video.site });
  } catch (e) {
    // Nothing is on screen to repair: the Video button starts or reuses the session.
    console.warn(`video: looking for a running video failed: ${whyOf(e)}`);
  }
}

export async function actVideo(act: VideoAct): Promise<void> {
  if (!state.id) return;
  set({ fail: null });
  try {
    await call("POST", `${VIDEO}/act`, { act });
  } catch (e) {
    set({ fail: failed(act, e, () => void actVideo(act)) });
  }
}

/** Hidden: the video pauses and its picture is not asked for. */
export async function hideVideo(hidden: boolean): Promise<void> {
  if (!state.id || state.hidden === hidden) return;
  set({ hidden });
  await actVideo(hidden ? "pause" : "play");
}

export async function closeVideo(): Promise<void> {
  const { id } = state;
  const mine = ++turn;
  if (id) {
    try {
      await call("DELETE", `/api/browser/sessions/${encodeURIComponent(id)}`);
    } catch (e) {
      set({ fail: failed(`closing session ${id}`, e, () => void closeVideo()) });
      return;
    }
  }
  if (mine === turn) set(NONE);
}

/** The session ended on its own (not by Close): the widget says so and can start it again. */
export function videoEnded(id: string): void {
  const { site } = state;
  if (state.id !== id || !site) return;
  turn++;
  set({ id: null, loading: false, fail: { why: `session ${id} ended`, retry: () => void openVideo(site) } });
}

/** Tests start from nothing. */
export const resetVideo = () => { turn++; panels.clear(); set(NONE); };
