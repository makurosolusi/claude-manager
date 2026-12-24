import { closeSync, openSync, readFileSync, rmSync } from "node:fs";
import { baseIndex, dataStart, openPiece, plan, readIndex } from "./parts.format.ts";
import { mb, type UpdateProgress } from "./update.progress.ts";
import { writeAll } from "./write.all.ts";

// Rebuilds a release binary from its `.parts` asset and the installed file, by range requests. Any failure throws one
// plain reason; the caller then downloads the full file. Nothing here proves the result: the caller checks its sha256.

const INDEX_FIRST_BYTES = 256 * 1024;
const PARALLEL = 4;

/** GET with a Range header; the caller's `get` keeps the release host and redirect rules. */
export type RangeGet = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;

/** Bytes `start`..`end` (inclusive, clipped to the file's end) and the file's size; anything but that exact answer throws. */
async function range(get: RangeGet, url: string, start: number, end: number, signal: AbortSignal, onBytes?: (n: number) => void): Promise<{ bytes: Buffer; size: number }> {
  const res = await get(url, { headers: { range: `bytes=${start}-${end}` }, signal });
  const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get("content-range") ?? "");
  const size = Number(m?.[3]);
  const last = Math.min(end, size - 1);
  if (res.status !== 206 || !m || Number(m[1]) !== start || Number(m[2]) !== last || last < start) {
    await res.body?.cancel();
    throw new Error(`the server did not answer the range request (HTTP ${res.status})`);
  }
  const bytes = Buffer.allocUnsafe(last - start + 1);
  let done = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    if (done + chunk.byteLength > bytes.length) throw new Error("the server sent more than the range asked for");
    bytes.set(chunk, done);
    done += chunk.byteLength;
    onBytes?.(chunk.byteLength); // per chunk: a long range on a slow line must not look stalled
  }
  if (done !== bytes.length) throw new Error("the server sent a short range");
  return { bytes, size };
}

/**
 * Writes the binary described by `url` (a `.parts` asset) to `path`, reusing the pieces `base` has (none without it),
 * and returns the sha256 of what was written. On failure `path` is removed.
 */
export async function rebuildFromParts(url: string, base: string | undefined, path: string, get: RangeGet, ui?: UpdateProgress): Promise<string> {
  const abort = new AbortController();
  let fd: number | undefined;
  let failed: unknown;
  try {
    const first = await range(get, url, 0, INDEX_FIRST_BYTES - 1, abort.signal);
    const from = dataStart(first.bytes);
    let head = first.bytes;
    if (head.length < from) head = Buffer.concat([head, (await range(get, url, head.length, from - 1, abort.signal)).bytes]);
    const index = readIndex(head);
    if (index.pieces.reduce((n, p) => n + p.packed, from) !== first.size) throw new Error("the parts file is not the size its index says");

    const old = base === undefined ? Buffer.alloc(0) : readFileSync(base);
    const { slots, ranges } = plan(index, baseIndex(old), from);
    const wanted = ranges.reduce((n, r) => n + r.end - r.start + 1, 0);
    ui?.step(`Downloading the changes (${mb(wanted)} MB of ${mb(index.total)} MB)`);

    let fetched = 0;
    const fetchRange = async (i: number) => {
      const { bytes } = await range(get, url, ranges[i]!.start, ranges[i]!.end, abort.signal, (n) => ui?.download((fetched += n), wanted));
      return bytes;
    };
    const window: Promise<Buffer>[] = [];
    let next = 0;
    const fill = () => {
      while (window.length < PARALLEL && next < ranges.length) {
        const running = fetchRange(next++);
        // The first failure stops the other requests; it is what gets thrown, not their aborts.
        running.catch((err: unknown) => {
          failed ??= err;
          abort.abort();
        });
        window.push(running);
      }
    };

    const hasher = new Bun.CryptoHasher("sha256");
    fd = openSync(path, "w");
    fill();
    for (let i = 0; i < index.pieces.length; i++) {
      const piece = index.pieces[i]!;
      const slot = slots[i]!;
      let bytes: Uint8Array;
      if (slot.range === undefined) bytes = old.subarray(slot.at, slot.at + piece.raw);
      else {
        const r = ranges[slot.range]!;
        const data = await window[0]!;
        bytes = openPiece(data.subarray(slot.at - r.start, slot.at - r.start + piece.packed), piece);
        if (i === r.last) {
          window.shift();
          fill();
        }
      }
      writeAll(fd, bytes);
      hasher.update(bytes);
    }
    return hasher.digest("hex");
  } catch (err) {
    rmSync(path, { force: true });
    throw failed ?? err;
  } finally {
    abort.abort();
    if (fd !== undefined) closeSync(fd);
    ui?.endDownload();
  }
}
