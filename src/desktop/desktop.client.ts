import { connect, type Socket } from "node:net";
import { desktopSocketPath } from "./desktop.install.ts";
import type { Reason } from "./desktop.types.ts";

// The dashboard's side of the helper socket (docs/plans/desktop-build-t2081.md, section 3): each frame is a 4-byte
// big-endian length plus UTF-8 JSON. Connecting starts the helper (launchd socket activation). A call is never retried.

export const FRAME_MAX = 8 * 1024 * 1024;
export const CALL_TIMEOUT_MS = {
  hello: 3000, grants: 3000, "ask-grant": 3000, see: 5000, probe: 2000, act: 9000, frame: 3000, card: 2000, "card-close": 2000, stop: 1000, resume: 1000, quit: 1000,
} as const;
export type HelperMethod = keyof typeof CALL_TIMEOUT_MS;

export type HelperEvent =
  | { ev: "owner" }
  | { ev: "stop" }
  | { ev: "screen"; locked: boolean }
  | { ev: "grants"; ax: boolean; screen: boolean }
  | { ev: "card"; ask: string; yes: boolean }
  | { ev: "gone" };

/** A refused or failed call; `typed` is how many characters were typed before it stopped. */
export class HelperError extends Error {
  constructor(public code: Reason, message: string, public typed?: number) {
    super(message);
    this.name = "HelperError";
  }
}

export interface Helper {
  /** The reply without `id` and `ok`. */
  call<T = Record<string, unknown>>(m: HelperMethod, fields?: Record<string, unknown>): Promise<T>;
  close(): void;
}

export interface ClientDeps {
  path?: string;
  timeouts?: Partial<Record<HelperMethod, number>>;
}

interface Pending {
  resolve: (reply: any) => void;
  reject: (err: HelperError) => void;
}

export function connectHelper(onEvent: (event: HelperEvent) => void, deps: ClientDeps = {}): Promise<Helper> {
  const path = deps.path ?? desktopSocketPath();
  const socket: Socket = connect(path);
  const pending = new Map<string, Pending>();
  let buffer = Buffer.alloc(0);
  let seq = 0;
  let closed = false;

  const end = (why: string, dropped: boolean) => {
    if (closed) return;
    closed = true;
    socket.destroy();
    for (const p of pending.values()) p.reject(new HelperError("helper", why));
    pending.clear();
    if (dropped) onEvent({ ev: "gone" });
  };

  const receive = (body: string) => {
    let msg: any;
    try {
      msg = JSON.parse(body);
    } catch (err) {
      return end(`the Desktop helper sent broken JSON: ${(err as Error).message}`, true);
    }
    if (typeof msg?.ev === "string") return onEvent(msg as HelperEvent);
    const id = String(msg?.id);
    const call = pending.get(id);
    if (!call) return; // a reply that came after its timeout
    pending.delete(id);
    const { id: _id, ok, ...reply } = msg;
    if (ok === true) call.resolve(reply);
    else call.reject(new HelperError(reply.code ?? "helper", reply.message ?? "the Desktop helper refused", reply.typed));
  };

  socket.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (!closed && buffer.length >= 4) {
      const length = buffer.readUInt32BE(0);
      if (length > FRAME_MAX) return end(`the Desktop helper sent a frame of ${length} bytes, over the ${FRAME_MAX} limit`, true);
      if (buffer.length < 4 + length) return;
      const body = buffer.toString("utf8", 4, 4 + length);
      buffer = buffer.subarray(4 + length);
      receive(body);
    }
  });

  const send = <T>(id: string, m: HelperMethod, fields: Record<string, unknown>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (closed) return reject(new HelperError("helper", `${m}: the connection to the Desktop helper is closed`));
      const body = Buffer.from(JSON.stringify({ ...fields, id, m }));
      if (body.length > FRAME_MAX) return reject(new HelperError("bad-input", `${m}: the request is over ${FRAME_MAX} bytes`));
      const timeout = deps.timeouts?.[m] ?? CALL_TIMEOUT_MS[m];
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new HelperError("helper", `the Desktop helper did not answer ${m} within ${timeout} ms`));
      }, timeout);
      pending.set(id, {
        resolve: (reply) => (clearTimeout(timer), resolve(reply)),
        reject: (err) => (clearTimeout(timer), reject(err)),
      });
      const head = Buffer.alloc(4);
      head.writeUInt32BE(body.length);
      socket.write(Buffer.concat([head, body]));
    });

  const helper: Helper = {
    call: <T>(m: HelperMethod, fields: Record<string, unknown> = {}) => send<T>(String(++seq), m, fields),
    close: () => end("the connection to the Desktop helper was closed", false),
  };

  return new Promise<Helper>((resolve, reject) => {
    let open = false;
    socket.on("connect", () => {
      open = true;
      resolve(helper);
    });
    socket.on("error", (err) => {
      if (open) return end(`the connection to the Desktop helper failed: ${err.message}`, true);
      closed = true;
      reject(new HelperError("helper", `cannot connect to the Desktop helper at ${path}: ${err.message}`));
    });
    socket.on("close", () => end("the Desktop helper closed the connection", true));
  });
}
