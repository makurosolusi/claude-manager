import { connect, createServer, type Server, type Socket as NetSocket } from "node:net";
import { IDENTITY_FAILED, nonce, proof, proofMatches } from "./host.key.ts";

// The host IPC on Windows: a named pipe through node:net (libuv uv_pipe) instead of Bun.listen/Bun.connect on an
// AF_UNIX socket, whose Windows poll path crashes Bun 1.4.x (a segfault freeing a closed socket; see feat/win-ci).
// The adapter gives host.socket.ts and host.client.ts the subset of Bun's socket API they use, so their logic is shared.
//
// Access: node:net cannot set a pipe's security descriptor, so the pipe keeps Windows' default one (full control to the
// creating user, SYSTEM and Administrators, read to Everyone). libuv already creates the first instance with
// FILE_FLAG_FIRST_PIPE_INSTANCE (a name in use is EADDRINUSE), but a user who creates the name before the host still owns
// it. So every connection starts with a mutual challenge over the host key (host.key.ts), before any request:
//   client: "CM1 <client nonce>"   host: "CM1 <HMAC(key, "server" + client nonce)> <host nonce>"
//   client: "<HMAC(key, "client" + host nonce)>"
// Either side drops the connection on a wrong answer; only then do the NDJSON requests start.

/** The part of a Bun socket the host code uses; a Bun `Socket<T>` satisfies it, and so does `wrap` below. */
export interface HostSock<T> {
  data: T;
  /** Bytes taken; 0 while the pipe wants a drain (the caller queues and retries from `drain`). */
  write(chunk: Uint8Array): number;
  end(): void;
}

/** Bun's socket handler shape, for a listener or a client. */
export interface HostSockHandlers<T> {
  open?(s: HostSock<T>): void;
  data?(s: HostSock<T>, chunk: Uint8Array): void;
  drain?(s: HostSock<T>): void;
  close?(s: HostSock<T>): void;
  error?(s: HostSock<T>, err: Error): void;
}

function wrap<T>(sock: NetSocket, h: HostSockHandlers<T>): HostSock<T> {
  let needDrain = false;
  const s: HostSock<T> = {
    data: undefined as T,
    write(chunk) {
      if (needDrain || sock.destroyed) return 0;
      needDrain = !sock.write(chunk);
      return chunk.length;
    },
    end: () => void sock.end(),
  };
  sock.on("data", (chunk: Buffer) => h.data?.(s, chunk));
  sock.on("drain", () => {
    needDrain = false;
    h.drain?.(s);
  });
  sock.on("error", (err) => h.error?.(s, err));
  sock.on("close", () => h.close?.(s));
  return s;
}

/** A handshake not finished within this long is dropped. */
const HANDSHAKE_MS = 5000;
/** Longest handshake line ("CM1" plus two 64-hex values). */
const HANDSHAKE_LINE_MAX = 256;

/**
 * One `\n`-terminated handshake line from `sock`, with the bytes after it as `rest`. The socket is paused again before
 * this resolves, so nothing that follows is emitted with no listener attached.
 */
function readLine(sock: NetSocket): Promise<{ line: string; rest: Buffer }> {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const done = (fn: () => void) => {
      sock.pause();
      sock.off("data", onData).off("close", onClose).off("error", onError);
      fn();
    };
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      const i = buf.indexOf(0x0a);
      if (i >= 0) return done(() => resolve({ line: buf.subarray(0, i).toString("latin1"), rest: buf.subarray(i + 1) }));
      if (buf.length > HANDSHAKE_LINE_MAX) done(() => reject(new Error(`handshake line over ${HANDSHAKE_LINE_MAX} bytes`)));
    };
    const onClose = () => done(() => reject(new Error("the other end closed the connection during the identity check")));
    const onError = (err: Error) => done(() => reject(err));
    sock.on("data", onData).on("close", onClose).on("error", onError);
    sock.resume();
  });
}

/** The host's side; resolves with the bytes after the client's answer. */
async function serverHandshake(sock: NetSocket, key: Buffer): Promise<Buffer> {
  const hello = /^CM1 ([0-9a-f]{64})$/.exec((await readLine(sock)).line);
  if (!hello) throw new Error("the client sent no identity challenge");
  const mine = nonce();
  sock.write(`CM1 ${proof(key, "server", hello[1]!).toString("hex")} ${mine}\n`);
  const answer = await readLine(sock);
  if (!proofMatches(key, "client", mine, answer.line)) throw new Error("the client does not know the host key");
  return answer.rest;
}

