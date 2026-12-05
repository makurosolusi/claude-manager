import { connect, createServer, type Server, type Socket as NetSocket } from "node:net";

// The host IPC on Windows: a named pipe through node:net (libuv uv_pipe) instead of Bun.listen/Bun.connect on an
// AF_UNIX socket, whose Windows poll path crashes Bun 1.4.x (a segfault freeing a closed socket; see feat/win-ci).
// The adapter gives host.socket.ts and host.client.ts the subset of Bun's socket API they use, so their logic is shared.
//
// Access: node:net cannot set a pipe's security descriptor, so the pipe keeps Windows' default one, which gives full
// control to the creating user, SYSTEM and Administrators and only read access to Everyone. Another user can open it
// read-only at most and so cannot send a request; nothing is pushed to a connection before it sent one.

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

/** How long a pipe name in use is retried, and how often. */
const PIPE_BUSY_RETRY_MS = 2000;
const PIPE_RETRY_STEP_MS = 50;

/** Listens on the pipe `path`. `ready` rejects when it cannot be created (another host holds the name). */
export function listenPipe<T>(path: string, h: HostSockHandlers<T>): { stop(): Promise<void>; ready: Promise<void> } {
  const conns = new Set<NetSocket>();
  const server: Server = createServer((sock) => {
    conns.add(sock);
    sock.on("close", () => conns.delete(sock));
    const s = wrap(sock, h); // always: `h.open?.(wrap(...))` would skip the wrap, and so every handler, without `open`
    h.open?.(s);
  });
  // A server that just stopped releases its pipe name a moment later (node closes asynchronously), so a name in use is
  // retried for a short while before it counts as another host's.
  const ready = new Promise<void>((resolve, reject) => {
    const deadline = Date.now() + PIPE_BUSY_RETRY_MS;
    const attempt = () => {
      server.once("error", (err: NodeJS.ErrnoException) => {
        if (err.code === "EADDRINUSE" && Date.now() < deadline) return void setTimeout(attempt, PIPE_RETRY_STEP_MS);
        reject(new Error(`listen on host pipe ${path}: ${err.message}`, { cause: err }));
      });
      server.listen(path, () => resolve());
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

/** Connects to the pipe `path`: resolves once connected (after `open`), rejects with the connect error. */
export function connectPipe<T>(path: string, h: HostSockHandlers<T>): Promise<HostSock<T>> {
  return new Promise((resolve, reject) => {
    const sock = connect(path);
    let opened = false;
    const s = wrap(sock, { ...h, error: (x, err) => (opened ? h.error?.(x, err) : reject(err)), close: (x) => opened && h.close?.(x) });
    sock.once("connect", () => {
      opened = true;
      h.open?.(s);
      resolve(s);
    });
  });
}
