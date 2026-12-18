import type { Database } from "bun:sqlite";
import type { ApiModule } from "./api.routes.ts";
import { requestInfo } from "./access.guard.ts";
import { MAX_COLS, MAX_ROWS, MAX_TIN_BYTES, type TermWs } from "./managers.term.ts";
import type { ServerFrame, ShellFrame } from "./managers.types.ts";
import { rootParam } from "./workspace.api.ts";
import { errorResponse, fail } from "./workspace.http.ts";
import { notFoundShell, readOutput, sendInput } from "./workspace.shells.agent.ts";
import { shells, type ShellEvent, type ShellRegistry } from "./workspace.shells.ts";
import { watchRoot } from "./workspace.watch.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// /api/workspace/shells (REST) and the shsub/shin/shresize/fsub frames of /api/managers/ws (phase 4 decisions 4-6).
// Loopback only while phone development is on hold; a read-only dashboard is refused (403); Windows has no PTY (501).

export const SHELLS_PATH = "/api/workspace/shells";
const HTTP = { created: 201, badRequest: 400, forbidden: 403, notFound: 404, conflict: 409, unsupported: 501 } as const;
const LOOPBACK = "loopback";

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const isSize = (v: unknown, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= max;
const unsupported = () => (process.platform === "win32" ? fail(HTTP.unsupported, "web shells are not available on Windows", { code: "unsupported" }) : undefined);
const notLoopback = (req: Request) => (requestInfo(req).loopback ? undefined : fail(HTTP.forbidden, "web shells are only available from this computer"));
const optStr = (v: unknown, name: string) => {
  if (v !== undefined && typeof v !== "string") throw new TypeError(`${name}: expected a string`);
  return v as string | undefined;
};

/** The REST module over `registry` (the dashboard's own by default). */
export function makeShellsModule(registry: ShellRegistry = shells): ApiModule {
  return {
    matches: (p) => clean(p) === SHELLS_PATH,
    isWrite: (method, p) => (method === "POST" || method === "PATCH" || method === "DELETE") && clean(p) === SHELLS_PATH,
    read: (db, url, req, session) => {
      const refused = checkRead(req, session) ?? notLoopback(req!) ?? unsupported();
      if (refused) return refused;
      try {
        const root = rootParam(db, url);
        const asked = url.searchParams.get("id");
        if (asked !== null) {
          const info = registry.find(root, asked);
          return info ? readOutput(registry, info, url.searchParams.get("lines")) : notFoundShell(asked);
        }
        const items = registry.list(root).map((i) => {
          const last = registry.lastOutputAt(i.id);
          return { ...i, lastOutputAt: last === null ? null : new Date(last).toISOString() };
        });
        return Response.json({ items }, { headers: { "Cache-Control": "no-store" } });
      } catch (err) {
        return errorResponse(err, `GET ${SHELLS_PATH}`);
      }
    },
    write: async (req, db, pathname, session, port) => {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: clean(pathname) === SHELLS_PATH });
      if (!checked.ok) return checked.res;
      const refused = notLoopback(req) ?? unsupported();
      if (refused) return refused;
      const url = new URL(req.url);
      try {
        const root = rootParam(db, url);
        if (req.method === "DELETE") {
          const id = url.searchParams.get("id") ?? "";
          const info = registry.list(root).find((i) => i.id === id);
          if (!info) return fail(HTTP.notFound, `shell ${id || "(none)"}: not found in this project`);
          await registry.close(id);
          return Response.json({ closed: true });
        }
        const body = (checked.body ?? {}) as Record<string, unknown>;
        if (req.method === "PATCH") {
          const id = url.searchParams.get("id") ?? "";
          const hit = registry.find(root, id); // an id, or a name as the MCP terminal tools give it
          if (!hit) return fail(HTTP.notFound, `shell ${id || "(none)"}: not found in this project`);
          const renamed = registry.rename(hit.id, optStr(body.title, "title") ?? "");
          if (!renamed) return fail(HTTP.notFound, `shell ${id}: not found in this project`);
          return renamed.ok ? Response.json(renamed.info) : fail(HTTP.conflict, renamed.error);
        }
        if (body.id !== undefined) { // typed input from an agent: `{ id, text | key, enter?, by? }`
          const target = typeof body.id === "string" ? registry.find(root, body.id) : undefined;
          return target ? sendInput(registry, target, body) : notFoundShell(String(body.id));
        }
        const [command, title] = [optStr(body.command, "command"), optStr(body.title, "title")];
        const [cols, rows] = [body.cols, body.rows];
        if ((cols !== undefined && !isSize(cols, MAX_COLS)) || (rows !== undefined && !isSize(rows, MAX_ROWS))) return fail(HTTP.badRequest, `cols must be 1-${MAX_COLS} and rows 1-${MAX_ROWS}`);
        return Response.json(registry.start(root, { command, title, cols: cols as number | undefined, rows: rows as number | undefined }), { status: HTTP.created });
      } catch (err) {
        if (err instanceof TypeError) return fail(HTTP.badRequest, `POST ${SHELLS_PATH}: ${err.message}`);
        return errorResponse(err, `${req.method} ${SHELLS_PATH}`);
      }
    },
  };
}

export const shellsModule: ApiModule = makeShellsModule();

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
