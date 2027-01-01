import type { BrowserDeps } from "../browser/browser.deps.ts";
import { readSession } from "../browser/browser.registry.ts";
import { DESKTOP_ID } from "../desktop/desktop.types.ts";
import { desktop } from "./desktop.broker.ts";
import type { DesktopSource } from "./desktop.stream.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import { listDashboards } from "./dashboard.registry.ts";
import type { TerminalInput } from "../config/config.managers.ts";
import { browserApiDeps } from "./browser.api.ts";
import { createPageFiles } from "./browser.chooser.ts";
import { createControlHub } from "./browser.control.hub.ts";
import { handleBrowserFrame } from "./browser.dispatch.ts";
import { watchCdp } from "./browser.cdp.ts";
import { createNav } from "./browser.nav.ts";
import { toUpstream } from "./browser.input.ts";
import { createOps } from "./browser.ops.ts";
import { sessionCap } from "../browser/browser.session.ts";
import { createBrowserChime, realChimeDeps, type ChimeDeps } from "./browser.chime.ts";
import { createSeenHub, type SeenHubOptions } from "./browser.seen.hub.ts";
import { Pacer, STAGE_FPS, THUMB_INTERVAL_MS, type ViewMode } from "./browser.pacing.ts";
import { hostCall } from "../host/host.client.ts";
import { machineName } from "../host/manager.label.ts";
import { permissionTarget } from "./browser.permissions.api.ts";
import { linkPermissions } from "./browser.permissions.cdp.ts";
import { createPermissionWatch, type PermissionHooks } from "./browser.permissions.ts";
import { cdpUrlOf, followPopup, tabAction } from "./browser.tabs.ts";
import { createUpstreams } from "./browser.upstream.ts";
import { createOwnerWatch, dialogFrame } from "./browser.watch.ts";
import { configTerminalInput, inputRefusal, type TermWs } from "./managers.term.ts";
import type { ClientFrame, ServerFrame } from "./managers.types.ts";
import { DESKTOP_NAME } from "../desktop/desktop.name.ts";

// Browser frames on /api/managers/ws (decision 8, amendments 1-3; v2 plan wave 1): bsub/bunsub fan one ack-paced
// upstream per watched session out to its viewers, each paced on its own (`back` acks, browser.pacing.ts); bstate
// tells them the page's url, tabs and stream state; binput, bnav and the page ops (btab, bcopy, bdialog, bresize: browser.ops.ts) need
// input rights and the owner in control, who also gets popups followed, dialogs and file choosers shown (browser.watch.ts,
// browser.chooser.ts, which also sends bdownloads counts). The feeds and
// their upstreams live in browser.upstream.ts; what sites may use in browser.permissions.ts; control, bevent and the reap tick in browser.control.hub.ts. Frames for
// a backed-up socket are dropped, the shared socket is never closed from here.

export { HAND_BACK_MS, REAP_INTERVAL_MS, SESSION_SCAN_MS } from "./browser.control.hub.ts";
const STATUS = { badRequest: 400, forbidden: 403, notFound: 404, conflict: 409, tooMany: 429 } as const;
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
  /** The resize debounce (tests). */
  resizeMs?: number;
  /** The first CDP watch retry delay, and the downloads count poll (tests). */
  watchRetryMs?: number;
  downloadsMs?: number;
  /** The CDP watcher and tab calls (tests stub them). */
  owner?: Partial<typeof OWNER_DEPS>;
  /** The detected-browser scan's wiring (tests), or false for none. */
  seen?: false | Omit<SeenHubOptions, "onChange">;
  /** The new-browser sound's wiring (tests), or false for none. */
  chime?: false | ChimeDeps;
  /** The site permissions' wiring (tests), or false for none. */
  permissions?: false | Partial<PermissionHooks>;
  /** Where the live picture of the Mac comes from (tests). */
  desktop?: DesktopSource;
}

const OWNER_DEPS = { watchCdp, cdpUrlOf, followPopup, tabAction };
/** A dashboard other than this one runs on the same home: it shares the session files. */
const otherDashboard = () => listDashboards().some((d) => d.pid !== process.pid && pidAlive(d.pid));

type Send = (ws: TermWs, frame: ServerFrame) => void;

