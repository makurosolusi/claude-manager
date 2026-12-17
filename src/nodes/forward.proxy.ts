import { connect, createServer, type Server, type Socket } from "node:net";
import type { SetTimer } from "./nodes.child.ts";
import { backoffDelay, defaultSetTimer } from "./nodes.supervisor.stream.ts";
import type { ForwardClient, ForwardStats } from "./nodes.view.types.ts";
import { forwardSocket } from "./forward.socket.ts";

// The engine's TCP proxy of the custom port forwards. It keeps each forward's laptop port (127.0.0.1, and ::1 when the machine has it) and pipes
// every client to the forward's ssh, which listens on a private socket file (forward.socket.ts); the pipe is where traffic is counted.

/** Most open connections per forward; one more is closed at once and counted as `refused`. */
export const MAX_ACTIVE_PER_FORWARD = 128;
/** Closed connections kept per forward (and the most the stats list in all). */
export const RECENT_CLIENTS = 10;
/** While a connection is open the stats are pushed this often. */
export const STATS_PUSH_MS = 2_000;
/** The error text of a client whose forward's ssh is not up. */
export const TUNNEL_DOWN = "tunnel down";
const LOOPBACK = "127.0.0.1";
const LOOPBACK6 = "::1";

/** What the proxy needs to know of a stored forward. */
export interface ProxyRow { key: string; localPort: number; paused: boolean }
/** What the proxy knows of one forward, merged into its view by the host. */
export interface ProxyView { stats: ForwardStats; blocked: "port-in-use" | null; suggested: number | null; nextRetryAt: number | null }
export interface ForwardProxies {
  sync(rows: ProxyRow[]): void;
  /** Binds again at once a forward blocked on `port`, e.g. after the orphaned ssh that held it was killed. */
  retryPort(port: number): void;
  view(key: string): ProxyView | undefined; dispose(): void }
export interface ProxyDeps {
  /** A free laptop port to offer while the forward's own is held by another program. */
  suggest: (port: number) => Promise<number | null>;
  onChange: () => void;
  log: (line: string) => void;
  now?: () => number;
  setTimer?: SetTimer;
  random?: () => number;
  /** Socket path of a forward; tests point it at their own server. */
  socketOf?: (localPort: number) => string;
}

interface Open { client: ForwardClient; sock: Socket }
interface Slot {
  key: string; port: number; servers: Server[]; open: Set<Open>; recent: ForwardClient[]; since: number;
  connections: number; refused: number; errors: number; lastError: string | null; lastAccessAt: number | null; bytesIn: number; bytesOut: number;
  starting: boolean; blocked: boolean; suggested: number | null; attempt: number; retryAt: number | null; cancel: (() => void) | undefined; gen: number;
}

