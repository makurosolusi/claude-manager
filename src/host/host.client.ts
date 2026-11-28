import type { Socket } from "bun";
import { hostSockPath } from "./host.paths.ts";
import { lineReader, socketWriter } from "./host.socket.ts";
import type { HostCall, HostEvent, HostWireMessage, PingResult } from "./host.types.ts";

export const HOST_CALL_TIMEOUT_MS = 5000;

/** The host can't be reached: no socket (ENOENT), nobody listening (ECONNREFUSED), timeout, or a start that failed. `cause` holds the original error. */
export class HostDownError extends Error {
  override name = "HostDownError";
}

/** The host answered with an error reply; `status` is HTTP-like (400, 404, 409, 413, 500, 501). */
export class HostCallError extends Error {
  override name = "HostCallError";
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export interface CallOptions {
  timeoutMs?: number;
  /** Defaults to `hostSockPath()`. */
  path?: string;
}

const connectFailed = (path: string, err: unknown) =>
  new HostDownError(`claude-manager host is not running (${path}): ${(err as NodeJS.ErrnoException)?.code ?? (err as Error)?.message}`, { cause: err });

function parse(line: string): HostWireMessage {
  try {
    return JSON.parse(line) as HostWireMessage;
  } catch (err) {
    throw new Error(`host sent malformed JSON: ${(err as Error).message}`, { cause: err });
  }
}

/** One request/reply over a fresh connection. Typed results: `hostCall<HostResult<"ping">>({ verb: "ping", args: {} })`. */
export function hostCall<T = unknown>(req: HostCall, opts: CallOptions = {}): Promise<T> {
  const path = opts.path ?? hostSockPath();
  const timeoutMs = opts.timeoutMs ?? HOST_CALL_TIMEOUT_MS;
  const id = crypto.randomUUID();
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let sock: Socket<undefined> | undefined;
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
        msg = parse(line);
      } catch (err) {
        return done(() => reject(err));
      }
      if (msg.type !== "reply" || (msg.id !== id && msg.id !== null)) return;
      done(() => (msg.ok ? resolve(msg.result as T) : reject(new HostCallError(msg.error, msg.status))));
    });
    Bun.connect({
      unix: path,
      socket: {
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
      },
    }).catch((err: unknown) => done(() => reject(connectFailed(path, err))));
  });
}

/** `ping`, or null when the host is down. Any other failure throws. */
export async function pingHost(opts: CallOptions = {}): Promise<PingResult | null> {
  try {
    return await hostCall<PingResult>({ verb: "ping", args: {} }, opts);
  } catch (err) {
    if (err instanceof HostDownError) return null;
    throw err;
  }
}

export interface SubscribeOptions {
  path?: string;
  /** Connect failure, error reply or bad line. Default: printed to stderr. */
  onError?(err: Error): void;
  /** The connection ended (host stopped, or we unsubscribed). */
  onClose?(): void;
}

/** Subscribes to one manager's events on a dedicated connection; returns the unsubscribe function (closes it). */
export function hostSubscribe(managerId: string, onEvent: (event: HostEvent) => void, opts: SubscribeOptions = {}): () => void {
  const path = opts.path ?? hostSockPath();
  const onError = opts.onError ?? ((err: Error) => console.error(`host subscribe ${managerId}: ${err.message}`));
  let sock: Socket<undefined> | undefined;
  let closed = false;
  const read = lineReader((line) => {
    let msg: HostWireMessage;
    try {
      msg = parse(line);
    } catch (err) {
      return onError(err as Error);
    }
    if (msg.type === "event") onEvent(msg.event);
    else if (!msg.ok) onError(new HostCallError(msg.error, msg.status));
  });
  let writer: ReturnType<typeof socketWriter> | undefined;
  Bun.connect({
    unix: path,
    socket: {
      open(s) {
        sock = s;
        if (closed) return void s.end();
        writer = socketWriter(s);
        writer.send({ id: crypto.randomUUID(), verb: "subscribe", args: { managerId } });
      },
      data(s, chunk) {
        if (read(chunk)) return;
        onError(new Error(`host event for ${managerId} is over the line limit`));
        s.end();
      },
      drain() {
        writer?.flush();
      },
      close() {
        opts.onClose?.();
      },
    },
  }).catch((err: unknown) => onError(connectFailed(path, err)));
  return () => {
    closed = true;
    sock?.end();
  };
}
