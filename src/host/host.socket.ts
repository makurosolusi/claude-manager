import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import type { Socket, UnixSocketListener } from "bun";
import { CliError } from "../cli.error.ts";
import { hostSockPath } from "./host.paths.ts";
import { HOST_VERBS, type HostArgs, type HostEvent, type HostResult, type HostVerb, type HostWireMessage } from "./host.types.ts";

/** A line longer than this is rejected and the connection closed. */
export const MAX_LINE_BYTES = 1024 * 1024;
/** Unsent bytes allowed per connection; a subscriber that falls this far behind is closed (it re-subscribes). */
export const OUTBOX_MAX_BYTES = 8 * 1024 * 1024;
/** sockaddr_un.sun_path is 104 bytes on macOS (108 on Linux), including the NUL. */
const SOCK_PATH_MAX = 103;

/**
 * NDJSON reader: feed it chunks, it calls `onLine` per complete non-empty line (UTF-8 safe across chunk splits).
 * Returns false once a line, or the unterminated rest, exceeds `maxBytes`; the caller must then close.
 */
export function lineReader(onLine: (line: string) => void, maxBytes = MAX_LINE_BYTES): (chunk: Uint8Array) => boolean {
  const dec = new TextDecoder();
  let buf = "";
  return (chunk) => {
    buf += dec.decode(chunk, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (Buffer.byteLength(line) > maxBytes) return false;
      if (line.trim()) onLine(line);
    }
    return Buffer.byteLength(buf) <= maxBytes;
  };
}

/** NDJSON writer with backpressure: queues what the socket didn't take; call `flush` from the socket's `drain`. */
export function socketWriter(s: Pick<Socket<unknown>, "write">, maxQueued = OUTBOX_MAX_BYTES) {
  const queue: Buffer[] = [];
  let queued = 0;
  const flush = () => {
    while (queue.length) {
      const head = queue[0]!;
      const n = Math.max(0, s.write(head));
      queued -= n;
      if (n < head.length) {
        queue[0] = head.subarray(n);
        return;
      }
      queue.shift();
    }
  };
  /** False when the outbox is full (nothing queued). */
  const send = (msg: unknown): boolean => {
    const b = Buffer.from(`${JSON.stringify(msg)}\n`);
    if (queued + b.length > maxQueued) return false;
    queue.push(b);
    queued += b.length;
    if (queue.length === 1) flush();
    return true;
  };
  return { send, flush };
}

/** What a handler gets besides its args: push events to this connection, and run cleanup when it closes. */
export interface HandlerContext {
  /** Identity of this connection, the same object for every request on it. */
  conn: object;
  push(event: HostEvent): void;
  onClose(fn: () => void): void;
}
export type HostHandler<V extends HostVerb> = (args: HostArgs<V>, ctx: HandlerContext) => HostResult<V> | Promise<HostResult<V>>;
export type HostHandlers = { [V in HostVerb]?: HostHandler<V> };

const STATUS: Record<CliError["reason"], number> = { invalid: 400, not_found: 404, conflict: 409, server: 500 };
const VERBS = new Set<string>(HOST_VERBS);

interface Conn {
  writer: ReturnType<typeof socketWriter>;
  read: (chunk: Uint8Array) => boolean;
  closers: (() => void)[];
  dead: boolean;
}

export interface ServeOptions {
  handlers: HostHandlers;
  /** Defaults to `hostSockPath()`. The caller has made sure no live host owns it: a leftover file is removed. */
  path?: string;
  log?: (line: string) => void;
}

/**
 * Listens on the unix socket (0600, parent dir 0700) and answers NDJSON requests `{ id, verb, args }` with
 * `{ type: "reply", id, ok, result | status+error }`. Malformed JSON and unknown verbs get an error reply; an oversize
 * line gets a 413 reply and the connection is closed. Handlers validate their own args (same-user trust, PLAN/10 §12).
 */