/** Starts the proxies; `sync` makes the listeners match the stored forwards, `view` reads one forward's stats. */
export function startForwardProxies(d: ProxyDeps): ForwardProxies {
  const now = d.now ?? Date.now;
  const setTimer = d.setTimer ?? defaultSetTimer;
  const random = d.random ?? Math.random;
  const socketOf = d.socketOf ?? forwardSocket;
  const slots = new Map<string, Slot>();
  let pushCancel: (() => void) | undefined;
  let disposed = false;

  /** Pushes the stats every STATS_PUSH_MS while any connection is open. */
  function pushWhileBusy(): void {
    if (pushCancel || disposed) return;
    pushCancel = setTimer(() => {
      pushCancel = undefined;
      d.onChange();
      if ([...slots.values()].some((s) => s.open.size)) pushWhileBusy();
    }, STATS_PUSH_MS);
  }

  function end(s: Slot, o: Open, error: string | null): void {
    if (!s.open.delete(o)) return;
    Object.assign(o.client, { endedAt: now(), bytesIn: o.sock.bytesRead, bytesOut: o.sock.bytesWritten, error: o.client.error ?? error });
    s.bytesIn += o.sock.bytesRead;
    s.bytesOut += o.sock.bytesWritten;
    s.lastAccessAt = now();
    s.recent.unshift(o.client);
    s.recent.length = Math.min(s.recent.length, RECENT_CLIENTS);
    o.sock.destroy();
    d.onChange();
  }

  function accept(s: Slot, c: Socket): void {
    s.connections++;
    s.lastAccessAt = now();
    if (s.open.size >= MAX_ACTIVE_PER_FORWARD) { s.refused++; c.destroy(); d.onChange(); return; }
    const from = `${(c.remoteAddress ?? "?").replace(/^::ffff:/, "")}:${c.remotePort ?? 0}`;
    const o: Open = { client: { from, at: now(), endedAt: null, bytesIn: 0, bytesOut: 0, error: null }, sock: c };
    s.open.add(o);
    const up = connect({ path: socketOf(s.port), allowHalfOpen: true });
    let upConnected = false;
    up.once("connect", () => { upConnected = true; });
    up.on("error", (err: NodeJS.ErrnoException) => {
      const why = upConnected ? err.message : TUNNEL_DOWN;
      s.errors++;
      s.lastError = why;
      end(s, o, why);
      up.destroy();
    });
    up.on("close", () => end(s, o, null));
    c.on("error", () => end(s, o, null)); // a client that resets is not an engine error
    c.on("close", () => { up.destroy(); end(s, o, null); });
    c.pipe(up);
    up.pipe(c);
    pushWhileBusy();
    d.onChange();
  }

  /** Listens on 127.0.0.1 (a busy port blocks and retries) and then ::1, which is optional: without it the forward runs on 127.0.0.1 alone. */
  function listen(s: Slot): void {
    const gen = s.gen;
    s.starting = true;
    const v4 = createServer({ allowHalfOpen: true }, (c) => accept(s, c));
    v4.on("error", (err: NodeJS.ErrnoException) => {
      v4.close();
      if (s.gen !== gen || disposed) return;
      if (err.code !== "EADDRINUSE" && err.code !== "EACCES") d.log(`forward ${s.key}: cannot listen on ${LOOPBACK}:${s.port}: ${err.message}`);
      block(s, gen);
    });
    v4.listen({ host: LOOPBACK, port: s.port, exclusive: true }, () => {
      if (s.gen !== gen || disposed) return v4.close();
      s.starting = false;
      s.servers.push(v4);
      Object.assign(s, { blocked: false, suggested: null, attempt: 0, retryAt: null });
      listen6(s, gen);
      d.onChange();
    });
  }

  function listen6(s: Slot, gen: number): void {
    const v6 = createServer({ allowHalfOpen: true }, (c) => accept(s, c));
    v6.on("error", (err: NodeJS.ErrnoException) => { d.log(`forward ${s.key}: not listening on [${LOOPBACK6}]:${s.port} (${err.code ?? err.message}); using ${LOOPBACK} only`); v6.close(); });
    v6.listen({ host: LOOPBACK6, port: s.port, exclusive: true }, () => { if (s.gen !== gen || disposed) v6.close(); else s.servers.push(v6); });
  }

  /** The laptop port is held by another program: say so, offer a free one and try again with backoff. */
  function block(s: Slot, gen: number): void {
    const delay = backoffDelay(s.attempt++, random);
    Object.assign(s, { starting: false, blocked: true, suggested: null, retryAt: now() + delay });
    d.suggest(s.port).then((p) => { if (s.gen === gen && s.blocked) { s.suggested = p; d.onChange(); } }, (err: Error) => d.log(`forward ${s.key}: no port to suggest: ${err.message}`));
    s.cancel = setTimer(() => { s.cancel = undefined; if (s.gen === gen && !disposed) listen(s); }, delay);
    d.onChange();
  }

  /** Closes the listeners and drops every open connection (a pause, a removal, or the end). */
  function stop(s: Slot): void {
    s.gen++;
    s.cancel?.();
    s.cancel = undefined;
    for (const srv of s.servers.splice(0)) srv.close();
    for (const o of [...s.open]) end(s, o, null);
    Object.assign(s, { starting: false, blocked: false, suggested: null, retryAt: null, attempt: 0 });
  }

  const running = (s: Slot): boolean => s.starting || s.blocked || s.servers.length > 0;

  return {
    sync(rows) {
      if (disposed) return;
      const keys = new Set(rows.map((r) => r.key));
      for (const [key, s] of [...slots]) if (!keys.has(key)) { stop(s); slots.delete(key); d.onChange(); }
      for (const r of rows) {
        let s = slots.get(r.key);
        if (!s) {
          s = { key: r.key, port: r.localPort, servers: [], open: new Set(), recent: [], since: now(), connections: 0, refused: 0, errors: 0, lastError: null, lastAccessAt: null, bytesIn: 0, bytesOut: 0, starting: false, blocked: false, suggested: null, attempt: 0, retryAt: null, cancel: undefined, gen: 0 };
          slots.set(r.key, s);
        }
        if (r.paused && (running(s) || s.open.size)) { stop(s); d.onChange(); }
        else if (!r.paused && !running(s)) listen(s);
      }
    },
    retryPort(port) {
      if (disposed) return;
      for (const s of slots.values()) {
        if (s.port !== port || !s.blocked) continue;
        s.gen++;
        s.cancel?.();
        s.cancel = undefined;
        s.blocked = false;
        listen(s);
      }
    },
    view(key) {
      const s = slots.get(key);
      if (!s) return undefined;
      const open = [...s.open];
      const live = open.reduce((n, o) => ({ i: n.i + o.sock.bytesRead, o: n.o + o.sock.bytesWritten }), { i: 0, o: 0 });
      const clients = [...open.map(({ client, sock }) => ({ ...client, bytesIn: sock.bytesRead, bytesOut: sock.bytesWritten })), ...s.recent].slice(0, RECENT_CLIENTS);
      const stats: ForwardStats = {
        since: s.since, connections: s.connections, active: open.length, lastAccessAt: s.lastAccessAt, bytesIn: s.bytesIn + live.i, bytesOut: s.bytesOut + live.o,
        errors: s.errors, refused: s.refused, lastError: s.lastError, clients,
      };
      return { stats, blocked: s.blocked ? "port-in-use" : null, suggested: s.suggested, nextRetryAt: s.retryAt };
    },
    dispose() {
      disposed = true;
      pushCancel?.();
      for (const s of slots.values()) stop(s);
      slots.clear();
    },
  };
}
