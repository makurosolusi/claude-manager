import type { Socket } from "bun";

// NDJSON framing for the host socket, shared by the server (host.socket.ts) and the client (host.client.ts).

/** The longest line the host takes from a client; a longer one is rejected and the connection closed. */
export const MAX_LINE_BYTES = 1024 * 1024;
/**
 * Unsent bytes allowed per connection; a subscriber that falls this far behind is closed (it re-subscribes). It is also the longest line a
 * client reads: whatever the host may send must arrive. A spoken sentence of nine seconds is over 1 MiB as WAV in base64, and 1,000
 * characters read out by `speak` are about 9 MiB.
 */
export const OUTBOX_MAX_BYTES = 16 * 1024 * 1024;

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