export function serveHost(opts: ServeOptions): { stop(): void; path: string } {
  const path = opts.path ?? hostSockPath();
  const log = opts.log ?? ((l: string) => console.error(l));
  if (Buffer.byteLength(path) > SOCK_PATH_MAX) {
    throw new Error(`host socket path is too long (${Buffer.byteLength(path)} bytes, max ${SOCK_PATH_MAX}): ${path}; use a shorter CLAUDE_MANAGER_HOME`);
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  chmodSync(dirname(path), 0o700);

  const reply = (c: Conn, msg: HostWireMessage) => c.writer.send(msg);
  const fail = (c: Conn, id: string | null, status: number, error: string) => reply(c, { type: "reply", id, ok: false, status, error });

  async function handle(s: Socket<Conn>, line: string) {
    const c = s.data;
    let req: { id?: unknown; verb?: unknown; args?: unknown };
    try {
      req = JSON.parse(line) as typeof req;
    } catch (err) {
      return fail(c, null, 400, `malformed JSON: ${(err as Error).message}`);
    }
    const id = typeof req?.id === "string" ? req.id : null;
    if (id === null) return fail(c, null, 400, "request needs a string id");
    if (typeof req.verb !== "string" || !VERBS.has(req.verb)) return fail(c, id, 400, `unknown verb ${JSON.stringify(req.verb)}`);
    const verb = req.verb as HostVerb;
    const handler = opts.handlers[verb] as HostHandler<HostVerb> | undefined;
    if (!handler) return fail(c, id, 501, `verb "${verb}" is not available on this host`);
    const args = req.args ?? {};
    if (typeof args !== "object" || args === null || Array.isArray(args)) return fail(c, id, 400, "args must be an object");
    const ctx: HandlerContext = {
      conn: c,
      push: (event) => {
        if (c.dead || reply(c, { type: "event", event })) return;
        log(`host socket: subscriber outbox over ${OUTBOX_MAX_BYTES} bytes; closing it`);
        s.end();
      },
      onClose: (fn) => (c.dead ? fn() : c.closers.push(fn)),
    };
    try {
      const result = await handler(args as HostArgs<HostVerb>, ctx);
      reply(c, { type: "reply", id, ok: true, result } as HostWireMessage);
    } catch (err) {
      // A stale brain etag carries 412 as its exit code (brain.store BRAIN_STALE_CODE) and a terminal-mode manager 501 (not
      // host-owned); every other CliError maps by reason.
      const status = err instanceof CliError ? (err.exitCode === 412 || err.exitCode === 429 || err.exitCode === 501 ? err.exitCode : STATUS[err.reason]) : 500;
      if (status === 500) log(`host socket: ${verb} failed: ${(err as Error).message}`);
      fail(c, id, status, (err as Error)?.message ?? String(err));
    }
  }

  const listen = (): UnixSocketListener<Conn> =>
    Bun.listen<Conn>({
      unix: path,
      socket: {
        open(s) {
          s.data = { writer: socketWriter(s), read: lineReader((line) => void handle(s, line)), closers: [], dead: false };
        },
        data(s, chunk) {
          if (s.data.dead || s.data.read(chunk)) return;
          fail(s.data, null, 413, `line over ${MAX_LINE_BYTES} bytes; closing the connection`);
          s.data.dead = true;
          s.end();
        },
        drain(s) {
          s.data.writer.flush();
        },
        close(s) {
          s.data.dead = true;
          for (const fn of s.data.closers.splice(0)) {
            try {
              fn();
            } catch (err) {
              log(`host socket: close handler failed: ${(err as Error).message}`);
            }
          }
        },
        error(_s, err) {
          log(`host socket: connection error: ${err.message}`);
        },
      },
    });

  let server: UnixSocketListener<Conn>;
  try {
    server = listen();
  } catch {
    // A leftover socket file from a dead host makes listen throw synchronously (test/bun.platform.test.ts B2).
    rmSync(path, { force: true });
    try {
      server = listen();
    } catch (err) {
      throw new Error(`listen on host socket ${path}: ${(err as Error).message}`, { cause: err });
    }
  }
  chmodSync(path, 0o600);
  return {
    path,
    stop() {
      server.stop(true);
      rmSync(path, { force: true });
    },
  };
}
