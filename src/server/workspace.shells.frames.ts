import { MAX_COLS, MAX_ROWS, MAX_TIN_BYTES, type TermWs } from "./managers.term.ts";
import type { ServerFrame, ShellFrame } from "./managers.types.ts";
import { shells, type ShellEvent, type ShellRegistry } from "./workspace.shells.ts";
import { watchRoot } from "./workspace.watch.ts";

// The shsub/shin/shresize/fsub frames of /api/managers/ws (phase 4 decisions 4-6); the REST side is workspace.shells.api.ts.
// Loopback only while phone development is on hold; a read-only dashboard is refused (403); Windows has no PTY (501).

const HTTP = { badRequest: 400, forbidden: 403, notFound: 404, unsupported: 501 } as const;
const LOOPBACK = "loopback";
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
}

/** The shell and file-watch frames of one hub: per-socket subscriptions, dropped by `leaveAll` when the socket closes. */
export function createShellFrames(o: ShellFramesOptions) {
  const registry = o.registry ?? shells;
  const watch = o.watch ?? watchRoot;
  const subs = new WeakMap<TermWs, { shells: Map<string, () => void>; roots: Map<string, () => void>; real: Map<string, string> }>();
  const of = (ws: TermWs) => subs.get(ws) ?? (subs.set(ws, { shells: new Map(), roots: new Map(), real: new Map() }), subs.get(ws)!);
  const refuse = (ws: TermWs, id: string, status: number, error: string) => o.send(ws, { type: "sherror", id, error, status });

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
    const id = String("root" in frame ? frame.root : frame.id);
    const refusal = why(ws);
    if (refusal) return refuse(ws, id, process.platform === "win32" ? HTTP.unsupported : HTTP.forbidden, refusal);
    const mine = of(ws);
    switch (frame.type) {
      case "shsub": {
        const root = registry.rootOf(id);
        if (root === undefined) return refuse(ws, id, HTTP.notFound, `shell ${id}: not found`);
        if (![...mine.real.values()].includes(root)) return refuse(ws, id, HTTP.forbidden, `shell ${id}: subscribe to its project first (fsub)`);
        mine.shells.get(id)?.(); // a repeat shsub resends a fresh snapshot
        const off = registry.subscribe(id, (ev: ShellEvent) => o.send(ws, ev));
        if (!off) return refuse(ws, id, HTTP.notFound, `shell ${id}: not found`);
        return void mine.shells.set(id, off);
      }
      case "shunsub":
        return void (mine.shells.get(id)?.(), mine.shells.delete(id));
      case "shin": {
        if (typeof frame.data !== "string" || !frame.data) return refuse(ws, id, HTTP.badRequest, "shin: data must be a non-empty base64 string");
        if (Buffer.byteLength(frame.data, "base64") > MAX_TIN_BYTES) return refuse(ws, id, HTTP.badRequest, `shin: data is over ${MAX_TIN_BYTES} bytes`);
        return registry.write(id, Buffer.from(frame.data, "base64")) ? undefined : refuse(ws, id, HTTP.notFound, `shell ${id}: not running`);
      }
      case "shresize":
        if (!isSize(frame.cols, MAX_COLS) || !isSize(frame.rows, MAX_ROWS)) return refuse(ws, id, HTTP.badRequest, `shresize: cols must be 1-${MAX_COLS} and rows 1-${MAX_ROWS}`);
        return registry.has(id) ? registry.resize(id, frame.cols, frame.rows) : refuse(ws, id, HTTP.notFound, `shell ${id}: not found`);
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
    for (const off of [...mine.shells.values(), ...mine.roots.values()]) off();
    subs.delete(ws);
  }

  return { handle, leaveAll, stop: offList };
}
