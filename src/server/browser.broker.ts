import { clearNeedsYou } from "../browser/browser.attention.ts";
import { setControl } from "../browser/browser.control.ts";
import type { BrowserDeps } from "../browser/browser.deps.ts";
import { reap } from "../browser/browser.reap.ts";
import { isSessionId, readSession, readSessions } from "../browser/browser.registry.ts";
import type { TerminalInput } from "../config/config.managers.ts";
import { browserApiDeps, sessionView } from "./browser.api.ts";
import { deliver, openUpstream, stopViewer, THUMB_INTERVAL_MS, toUpstream, type Upstream, type Viewer, type ViewMode } from "./browser.frames.ts";
import { configTerminalInput, inputRefusal, type TermWs } from "./managers.term.ts";
import { BROWSER_FRAMES, type BrowserFrame, type ClientFrame, type ServerFrame } from "./managers.types.ts";

// Browser frames on /api/managers/ws (decision 8, amendments 1-3): bsub/bunsub fan one upstream stream per watched
// session out to its viewers; binput/bcontrol need input rights and, for input, the owner in control; bevent pushes
// the session list when it changes; a 60 s tick runs the reaper. Frames for a backed-up socket are dropped, the shared
// socket is never closed from here.

/** How often the dashboard reaps idle and dead sessions. */
export const REAP_INTERVAL_MS = 60_000;
/** How often the session files are read for changes to push (CLI agents write them from other processes). */
export const SESSION_SCAN_MS = 1000;
/** With the owner in control and no tab of theirs left, control goes back to the agent after this. */
export const HAND_BACK_MS = 30_000;
const DASHBOARD = "dashboard";
const STATUS = { badRequest: 400, forbidden: 403, notFound: 404, conflict: 409, tooMany: 429, internal: 500, badGateway: 502 } as const;
const MODES: readonly string[] = ["thumb", "stage"];

export interface BrokerOptions {
  deps?: () => BrowserDeps;
  reapMs?: number;
  scanMs?: number;
  handBackMs?: number;
  thumbMs?: number;
  terminalInput?: () => TerminalInput;
}

interface Feed {
  viewers: Map<TermWs, Viewer>;
  upstream: Upstream | null;
  /** The newest bframe JSON, for a viewer who joins later. */
  last: string | null;
  /** Upstream opens and stops of this session, one at a time. */
  chain: Promise<void>;
  dropped: number;
}

type Send = (ws: TermWs, frame: ServerFrame) => void;

