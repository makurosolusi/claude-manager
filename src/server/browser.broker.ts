import { hostPath } from "../browser/browser.audit.ts";
import { ACTING_STALE_MS } from "../browser/browser.control.ts";
import type { BrowserDeps } from "../browser/browser.deps.ts";
import { readSession } from "../browser/browser.registry.ts";
import type { TerminalInput } from "../config/config.managers.ts";
import { browserApiDeps } from "./browser.api.ts";
import { createControlHub } from "./browser.control.hub.ts";
import { handleBrowserFrame } from "./browser.dispatch.ts";
import { createNav } from "./browser.nav.ts";
import { openUpstream, type StreamTab, type Upstream, type UpstreamFrame } from "./browser.frames.ts";
import { toUpstream } from "./browser.input.ts";
import { Pacer, STAGE_FPS, THUMB_INTERVAL_MS, upstreamFps, type Latest, type ViewMode } from "./browser.pacing.ts";
import { configTerminalInput, inputRefusal, type TermWs } from "./managers.term.ts";
import type { ClientFrame, ServerFrame } from "./managers.types.ts";

// Browser frames on /api/managers/ws (decision 8, amendments 1-3; v2 plan wave 1): bsub/bunsub fan one ack-paced
// upstream per watched session out to its viewers, each paced on its own (`back` acks, browser.pacing.ts); bstate
// tells them the page's url, tabs and stream state; binput needs input rights and the owner in control. Control,
// bevent and the reap tick live in browser.control.hub.ts. Frames for a backed-up socket are dropped, the shared
// socket is never closed from here.

export { HAND_BACK_MS, REAP_INTERVAL_MS, SESSION_SCAN_MS } from "./browser.control.hub.ts";
const STATUS = { badRequest: 400, forbidden: 403, notFound: 404, conflict: 409, tooMany: 429, badGateway: 502 } as const;
const MODES: readonly string[] = ["thumb", "stage"];
const LOOPBACK = "loopback";

export interface BrokerOptions {
  deps?: () => BrowserDeps;
  reapMs?: number;
  scanMs?: number;
  handBackMs?: number;
  thumbMs?: number;
  /** A viewer's ack timeout (tests). */
  ackMs?: number;
  /** The navigation timeout (tests). */
  navMs?: number;
  terminalInput?: () => TerminalInput;
}

type StreamState = "connecting" | "live" | "ended";
interface PageState {
  url: string;
  tabs: StreamTab[];
  stream: StreamState;
  loading: boolean;
}

interface Feed {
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
}

type Send = (ws: TermWs, frame: ServerFrame) => void;

/** How often a viewer of a session still being opened checks whether the open is done. */
const OPEN_POLL_MS = 100;

/** True while the session's own open runs (browser.session.ts keeps `acting` set through its launch and `stream disable`); a crashed open counts as done after ACTING_STALE_MS. */
function opening(id: string): boolean {
  const r = readSession(id);
  if (!r) throw new Error(`browser session ${id} was closed`);
  return r.lastAction === "open" && !!r.acting && Date.now() - r.acting < ACTING_STALE_MS;
}

/** Resolves once the session's own open is done; throws if the session went away meanwhile. */
async function opened(id: string): Promise<void> {
  while (opening(id)) await Bun.sleep(OPEN_POLL_MS);
}

