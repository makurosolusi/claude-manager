import { MAX_BUFFERED_BYTES } from "./managers.hub.ts";
import { MAX_COLS, MAX_ROWS, MAX_TIN_BYTES, type TermWs } from "./managers.term.ts";
import type { ServerFrame, ShellFrame } from "./managers.types.ts";
import { shells, type ShellEvent, type ShellRegistry } from "./workspace.shells.ts";
import { watchRoot } from "./workspace.watch.ts";

// The shsub/shack/shin/shresize/fsub frames of /api/managers/ws (phase 4 decisions 4-6); the REST side is workspace.shells.api.ts.
// Loopback only while phone development is on hold; a read-only dashboard is refused (403); Windows has no PTY (501).

const HTTP = { badRequest: 400, forbidden: 403, notFound: 404, unsupported: 501 } as const;
const LOOPBACK = "loopback";
/** A page with more than this sent and not yet drawn is behind: it is skipped, and nobody waits for it. */
export const MAX_UNDRAWN_BYTES = 512 * 1024;
/** A page that is behind gets the newest picture once no more than this is left to draw. */
export const CAUGHT_UP_BYTES = 64 * 1024;
const isSize = (v: unknown, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= max;

export interface ShellFramesOptions {
  send: (ws: TermWs, frame: ServerFrame) => void;
  /** No token (read-only dashboard): every shell frame is refused. */
  readOnly: boolean;
  /** Every connected socket, for `sh.list`. */
  sockets: Iterable<TermWs>;
  /** Project id to real folder; throws for an unknown id. Absent: `fsub` answers 404. */
  resolveRoot?: (id: string) => string;
  registry?: ShellRegistry;
  watch?: typeof watchRoot;
  /** The hub's cap on a socket's send buffer; shell output keeps to half of it, the rest is for the other frames. */
  maxBuffered?: number;
}

/** What one page that reports it was sent of one shell, and has drawn, in raw bytes. */
interface Flow { sent: number; acked: number; behind: boolean }
interface Watched { off: () => void; /** Absent: a page that does not report; it gets everything. */ flow?: Flow }

/** The shell and file-watch frames of one hub: per-socket subscriptions, dropped by `leaveAll` when the socket closes. */
export function createShellFrames(o: ShellFramesOptions) {
  const registry = o.registry ?? shells;
  const watch = o.watch ?? watchRoot;
  const maxShellBuffer = (o.maxBuffered ?? MAX_BUFFERED_BYTES) / 2;
  const subs = new WeakMap<TermWs, { shells: Map<string, Watched>; roots: Map<string, () => void>; real: Map<string, string> }>();
  const of = (ws: TermWs) => subs.get(ws) ?? (subs.set(ws, { shells: new Map(), roots: new Map(), real: new Map() }), subs.get(ws)!);
  const refuse = (ws: TermWs, id: string, status: number, error: string) => o.send(ws, { type: "sherror", id, error, status });

  const fits = (ws: TermWs, flow: Flow, undrawn: number) => flow.sent - flow.acked <= undrawn && ws.getBufferedAmount() <= maxShellBuffer;

  /** Watches a shell for a page that reports nothing: it gets all output, however slow it is. */
  function sendAll(ws: TermWs, id: string): Watched | null {
    const off = registry.subscribe(id, (ev: ShellEvent) => o.send(ws, ev));
    return off && { off };
  }

  /** Watches a shell for a page that reports what it has drawn. */
  function follow(ws: TermWs, id: string): Watched | null {
    const flow: Flow = { sent: 0, acked: 0, behind: false };
    const off = registry.subscribe(id, (ev) => {
      if (ev.type === "sh.snapshot") {
        flow.behind = !fits(ws, flow, CAUGHT_UP_BYTES); // many shells at once after a reconnect: the rest wait for the buffer
        if (flow.behind) return;
      }
      if (ev.type === "sh.snapshot" || ev.type === "sh.data") flow.sent += Buffer.byteLength(ev.data, "base64");
      o.send(ws, ev);
    }, () => !(flow.behind ||= !fits(ws, flow, MAX_UNDRAWN_BYTES)));
    return off && { off, flow };
  }

  /** The newest picture for every shell this page fell behind on and has now caught up with. */
  function catchUp(ws: TermWs) {
    for (const [id, { flow }] of subs.get(ws)?.shells ?? []) {
      if (!flow?.behind || !fits(ws, flow, CAUGHT_UP_BYTES)) continue;
      const picture = registry.picture(id);
      if (!picture) continue; // closed meanwhile
      flow.behind = false;
      flow.sent += Buffer.byteLength(picture.data, "base64");
      o.send(ws, picture);
    }
  }

  /** The page has drawn `bytes` more. Two xterms on one shell both report, so more than was sent counts as all of it. */
  function drawn(ws: TermWs, id: string, bytes: unknown) {
    const flow = subs.get(ws)?.shells.get(id)?.flow;
    if (!flow || typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes <= 0) return;
    flow.acked = Math.min(flow.sent, flow.acked + bytes);
    catchUp(ws);
  }

  // Per shell, the one socket whose box decides the size; absent: nobody holds it.
  const holders = new Map<string, { ws: TermWs; cols: number; rows: number }>();
  const sendSize = (ws: TermWs, id: string, size: { cols: number; rows: number }) => {
    const holder = holders.get(id)?.ws;
    o.send(ws, { type: "sh.size", id, cols: size.cols, rows: size.rows, holder: holder ? (holder === ws ? "you" : "other") : null });
  };
  const tellSize = (id: string, size: { cols: number; rows: number }) => {
    for (const ws of o.sockets) if (subs.get(ws)?.shells.has(id)) sendSize(ws, id, size);
  };
  function release(id: string, ws: TermWs) {
    const held = holders.get(id);
    if (held?.ws !== ws) return;
    holders.delete(id);
    tellSize(id, held);
  }
  const offClose = registry.onClose((id) => {
    const held = holders.get(id);
    if (held && holders.delete(id)) tellSize(id, held);
  });

  // sh.list is the full list of a root, named by the project id the socket fsub'd; sockets without that fsub get nothing, so no real path leaves.
  const offList = registry.onList((root, items) => {
    for (const ws of o.sockets) {
      const mine = subs.get(ws);
      const id = mine && ws.data.hello ? [...mine.real].find(([, real]) => real === root)?.[0] : undefined;
      if (id !== undefined) o.send(ws, { type: "sh.list", root: id, items: items.map((i) => ({ ...i, root: id })) });
    }
  });

  function why(ws: TermWs): string | null {
    if (process.platform === "win32") return "web shells are not available on Windows";
    if (o.readOnly) return "dashboard is read-only (started with --read-only)";
    return ws.data.by === LOOPBACK ? null : "web shells are only available from this computer";
  }

  function handle(ws: TermWs, frame: ShellFrame) {
    if (frame.type === "shack") return drawn(ws, frame.id, frame.bytes); // never answered, not even with a refusal
    const id = String("root" in frame ? frame.root : frame.id);
    const refusal = why(ws);
    if (refusal) return refuse(ws, id, process.platform === "win32" ? HTTP.unsupported : HTTP.forbidden, refusal);
    const mine = of(ws);
    switch (frame.type) {
      case "shsub": {
        const root = registry.rootOf(id);
        if (root === undefined) return refuse(ws, id, HTTP.notFound, `shell ${id}: not found`);
        if (![...mine.real.values()].includes(root)) return refuse(ws, id, HTTP.forbidden, `shell ${id}: subscribe to its project first (fsub)`);
        mine.shells.get(id)?.off(); // a repeat shsub resends a fresh snapshot
        sendSize(ws, id, registry.size(id)!); // before the snapshot, so a view knows whose size it is drawing
        const watched = frame.acks === true ? follow(ws, id) : sendAll(ws, id);
        if (!watched) return refuse(ws, id, HTTP.notFound, `shell ${id}: not found`);
        return void mine.shells.set(id, watched);
      }
      case "shunsub":
        return void (mine.shells.get(id)?.off(), mine.shells.delete(id), release(id, ws));
      case "shin": {
        if (typeof frame.data !== "string" || !frame.data) return refuse(ws, id, HTTP.badRequest, "shin: data must be a non-empty base64 string");
        if (Buffer.byteLength(frame.data, "base64") > MAX_TIN_BYTES) return refuse(ws, id, HTTP.badRequest, `shin: data is over ${MAX_TIN_BYTES} bytes`);
        return registry.write(id, Buffer.from(frame.data, "base64")) ? undefined : refuse(ws, id, HTTP.notFound, `shell ${id}: not running`);
      }
      case "shresize": {
        if (!isSize(frame.cols, MAX_COLS) || !isSize(frame.rows, MAX_ROWS)) return refuse(ws, id, HTTP.badRequest, `shresize: cols must be 1-${MAX_COLS} and rows 1-${MAX_ROWS}`);
        const before = registry.size(id);
        if (!before) return refuse(ws, id, HTTP.notFound, `shell ${id}: not found`);
        const held = holders.get(id);
        if (held && held.ws !== ws && frame.claim !== true) return; // not the holder: ignored, so two views never fight
        const { cols, rows } = frame;
        registry.resize(id, cols, rows);
        holders.set(id, { ws, cols, rows });
        if (held?.ws !== ws || before.cols !== cols || before.rows !== rows) tellSize(id, { cols, rows });
        return;
      }
      case "fsub": {
        if (mine.roots.has(id)) return;
        try {
          const real = o.resolveRoot?.(id);
          if (!real) return refuse(ws, id, HTTP.notFound, "fsub: unknown project folder");
          mine.real.set(id, real);
          mine.roots.set(id, watch(real, (paths, overflow) => o.send(ws, { type: "fs", root: id, paths, ...(overflow ? { overflow: true as const } : {}) })));
        } catch (err) {
          return refuse(ws, id, HTTP.notFound, `fsub: ${(err as Error).message}`);
        }
        return;
      }
      case "funsub":
        return void (mine.roots.get(id)?.(), mine.roots.delete(id), mine.real.delete(id));
    }
  }

  function leaveAll(ws: TermWs) {
    const mine = subs.get(ws);
    if (!mine) return;
    for (const off of [...[...mine.shells.values()].map((s) => s.off), ...mine.roots.values()]) off();
    subs.delete(ws);
    for (const id of [...holders.keys()]) release(id, ws);
  }

  return { handle, catchUp, leaveAll, stop: () => (offList(), offClose()) };
}