/** The client's side; resolves with the bytes after the host's answer. */
async function clientHandshake(sock: NetSocket, key: Buffer): Promise<Buffer> {
  const mine = nonce();
  sock.write(`CM1 ${mine}\n`);
  const reply = await readLine(sock);
  const m = /^CM1 ([0-9a-f]{64}) ([0-9a-f]{64})$/.exec(reply.line);
  if (!m || !proofMatches(key, "server", mine, m[1]!)) throw new Error(IDENTITY_FAILED);
  sock.write(`${proof(key, "client", m[2]!).toString("hex")}\n`);
  return reply.rest;
}

/** Wraps a connection that passed the handshake and hands it, and any bytes that came with the answer, to `h`. */
function start<T>(sock: NetSocket, h: HostSockHandlers<T>, rest: Buffer): HostSock<T> {
  const s = wrap(sock, h); // always: `h.open?.(wrap(...))` would skip the wrap, and so every handler, without `open`
  h.open?.(s);
  if (rest.length) h.data?.(s, rest);
  sock.resume();
  return s;
}

/** How long a pipe name in use is retried, and how often. */
const PIPE_BUSY_RETRY_MS = 2000;
const PIPE_RETRY_STEP_MS = 50;

/**
 * Listens on the pipe `path`; a connection reaches `h` only after it proved it knows `key`, else it is dropped and
 * `onReject` says why. `ready` rejects when the pipe cannot be created (another program holds the name).
 */
export function listenPipe<T>(path: string, h: HostSockHandlers<T>, o: { key: Buffer; onReject?: (why: string) => void }): { stop(): Promise<void>; ready: Promise<void> } {
  const conns = new Set<NetSocket>();
  const server: Server = createServer((sock) => {
    conns.add(sock);
    sock.on("close", () => conns.delete(sock));
    const timer = setTimeout(() => sock.destroy(), HANDSHAKE_MS);
    serverHandshake(sock, o.key).then(
      (rest) => (clearTimeout(timer), start(sock, h, rest)),
      (err: unknown) => {
        clearTimeout(timer);
        o.onReject?.(`host pipe: refused a connection: ${(err as Error).message}`);
        sock.destroy();
      },
    );
  });
  // A server that just stopped releases its pipe name a moment later (node closes asynchronously), so a name in use is
  // retried for a short while before it counts as another host's.
  const ready = new Promise<void>((resolve, reject) => {
    const deadline = Date.now() + PIPE_BUSY_RETRY_MS;
    server.once("listening", () => resolve()); // once, not per attempt: a retry must not pile up listeners
    const attempt = () => {
      server.once("error", (err: NodeJS.ErrnoException) => {
        if (err.code === "EADDRINUSE" && Date.now() < deadline) return void setTimeout(attempt, PIPE_RETRY_STEP_MS);
        reject(new Error(`listen on host pipe ${path}: ${err.message}`, { cause: err }));
      });
      server.listen(path);
    };
    attempt();
  });
  return {
    ready,
    // Resolves once the server and every connection closed: only then is the pipe name free again.
    stop() {
      const closed = [new Promise<void>((r) => server.close(() => r())), ...[...conns].map((sock) => new Promise<void>((r) => sock.once("close", () => r())))];
      for (const sock of conns) sock.destroy();
      return Promise.all(closed).then(() => undefined);
    },
  };
}

/**
 * Connects to the pipe `path` and checks that the other end knows `key`: resolves once both proofs passed (after
 * `open`), rejects with the connect error or IDENTITY_FAILED.
 */
export function connectPipe<T>(path: string, h: HostSockHandlers<T>, key: Buffer): Promise<HostSock<T>> {
  return new Promise((resolve, reject) => {
    const sock = connect(path);
    const fail = (err: Error) => {
      clearTimeout(timer);
      sock.destroy();
      reject(err);
    };
    const timer = setTimeout(() => fail(new Error(`${IDENTITY_FAILED} (no answer within ${HANDSHAKE_MS} ms)`)), HANDSHAKE_MS);
    sock.once("error", fail); // connect errors (ENOENT: no host); later ones go to `h.error`
    sock.once("connect", () => {
      clientHandshake(sock, key).then((rest) => {
        clearTimeout(timer);
        sock.off("error", fail);
        resolve(start(sock, h, rest));
      }, fail);
    });
  });
}
