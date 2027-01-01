import { hostKeyPath, IDENTITY_FAILED, readHostKey } from "./host.key.ts";
import { hostSockPath } from "./host.paths.ts";
import { connectPipe, type HostSock, type HostSockHandlers } from "./host.pipe.ts";
import { lineReader, OUTBOX_MAX_BYTES, socketWriter } from "./host.socket.io.ts";
import type { HostCall, HostWireMessage } from "./host.types.ts";

// One question to the host and its answer. Apart from host.client.ts, whose per-verb waits load the chat process and the config
// with it (some 30 ms): a hook that asks once on every worker start cannot afford that.

/** The host can't be reached: no socket (ENOENT), nobody listening (ECONNREFUSED), timeout, or a start that failed. `cause` holds the original error. */
export class HostDownError extends Error {
  override name = "HostDownError";
}

/** The host answered with an error reply; `status` is HTTP-like (400, 404, 409, 413, 500, 501). */
export class HostCallError extends Error {
  override name = "HostCallError";
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

/** Connection failures: the request never reached a host, so retrying it can't run it twice. */
const refused = new WeakSet<Error>();
export const wasRefused = (err: unknown): boolean => err instanceof Error && refused.has(err);

/** A connection to the host: the unix socket, or on Windows the named pipe, after the key check (host.pipe.ts). */
export async function connectHost(path: string, socket: HostSockHandlers<undefined>): Promise<unknown> {
  if (process.platform !== "win32") return Bun.connect({ unix: path, socket });
  const key = readHostKey(hostKeyPath(path));
  // No key: no host has started for this state dir. ENOENT, like a missing socket file, reads as "not running".
  if (!key) throw Object.assign(new Error(`no host key at ${hostKeyPath(path)}`), { code: "ENOENT" });
  return connectPipe(path, socket, key);
}

export const connectFailed = (path: string, err: unknown) => {
  if ((err as Error)?.message?.startsWith(IDENTITY_FAILED)) return new HostDownError(`claude-manager ${(err as Error).message} (${path})`, { cause: err }); // a pipe whose owner can't prove the key: not ours, so not "not running"
  const down = new HostDownError(`claude-manager host is not running (${path}): ${(err as NodeJS.ErrnoException)?.code ?? (err as Error)?.message}`, { cause: err });
  refused.add(down);
  return down;
};

export function parseWire(line: string): HostWireMessage {
  let msg: unknown;
  try {
    msg = JSON.parse(line);
  } catch (err) {
    throw new Error(`host sent malformed JSON: ${(err as Error).message}`, { cause: err });
  }
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) throw new Error("host sent a broken answer: not an object");
  return msg as HostWireMessage;
}

/** One request/reply over a fresh connection, without a second try. `path` defaults to `hostSockPath()`. */
export function hostCallOnce<T>(req: HostCall, opts: { timeoutMs: number; path?: string }): Promise<T> {
  const path = opts.path ?? hostSockPath();
  const { timeoutMs } = opts;
  const id = crypto.randomUUID();
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let sock: HostSock<undefined> | undefined;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock?.end();
      fn();
    };
    const timer = setTimeout(
      () => done(() => reject(new HostDownError(`claude-manager host did not answer "${req.verb}" within ${timeoutMs} ms (${path})`))),
      timeoutMs,
    );
    let writer: ReturnType<typeof socketWriter> | undefined;
    const read = lineReader((line) => {
      let msg: HostWireMessage;
      try {
        msg = parseWire(line);
      } catch (err) {
        return done(() => reject(err));
      }
      if (msg.type !== "reply" || (msg.id !== id && msg.id !== null)) return;
      done(() => (msg.ok ? resolve(msg.result as T) : reject(new HostCallError(msg.error, msg.status, msg.code))));
    }, OUTBOX_MAX_BYTES);
    connectHost(path, {
      open(s) {
        sock = s;
        writer = socketWriter(s);
        writer.send({ id, verb: req.verb, args: req.args });
      },
      data(_s, chunk) {
        if (!read(chunk)) done(() => reject(new Error(`host reply to "${req.verb}" is over the line limit`)));
      },
      drain() {
        writer?.flush();
      },
      close() {
        done(() => reject(new HostDownError(`claude-manager host closed the connection before answering "${req.verb}"`)));
      },
    }).catch((err: unknown) => done(() => reject(connectFailed(path, err))));
  });
}