/** The browser side of the hub. `sockets` = every connected socket (bevent goes to each one past hello). */
export function createBroker(send: Send, readOnly: boolean, sockets: Iterable<TermWs>, opts: BrokerOptions = {}) {
  const o = {
    deps: opts.deps ?? browserApiDeps.deps,
    handBackMs: opts.handBackMs ?? HAND_BACK_MS,
    thumbMs: opts.thumbMs ?? THUMB_INTERVAL_MS,
    terminalInput: opts.terminalInput ?? configTerminalInput,
  };
  const feeds = new Map<string, Feed>();
  /** Sockets that took control, per session: when the last one goes, the hand-back countdown starts. */
  const owners = new Map<string, Set<TermWs>>();
  const handBacks = new Map<string, { at: number; timer: ReturnType<typeof setTimeout> }>();
  let lastList: string | null = null;
  let reaping = false;
  const refuse = (ws: TermWs, id: string, status: number, error: string) => send(ws, { type: "berror", id, error, status });

  function feedOf(id: string): Feed {
    let f = feeds.get(id);
    if (!f) feeds.set(id, (f = { viewers: new Map(), upstream: null, last: null, chain: Promise.resolve(), dropped: 0 }));
    return f;
  }

  function onFrame(feed: Feed, json: string) {
    feed.last = json;
    const now = Date.now();
    for (const [ws, v] of feed.viewers) deliver(ws, v, () => feed.last, { now, thumbMs: o.thumbMs, onDrop: () => feed.dropped++ });
  }

  /** Ends every view of a session with one berror (stream failed or session gone); the page subscribes again if it wants. */
  function endViews(id: string, feed: Feed, status: number, error: string) {
    for (const [ws, v] of feed.viewers) {
      stopViewer(v);
      refuse(ws, id, status, error);
    }
    feed.viewers.clear();
    feed.last = null;
  }

  /** Brings the upstream in line with the viewers: open for the first, stop (stream disable) after the last. */
  async function reconcile(id: string, feed: Feed) {
    for (;;) {
      if (feed.viewers.size > 0 && !feed.upstream) {
        const up = await openUpstream(id, o.deps().run, {
          frame: (json) => feed.upstream === up && onFrame(feed, json),
          ended: (why) => {
            if (feed.upstream !== up) return;
            feed.upstream = null;
            endViews(id, feed, STATUS.badGateway, `live view ended: ${why}`);
          },
        });
        feed.upstream = up;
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

  function join(ws: TermWs, id: string, mode: unknown) {
    const m = (mode ?? "thumb") as ViewMode;
    if (!MODES.includes(m)) return refuse(ws, id, STATUS.badRequest, 'bsub: mode must be "thumb" or "stage"');
    if (!readSession(id)) return refuse(ws, id, STATUS.notFound, `no browser session ${id}`);
    // One stage per socket: a new stage turns this socket's other one into a thumb (amendment 12, no other rates).
    if (m === "stage") for (const [other, f] of feeds) if (other !== id) { const v = f.viewers.get(ws); if (v) v.mode = "thumb"; }
    const feed = feedOf(id);
    const v = feed.viewers.get(ws) ?? { mode: m, last: 0, timer: null };
    v.mode = m;
    feed.viewers.set(ws, v);
    if (feed.last) deliver(ws, v, () => feed.last, { now: Date.now(), thumbMs: 0, onDrop: () => feed.dropped++ });
    return sync(id, feed);
  }

  function leave(ws: TermWs, id: string) {
    const feed = feeds.get(id);
    const v = feed?.viewers.get(ws);
    if (!feed || !v) return;
    stopViewer(v);
    feed.viewers.delete(ws);
    return sync(id, feed);
  }

  function input(ws: TermWs, id: string, event: unknown) {
    const why = inputRefusal(readOnly, ws.data.by, o.terminalInput);
    if (why) return refuse(ws, id, STATUS.forbidden, why);
    const rec = readSession(id);
    if (!rec) return refuse(ws, id, STATUS.notFound, `no browser session ${id}`);
    if (rec.control !== "owner") return refuse(ws, id, STATUS.conflict, `the agent has control of ${id}; take over first`);
    const up = feeds.get(id)?.upstream;
    if (!up) return refuse(ws, id, STATUS.conflict, `no live view of ${id}; subscribe first`);
    const msgs = toUpstream(event);
    if (typeof msgs === "string") return refuse(ws, id, STATUS.badRequest, msgs);
    if (!up.send(msgs)) refuse(ws, id, STATUS.tooMany, `the browser ${id} is not keeping up; input dropped`);
  }

  function cancelHandBack(id: string) {
    const h = handBacks.get(id);
    if (h) clearTimeout(h.timer);
    handBacks.delete(id);
  }

  /** Starts the 30 s countdown back to the agent; bevent carries its end (`handBackAt`) for the tile. */
  function startHandBack(id: string) {
    if (handBacks.has(id) || readOnly) return;
    const timer = setTimeout(() => {
      handBacks.delete(id);
      if (owners.get(id)?.size) return;
      setControl(id, "agent", `${DASHBOARD}:auto`)
        .then((rec) => rec && clearNeedsYou(id))
        .catch((err: Error) => console.warn(`dashboard: hand ${id} back to the agent: ${err.message}`))
        .finally(push);
    }, o.handBackMs);
    handBacks.set(id, { at: Date.now() + o.handBackMs, timer });
  }

  async function control(ws: TermWs, id: string, take: unknown) {
    const why = inputRefusal(readOnly, ws.data.by, o.terminalInput);
    if (why) return refuse(ws, id, STATUS.forbidden, why);
    if (typeof take !== "boolean") return refuse(ws, id, STATUS.badRequest, "bcontrol: take must be a boolean");
    try {
      const rec = await setControl(id, take ? "owner" : "agent", `${DASHBOARD}:${ws.data.by}`);
      if (!rec) return refuse(ws, id, STATUS.notFound, `no browser session ${id}`);
      cancelHandBack(id);
      if (take) owners.set(id, (owners.get(id) ?? new Set()).add(ws));
      else (owners.delete(id), clearNeedsYou(id)); // the owner dealt with what the agent needed them for
    } catch (err) {
      console.error(`dashboard: ${take ? "take over" : "hand back"} ${id}: ${(err as Error).message}`);
      return refuse(ws, id, STATUS.internal, `${take ? "take over" : "hand back"} ${id}: ${(err as Error).message}`);
    }
    push();
  }

  /** Reads the sessions, ends views of closed ones, starts orphaned countdowns, and sends bevent when the list changed. */
  function push() {
    const live = readSessions();
    const ids = new Set(live.map((s) => s.id));
    for (const [id, feed] of feeds) {
      if (ids.has(id)) continue;
      endViews(id, feed, STATUS.notFound, `browser session ${id} was closed`);
      void sync(id, feed).then(() => feeds.get(id) === feed && !feed.viewers.size && !feed.upstream && feeds.delete(id));
    }
    for (const id of [...owners.keys(), ...handBacks.keys()]) if (!ids.has(id)) (owners.delete(id), cancelHandBack(id));
    // The owner took over from a dashboard that has since restarted or lost every tab: count down from now.
    for (const s of live) if (s.control === "owner" && s.controlBy?.startsWith(DASHBOARD) && !owners.get(s.id)?.size) startHandBack(s.id);
    for (const s of live) if (s.control !== "owner") cancelHandBack(s.id);
    const sessions = live.map((s) => sessionView(s, handBacks.get(s.id)?.at ?? null));
    const json = JSON.stringify(sessions);
    if (json === lastList) return;
    lastList = json;
    for (const ws of sockets) if (ws.data.hello) send(ws, { type: "bevent", sessions });
  }

  function scan() {
    try {
      push();
    } catch (err) {
      console.warn(`dashboard: read browser sessions: ${(err as Error).message}`);
    }
  }

  function reapTick() {
    if (reaping) return;
    reaping = true;
    reap(o.deps())
      .then((r) => {
        for (const f of r.failed) console.warn(`dashboard: browser reap could not close ${f.id}: ${f.error}`);
        if (r.closed.length) scan();
      })
      .catch((err: Error) => console.warn(`dashboard: browser reap: ${err.message}`))
      .finally(() => (reaping = false));
  }

  const scanTimer = setInterval(scan, opts.scanMs ?? SESSION_SCAN_MS);
  const reapTimer = readOnly ? null : setInterval(reapTick, opts.reapMs ?? REAP_INTERVAL_MS);

  /** One browser frame from a socket that passed hello. */
  function run(ws: TermWs, frame: BrowserFrame) {
    const id = String(frame.id);
    if (!isSessionId(id)) return refuse(ws, id, STATUS.badRequest, `${frame.type}: id must be a browser session id`);
    if (frame.type === "bsub") return join(ws, id, frame.mode);
    if (frame.type === "bunsub") return leave(ws, id);
    if (frame.type === "binput") return input(ws, id, frame.event);
    return control(ws, id, frame.take);
  }

  /** One frame from a socket past hello: true when it was a browser frame (handled here), false to let the hub go on. */
  function handle(ws: TermWs, frame: ClientFrame): boolean {
    if (!(BROWSER_FRAMES as readonly string[]).includes(frame.type)) return false;
    void run(ws, frame as BrowserFrame);
    return true;
  }

  /** A socket closed: its views end, and if it was the owner's last, the hand-back countdown starts. */
  function leaveAll(ws: TermWs) {
    for (const id of [...feeds.keys()]) void leave(ws, id);
    let changed = false;
    for (const [id, set] of owners) {
      if (!set.delete(ws) || set.size) continue;
      owners.delete(id);
      changed = true;
    }
    if (changed) scan();
  }

  return {
    handle,
    leaveAll,
    /** Sends bevent now if the list changed (tests, and after a write elsewhere in this process). */
    push: scan,
    /** Live upstreams and frames dropped for backed-up sockets, per session. */
    stats: () => [...feeds].map(([id, f]) => ({ id, viewers: f.viewers.size, upstream: !!f.upstream, dropped: f.dropped })),
    /** Waits until every session's upstream opens and stops have run (tests). */
    settled: () => Promise.all([...feeds.values()].map((f) => f.chain)).then(() => undefined),
    stop() {
      clearInterval(scanTimer);
      if (reapTimer) clearInterval(reapTimer);
      for (const id of [...handBacks.keys()]) cancelHandBack(id);
      for (const [id, feed] of feeds) {
        for (const v of feed.viewers.values()) stopViewer(v);
        feed.viewers.clear();
        void sync(id, feed);
      }
    },
  };
}

export type Broker = ReturnType<typeof createBroker>;
