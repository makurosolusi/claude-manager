import { hostPath } from "../browser/browser.audit.ts";
import type { BrowserDeps } from "../browser/browser.deps.ts";
import { readSession, updateSession, type StoredSession } from "../browser/browser.registry.ts";
import { RUNNER_TIMEOUT_MS } from "../browser/browser.runner.ts";
import { isSeenId } from "../browser/browser.seen.ts";
import { BLANK_URL } from "../browser/browser.session.ts";
import { VIDEO_PROFILE } from "../browser/browser.types.ts";
import { DESKTOP_ID } from "../desktop/desktop.types.ts";
import type { DesktopSource } from "./desktop.stream.ts";
import { openUpstream, type StreamTab, type Upstream, type UpstreamFrame } from "./browser.frames.ts";
import { upstreamFps, type Latest, type Pacer } from "./browser.pacing.ts";
import type { TermWs } from "./managers.term.ts";
import type { ServerFrame } from "./managers.types.ts";

// The per-session feed of the browser broker: one ack-paced upstream per watched session, its page state (bstate) and
// the open/stop lifecycle that follows the viewers. The broker (browser.broker.ts) owns the frames from the sockets.

const BAD_GATEWAY = 502;

type StreamState = "connecting" | "live" | "ended";
export interface PageState {
  url: string;
  tabs: StreamTab[];
  stream: StreamState;
  loading: boolean;
}

export interface Feed {
  viewers: Map<TermWs, Pacer>;
  upstream: Upstream | null;
  /** The newest frame, for a viewer who joins or acks later. */
  last: Latest | null;
  /** The broker's own frame counter: it keeps rising across stream reconnects. */
  seq: number;
  /** The upstream rate last asked for. */
  fps: number;
  state: PageState;
  /** Upstream opens and stops of this session, one at a time. */
  chain: Promise<void>;
  dropped: number;
  /** The pending write of the stream's URL and title to the saved session (debounced). */
  saveTimer: ReturnType<typeof setTimeout> | null;
}

/** How long the stream's page must hold before it is written to the session file. */
export const PAGE_SAVE_MS = 300;

const activeTitle = (s: PageState): string | undefined => s.tabs.find((t) => t.active)?.title;

/** The saved form of a stream URL: host+path for web pages, about:blank as is, nothing for other schemes or none. */
function savedUrl(url: string): string | null {
  if (url === BLANK_URL) return BLANK_URL;
  return /^https?:\/\//i.test(url) ? hostPath(url) : null;
}

/** Writes the stream's URL and active-tab title into the session file when they differ from what it holds. */
export function savePage(id: string, s: PageState): void {
  const url = savedUrl(s.url);
  const title = activeTitle(s);
  const rec = readSession(id);
  if (!rec || rec.profile === VIDEO_PROFILE || ((!url || url === rec.url) && (title === undefined || title === rec.title))) return;
  updateSession(id, (r) => {
    if (url) r.url = url;
    if (title !== undefined) r.title = title;
  });
}

/** How often a viewer of a session still being opened checks whether the open is done. */
const OPEN_POLL_MS = 100;

/** Longest an open can take: the runner's limit for each agent-browser call it makes (launch, dashboard check, stream disable, status). */
export const OPEN_WAIT_MS = 4 * RUNNER_TIMEOUT_MS;

/**
 * True while the session's own open runs: openSession writes one time to `createdAt` and `acting` and clears `acting`
 * when done (a later verb stamps its own time). A crashed open counts as done after OPEN_WAIT_MS.
 */
export const inFirstOpen = (r: StoredSession, now: number): boolean => r.lastAction === "open" && r.acting === r.createdAt && now - r.createdAt < OPEN_WAIT_MS;

function opening(id: string): boolean {
  if (isSeenId(id) || id === DESKTOP_ID) return false; // a detected browser and the Mac's picture have no session file and no open of ours
  const r = readSession(id);
  if (!r) throw new Error(`browser session ${id} was closed`);
  return inFirstOpen(r, Date.now());
}

/** Waits while the session's own open runs; returns early once nobody watches or the session is gone. */
async function opened(id: string, feed: Feed): Promise<void> {
  while (feed.viewers.size && readSession(id) && opening(id)) await Bun.sleep(OPEN_POLL_MS);
}

export interface UpstreamHooks {
  send: (ws: TermWs, frame: ServerFrame) => void;
  refuse: (ws: TermWs, id: string, status: number, error: string) => void;
  canDrive: (ws: TermWs) => boolean;
  deps: () => BrowserDeps;
  desktop: DesktopSource;
}