/** The browser side of the hub. `sockets` = every connected socket (bevent goes to each one past hello). */
export function createBroker(send: Send, readOnly: boolean, sockets: Iterable<TermWs>, opts: BrokerOptions = {}) {
  const o = {
    deps: opts.deps ?? browserApiDeps.deps,
    thumbMs: opts.thumbMs ?? THUMB_INTERVAL_MS,
    terminalInput: opts.terminalInput ?? configTerminalInput,
    desktop: opts.desktop ?? desktop,
  };
  const refuse = (ws: TermWs, id: string, status: number, error: string) => send(ws, { type: "berror", id, error, status });
  const canDrive = (ws: TermWs) => inputRefusal(readOnly, ws.data.by, o.terminalInput) === null;
  const drivers = (id: string) => [...(feeds.get(id)?.viewers.keys() ?? [])].filter(canDrive);
  const { feeds, feedOf, sendState, setState, retune, endViews, sync } = createUpstreams({ send, refuse, canDrive, deps: o.deps, desktop: o.desktop });
  // Read-only process scan; `seen: false` turns it off (tests that must not see this machine's own browsers).
  const seenHub = opts.seen === false ? null : createSeenHub({ ...opts.seen, onChange: () => hub.scan() });
  const seenIds = () => new Set(seenHub?.state().seen.map((s) => s.id) ?? []);
  const chime = opts.chime === false ? null : createBrowserChime(opts.chime ?? realChimeDeps());
  // The watchers' `get cdp-url` calls still running: stop() does not wait for them, settled() does (tests).
  const asking = new Set<Promise<unknown>>();
  const asked = (ask: typeof cdpUrlOf): typeof cdpUrlOf => (run, id) => {
    const call = ask(run, id);
    const done: Promise<unknown> = call.catch(() => undefined).finally(() => asking.delete(done)); // its watcher handles a failure
    asking.add(done);
    return call;
  };
  // A read-only dashboard gives nothing, so it does not ask either.
  const permissions = opts.permissions === false || readOnly ? null : createPermissionWatch({
    run: () => o.deps().run, link: linkPermissions, computer: machineName(), platform: process.platform,
    notify: (session) => hostCall({ verb: "browser.needsYou", args: { session } }, { gapRetry: false }), changed: () => hub.scan(), otherDashboard, ...opts.permissions,
    cdpUrlOf: asked(opts.permissions?.cdpUrlOf ?? cdpUrlOf),
  });
  if (permissions) permissionTarget.watch = permissions;
  const hub = createControlHub(send, sockets, {
    deps: o.deps,
    readOnly,
    terminalInput: o.terminalInput,
    handBackMs: opts.handBackMs,
    reapMs: opts.reapMs,
    scanMs: opts.scanMs,
    // Not the Mac's picture: it has no session file, so the scan would end it, and it is no browser to list or count.
    feeds: () => [...feeds].filter(([id]) => id !== DESKTOP_ID).map(([id, f]) => ({ id, viewers: f.viewers.size, stage: [...f.viewers.values()].filter((v) => v.mode === "stage").length })),
    seen: seenHub ? seenHub.state : undefined,
    cap: () => sessionCap(o.deps().totalMem()),
    onList: (sessions, seen) => (chime?.observe(sessions, seen), permissions?.sync(sessions)),
    viewersOf: (id) => feeds.get(id)?.viewers.keys() ?? [],
    gone,
    present: (id) => drivers(id).length > 0,
    onControl,
    otherDashboard,
  });
  let stopped = false;

  function join(ws: TermWs, id: string, mode: unknown, maxFps: unknown) {
    const m = (mode ?? "thumb") as ViewMode;
    if (!MODES.includes(m)) return refuse(ws, id, STATUS.badRequest, 'bsub: mode must be "thumb" or "stage"');
    if (maxFps !== undefined && !(Number.isInteger(maxFps) && (maxFps as number) >= 1 && (maxFps as number) <= STAGE_FPS)) return refuse(ws, id, STATUS.badRequest, `bsub: maxFps must be an integer 1-${STAGE_FPS}`);
    const mac = id === DESKTOP_ID;
    if (mac && ws.data.elsewhere !== true) return refuse(ws, id, STATUS.forbidden, "The live picture is only for a paired phone or computer elsewhere.");
    if (mac && !o.desktop.enabled()) return refuse(ws, id, STATUS.notFound, `${DESKTOP_NAME} is off`);
    // A browser the scan detected may be watched too, read-only (browser.seen.view.ts); gate() refuses it any input.
    const rec = mac ? { url: "" } : (readSession(id) ?? (seenIds().has(id) ? { url: "" } : null));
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
    const open = watch.dialogOf(id);
    if (open && canDrive(ws)) send(ws, dialogFrame(id, open));
    if (!mac && canDrive(ws)) files.joined(ws, id);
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

  /** Null when this socket may drive the session (input rights, owner in control), else the refusal for binput, bnav and the page ops. */
  function gate(ws: TermWs, id: string): { status: number; error: string } | null {
    const why = inputRefusal(readOnly, ws.data.by, o.terminalInput);
    if (why) return { status: STATUS.forbidden, error: why };
    if (id === DESKTOP_ID) return { status: STATUS.forbidden, error: "The live picture only shows: it takes no input." };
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

  const od = { ...OWNER_DEPS, ...opts.owner };
  const run = () => o.deps().run;
  const ownerHolds = (id: string) => readSession(id)?.control === "owner";
  const ops = createOps({ send, run, gate, tabAction: od.tabAction, ownerHolds, answered: (id) => watch.answered(id), debounceMs: opts.resizeMs });
  const watch = createOwnerWatch({
    ...od, cdpUrlOf: asked(od.cdpUrlOf), run, ownerHolds, retryFirstMs: opts.watchRetryMs,
    followed(id, tab) {
      const feed = feeds.get(id);
      if (!feed) return;
      const tabs = feed.state.tabs.some((t) => t.id === tab) ? feed.state.tabs : [...feed.state.tabs, { id: tab, title: "", url: "", active: false }];
      setState(id, feed, { tabs: tabs.map((t) => ({ ...t, active: t.id === tab })) }); // the stream's own tabs message follows
    },
    dialog: (id, d) => drivers(id).forEach((ws) => send(ws, dialogFrame(id, d))),
    chooser: (id, c) => files.chooser(id, c),
    navigated: (id, page) => files.cleanup(id, page),
  });
  const files = createPageFiles({ send, refuse, drivers, gate, watched: () => [...feeds.keys()].filter((id) => id !== DESKTOP_ID), pollMs: opts.downloadsMs,
    chooserOf: watch.chooserOf, fill: watch.fillChooser, cancel: watch.cancelChooser });

  /** Popups and dialogs are followed only while the owner holds the page; a hand-back also restores the agent's size. */
  function onControl(id: string, control: "owner" | "agent" | null) {
    if (control === "owner") return void (readOnly || watch.start(id));
    watch.stop(id);
    if (control === "agent") void ops.handBack(id);
    else ops.end(id);
    if (control === null) files.cleanup(id); // a hand-back keeps the uploads: the agent may still send that form
  }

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

  const actions = { refuse, join, leave, ack, input, nav, tab: ops.tab, copy: ops.copy, dialog: ops.dialog, resize: ops.resize, control: hub.control, chooser: files.cancel };

  return {
    /** One frame from a socket past hello: true when it was a browser frame (handled here), false to let the hub go on. */
    handle: (ws: TermWs, frame: ClientFrame) => handleBrowserFrame(actions, ws, frame, stopped),
    /** A socket closed: its views end, and if it was the owner's last, the hand-back countdown starts. */
    leaveAll(ws: TermWs) {
      for (const id of [...feeds.keys()]) void leave(ws, id);
      hub.leaveAll(ws);
    },
    /** Sends bevent now if the list changed (tests, and after a write elsewhere in this process). */
    push: hub.scan,
    /** Live upstreams and frames dropped for backed-up sockets, per session. */
    stats: () => [...feeds].map(([id, f]) => ({ id, viewers: f.viewers.size, upstream: !!f.upstream, dropped: f.dropped })),
    /** Waits until every session's upstream opens and stops, and the watchers' `get cdp-url` calls, have run (tests). */
    settled: () => Promise.all([...[...feeds.values()].map((f) => f.chain), ...asking]).then(() => undefined),
    stop() {
      stopped = true;
      hub.stop();
      seenHub?.stop();
      permissions?.stop();
      if (permissionTarget.watch === permissions) permissionTarget.watch = null;
      watch.stopAll();
      ops.stop();
      files.stop();
      for (const [id, feed] of feeds) {
        for (const v of feed.viewers.values()) v.stop();
        feed.viewers.clear();
        if (feed.saveTimer) clearTimeout(feed.saveTimer);
        void sync(id, feed);
      }
    },
  };
}

export type Broker = ReturnType<typeof createBroker>;