/** The browser side of the hub. `sockets` = every connected socket (bevent goes to each one past hello). */
export function createBroker(send: Send, readOnly: boolean, sockets: Iterable<TermWs>, opts: BrokerOptions = {}) {
  const o = {
    deps: opts.deps ?? browserApiDeps.deps,
    thumbMs: opts.thumbMs ?? THUMB_INTERVAL_MS,
    terminalInput: opts.terminalInput ?? configTerminalInput,
  };
  const feeds = new Map<string, Feed>();
  const refuse = (ws: TermWs, id: string, status: number, error: string) => send(ws, { type: "berror", id, error, status });
  const canDrive = (ws: TermWs) => inputRefusal(readOnly, ws.data.by, o.terminalInput) === null;
  const hub = createControlHub(send, sockets, {
    deps: o.deps,
    readOnly,
    terminalInput: o.terminalInput,
    handBackMs: opts.handBackMs,
    reapMs: opts.reapMs,
    scanMs: opts.scanMs,
    feeds: () => [...feeds].map(([id, f]) => ({ id, viewers: f.viewers.size })),
    gone,
    present: (id) => [...(feeds.get(id)?.viewers.keys() ?? [])].some(canDrive),
  });

  function feedOf(id: string, url: string): Feed {
    let f = feeds.get(id);
    const state: PageState = { url, tabs: [], stream: "connecting", loading: false };
    if (!f) feeds.set(id, (f = { viewers: new Map(), upstream: null, last: null, seq: 0, fps: 0, state, chain: Promise.resolve(), dropped: 0 }));
    return f;
  }

  /** The page state for one socket: full URLs only where it may drive the page, else host and path. */
  function sendState(ws: TermWs, id: string, s: PageState) {
    const full = canDrive(ws);
    const url = (u: string) => (full ? u : hostPath(u));
    send(ws, { type: "bstate", id, url: url(s.url), tabs: s.tabs.map((t) => ({ ...t, url: url(t.url) })), stream: s.stream, loading: s.loading });
  }

  function setState(id: string, feed: Feed, patch: Partial<PageState>) {
    const next = { ...feed.state, ...patch };
    if (JSON.stringify(next) === JSON.stringify(feed.state)) return;
    feed.state = next;
    for (const ws of feed.viewers.keys()) sendState(ws, id, next);
  }

  function onFrame(id: string, feed: Feed, f: UpstreamFrame) {
    const seq = ++feed.seq;
    feed.last = { seq, json: JSON.stringify({ type: "bframe", id, seq, data: f.data, w: f.w, h: f.h }) };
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
      refuse(ws, id, status, error);
    }
    feed.viewers.clear();
    feed.last = null;
  }

  /** Brings the upstream in line with the viewers: open for the first, stop (stream disable) after the last. */
  async function reconcile(id: string, feed: Feed) {
    for (;;) {
      if (feed.viewers.size > 0 && !feed.upstream) {
        setState(id, feed, { stream: "connecting" });
        // While the session's own open runs, its `stream disable` may land after our enable (acceptance bug A): a
        // failure or an end then is not final; wait for the open to finish and connect again (enable is idempotent).
        const early = opening(id);
        const fps = upstreamFps(feed.viewers.values());
        let up: Upstream;
        try {
          up = await openUpstream(id, o.deps().run, {
            frame: (f) => feed.upstream === up && onFrame(id, feed, f),
            state: (s) => feed.upstream === up && setState(id, feed, s),
            ended: (why) => {
              if (feed.upstream !== up) return;
              feed.upstream = null;
              if (early) return void sync(id, feed);
              endViews(id, feed, STATUS.badGateway, `live view ended: ${why}`);
            },
          }, { maxFps: fps });
        } catch (err) {
          if (!early) throw err;
          await opened(id);
          continue;
        }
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
        endViews(id, feed, STATUS.badGateway, `live view of ${id} failed: ${err.message}`);
      });
    return feed.chain;
  }

  function join(ws: TermWs, id: string, mode: unknown, maxFps: unknown) {
    const m = (mode ?? "thumb") as ViewMode;
    if (!MODES.includes(m)) return refuse(ws, id, STATUS.badRequest, 'bsub: mode must be "thumb" or "stage"');
    if (maxFps !== undefined && !(Number.isInteger(maxFps) && (maxFps as number) >= 1 && (maxFps as number) <= STAGE_FPS)) return refuse(ws, id, STATUS.badRequest, `bsub: maxFps must be an integer 1-${STAGE_FPS}`);
    const rec = readSession(id);
    if (!rec) return refuse(ws, id, STATUS.notFound, `no browser session ${id}`);
    // One stage per socket: a new stage turns this socket's other one into a thumb (amendment 12).
    for (const [other, f] of feeds) {
      const old = f.viewers.get(ws);
      if (m !== "stage" || other === id || !old) continue;
      old.mode = "thumb";
      retune(f);
    }
    const feed = feedOf(id, rec.url);
    let v = feed.viewers.get(ws);
    if (!v) feed.viewers.set(ws, (v = new Pacer(ws, m, null, { remote: ws.data.by !== LOOPBACK, thumbMs: o.thumbMs, ackMs: opts.ackMs, latest: () => feed.last, onDrop: () => feed.dropped++ })));
    [v.mode, v.maxFps] = [m, (maxFps as number | undefined) ?? null];
    sendState(ws, id, feed.state);
    v.offer();
    retune(feed);
    return sync(id, feed);
  }

  function leave(ws: TermWs, id: string) {
    const feed = feeds.get(id);
    const v = feed?.viewers.get(ws);
    if (!feed || !v) return;
    v.stop();
    feed.viewers.delete(ws);
    retune(feed);
    return sync(id, feed);
  }

  function ack(ws: TermWs, id: string, seq: unknown) {
    if (!Number.isInteger(seq)) return refuse(ws, id, STATUS.badRequest, "back: seq must be an integer");
    feeds.get(id)?.viewers.get(ws)?.ack(seq as number); // a late ack after bunsub is fine
  }

  /** Null when this socket may drive the session (input rights, owner in control), else the refusal for binput and bnav. */
  function gate(ws: TermWs, id: string): { status: number; error: string } | null {
    const why = inputRefusal(readOnly, ws.data.by, o.terminalInput);
    if (why) return { status: STATUS.forbidden, error: why };
    const rec = readSession(id);
    if (!rec) return { status: STATUS.notFound, error: `no browser session ${id}` };
    if (rec.control !== "owner") return { status: STATUS.conflict, error: `the agent has control of ${id}; take over first` };
    return null;
  }

  const nav = createNav({
    send,
    run: () => o.deps().run,
    gate,
    setLoading: (id, loading) => {
      const feed = feeds.get(id);
      if (feed) setState(id, feed, { loading });
    },
    timeoutMs: opts.navMs,
  });

  function input(ws: TermWs, id: string, event: unknown) {
    const denied = gate(ws, id);
    if (denied) return refuse(ws, id, denied.status, denied.error);
    const up = feeds.get(id)?.upstream;
    if (!up) return refuse(ws, id, STATUS.conflict, `no live view of ${id}; subscribe first`);
    const msgs = toUpstream(event);
    if (typeof msgs === "string") return refuse(ws, id, STATUS.badRequest, msgs);
    if (!up.send(msgs)) refuse(ws, id, STATUS.tooMany, `the browser ${id} is not keeping up; input dropped`);
  }

  /** The session's file is gone: its viewers get one berror, and the feed goes once its upstream stopped. */
  function gone(id: string) {
    const feed = feeds.get(id);
    if (!feed) return;
    endViews(id, feed, STATUS.notFound, `browser session ${id} was closed`);
    void sync(id, feed).then(() => feeds.get(id) === feed && !feed.viewers.size && !feed.upstream && feeds.delete(id));
  }

  const actions = { refuse, join, leave, ack, input, nav, control: hub.control };

  return {
    /** One frame from a socket past hello: true when it was a browser frame (handled here), false to let the hub go on. */
    handle: (ws: TermWs, frame: ClientFrame) => handleBrowserFrame(actions, ws, frame),
    /** A socket closed: its views end, and if it was the owner's last, the hand-back countdown starts. */
    leaveAll(ws: TermWs) {
      for (const id of [...feeds.keys()]) void leave(ws, id);
      hub.leaveAll(ws);
    },
    /** Sends bevent now if the list changed (tests, and after a write elsewhere in this process). */
    push: hub.scan,
    /** Live upstreams and frames dropped for backed-up sockets, per session. */
    stats: () => [...feeds].map(([id, f]) => ({ id, viewers: f.viewers.size, upstream: !!f.upstream, dropped: f.dropped })),
    /** Waits until every session's upstream opens and stops have run (tests). */
    settled: () => Promise.all([...feeds.values()].map((f) => f.chain)).then(() => undefined),
    stop() {
      hub.stop();
      for (const [id, feed] of feeds) {
        for (const v of feed.viewers.values()) v.stop();
        feed.viewers.clear();
        void sync(id, feed);
      }
    },
  };
}

export type Broker = ReturnType<typeof createBroker>;