/** The feeds of a broker, keyed by session id, with the state and upstream handling that goes with them. */
export function createUpstreams(h: UpstreamHooks) {
  const feeds = new Map<string, Feed>();

  function feedOf(id: string, url: string): Feed {
    let f = feeds.get(id);
    const state: PageState = { url, tabs: [], stream: "connecting", loading: false };
    if (!f) feeds.set(id, (f = { viewers: new Map(), upstream: null, last: null, seq: 0, fps: 0, state, chain: Promise.resolve(), dropped: 0, saveTimer: null }));
    return f;
  }

  /** The page state for one socket: full URLs only where it may drive the page, else host and path. */
  function sendState(ws: TermWs, id: string, s: PageState) {
    const full = h.canDrive(ws);
    const url = (u: string) => (full ? u : hostPath(u));
    h.send(ws, { type: "bstate", id, url: url(s.url), tabs: s.tabs.map((t) => ({ ...t, url: url(t.url) })), stream: s.stream, loading: s.loading });
  }

  function setState(id: string, feed: Feed, patch: Partial<PageState>) {
    const next = { ...feed.state, ...patch };
    if (JSON.stringify(next) === JSON.stringify(feed.state)) return;
    const moved = next.url !== feed.state.url || activeTitle(next) !== activeTitle(feed.state);
    feed.state = next;
    for (const ws of feed.viewers.keys()) sendState(ws, id, next);
    if (moved) saveSoon(id, feed);
  }

  /** Writes the stream's page to the saved session once it settles (redirects come in bursts). */
  function saveSoon(id: string, feed: Feed) {
    if (feed.saveTimer) clearTimeout(feed.saveTimer);
    feed.saveTimer = setTimeout(() => {
      feed.saveTimer = null;
      try {
        savePage(id, feed.state);
      } catch (err) {
        console.warn(`dashboard: saving the live page of browser session ${id} failed: ${(err as Error).message}`);
      }
    }, PAGE_SAVE_MS);
  }

  function onFrame(id: string, feed: Feed, f: UpstreamFrame) {
    const seq = ++feed.seq;
    // A browser's frame has no `app`, and JSON leaves out what is undefined.
    feed.last = { seq, json: JSON.stringify({ type: "bframe", id, seq, data: f.data, w: f.w, h: f.h, app: f.app }) };
    for (const v of feed.viewers.values()) v.offer();
    if (f.seq !== null) feed.upstream?.ack(f.seq); // passed on: the stream may send the next one
  }

  /** Asks the upstream for the rate its viewers need now (a stage watching or only thumbs). */
  function retune(feed: Feed) {
    const fps = upstreamFps(feed.viewers.values());
    if (!feed.upstream || fps === feed.fps) return;
    feed.fps = fps;
    feed.upstream.setFps(fps);
  }

  /** Ends every view of a session with one berror (stream failed or session gone); the page subscribes again if it wants. */
  function endViews(id: string, feed: Feed, status: number, error: string) {
    setState(id, feed, { stream: "ended" });
    for (const [ws, v] of feed.viewers) {
      v.stop();
      h.refuse(ws, id, status, error);
    }
    feed.viewers.clear();
    feed.last = null;
  }

  /** Brings the upstream in line with the viewers: open for the first, stop (stream disable) after the last. */
  async function reconcile(id: string, feed: Feed) {
    for (;;) {
      if (feed.viewers.size > 0 && !feed.upstream) {
        setState(id, feed, { stream: "connecting" });
        // While the session's own open runs, leave its stream alone: the open turns it off, which would end our view,
        // and our commands would run against its launch. Then look again: the viewers or the session may be gone.
        if (opening(id)) {
          await opened(id, feed);
          continue;
        }
        const fps = upstreamFps(feed.viewers.values());
        const up: Upstream = await openUpstream(id, h.deps().run, {
          frame: (f) => feed.upstream === up && onFrame(id, feed, f),
          state: (s) => feed.upstream === up && setState(id, feed, s),
          ended: (why) => {
            if (feed.upstream !== up) return;
            feed.upstream = null;
            endViews(id, feed, BAD_GATEWAY, `live view ended: ${why}`);
          },
        }, { maxFps: fps, desktop: h.desktop });
        [feed.upstream, feed.fps] = [up, fps];
        setState(id, feed, { stream: "live" });
        retune(feed);
      } else if (feed.viewers.size === 0 && feed.upstream) {
        const up = feed.upstream;
        [feed.upstream, feed.last] = [null, null];
        await up.stop();
      } else return;
    }
  }

  function sync(id: string, feed: Feed) {
    feed.chain = feed.chain
      .then(() => reconcile(id, feed))
      .catch((err: Error) => {
        console.warn(`dashboard: browser live view of ${id}: ${err.message}`);
        endViews(id, feed, BAD_GATEWAY, `live view of ${id} failed: ${err.message}`);
      });
    return feed.chain;
  }

  return { feeds, feedOf, sendState, setState, retune, endViews, sync };
}
