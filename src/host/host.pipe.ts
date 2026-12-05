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

/** Listens on the pipe `path`. `ready` rejects when it cannot be created (another host holds the name). */
export function listenPipe<T>(path: string, h: HostSockHandlers<T>): { stop(): void; ready: Promise<void> } {
  const conns = new Set<NetSocket>();
  const server: Server = createServer((sock) => {
    conns.add(sock);
    sock.on("close", () => conns.delete(sock));
    h.open?.(wrap(sock, h));
  });
  const ready = new Promise<void>((resolve, reject) => {
    server.once("error", (err) => reject(new Error(`listen on host pipe ${path}: ${err.message}`, { cause: err })));
    server.listen(path, () => resolve());
  });
  return {
    ready,
    stop() {
      server.close();
      for (const sock of conns) sock.destroy();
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
