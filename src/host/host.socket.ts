import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import type { UnixSocketListener } from "bun";
import { CliError, REASON_STATUS } from "../cli.error.ts";
import { hostSockPath } from "./host.paths.ts";
import { checkKeyAcl, hostKeyPath, writeHostKey } from "./host.key.ts";
import { listenPipe, type HostSock, type HostSockHandlers } from "./host.pipe.ts";
import { lineReader, MAX_LINE_BYTES, OUTBOX_MAX_BYTES, socketWriter } from "./host.socket.io.ts";
import { HOST_VERBS, type HostArgs, type HostEvent, type HostResult, type HostVerb, type HostWireMessage } from "./host.types.ts";

/** sockaddr_un.sun_path is 104 bytes on macOS (108 on Linux), including the NUL. */
const SOCK_PATH_MAX = 103;

/** Why a unix socket cannot be bound at `path` (too long for sockaddr_un), or null. Checked before the host spawns or wires anything. */
export function sockPathProblem(path: string): string | null {
  const bytes = Buffer.byteLength(path);
  return bytes > SOCK_PATH_MAX ? `host socket path is too long (${bytes} bytes, max ${SOCK_PATH_MAX}): ${path}; use a shorter CLAUDE_MANAGER_HOME` : null;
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
 * Windows: a fresh host key for the pipe at `path`, written atomically, then refused unless only the owner, SYSTEM and
 * Administrators can read it (host.key.ts). serveHost runs after the live-host probe, so a running host's key is never
 * replaced.
 */
function verifiedHostKey(path: string): Buffer {
  const keyPath = hostKeyPath(path);
  const key = writeHostKey(keyPath);
  checkKeyAcl(keyPath);
  return key;
}

/**
 * Listens on the unix socket (0600, parent dir 0700) and answers NDJSON requests `{ id, verb, args }` with
 * `{ type: "reply", id, ok, result | status+error }`. Malformed JSON and unknown verbs get an error reply; an oversize
 * line gets a 413 reply and the connection is closed. Handlers validate their own args (same-user trust, PLAN/10 §12).
 */
export function serveHost(opts: ServeOptions): { stop(): void | Promise<void>; path: string; ready: Promise<void> } {
  const path = opts.path ?? hostSockPath();
  const log = opts.log ?? ((l: string) => console.error(l));
  const problem = sockPathProblem(path);
  if (problem) throw new Error(problem);
  const win = process.platform === "win32"; // a named pipe there: no directory, no file mode (host.pipe.ts)
  if (!win) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    chmodSync(dirname(path), 0o700);
  }

  const reply = (c: Conn, msg: HostWireMessage) => c.writer.send(msg);
  const fail = (c: Conn, id: string | null, status: number, error: string, code?: string) => reply(c, { type: "reply", id, ok: false, status, error, ...(code ? { code } : {}) });

  async function handle(s: HostSock<Conn>, line: string) {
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
      // host-owned), the task system being off 503, a dashboard-only verb without the dashboard key 403; every other CliError maps by reason.
      const status = err instanceof CliError ? (err.exitCode === 403 || err.exitCode === 412 || err.exitCode === 429 || err.exitCode === 501 || err.exitCode === 503 ? err.exitCode : REASON_STATUS[err.reason]) : 500;
      if (status === 500) log(`host socket: ${verb} failed: ${(err as Error).message}`);
      fail(c, id, status, (err as Error)?.message ?? String(err), err instanceof CliError ? err.code : undefined);
    }
  }

  const socket: HostSockHandlers<Conn> = {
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
  };
  if (win) return { path, ...listenPipe(path, socket, { key: verifiedHostKey(path), onReject: log }) };
  const listen = (): UnixSocketListener<Conn> => Bun.listen<Conn>({ unix: path, socket });

  let server: UnixSocketListener<Conn>;
  try {
    server = listen();
  } catch (first) {
    // A leftover socket file from a dead host makes listen throw synchronously (test/bun.platform.test.ts B2).
    log(`host socket: listen on ${path} failed (${(first as Error).message}); removing the socket file and retrying`);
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
    ready: Promise.resolve(),
  };
}
