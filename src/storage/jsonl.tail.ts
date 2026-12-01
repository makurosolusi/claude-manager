import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";

const CHUNK = 64 * 1024;
const NL = 10;

/** `next` is the byte offset to pass as `before` for the older page; absent at the start of the file. */
export interface TailPage<T> { items: T[]; next?: number }

export interface TailOptions<T> {
  /** Maps one line to a record, or null to skip it (torn or hand-edited lines). */
  parse: (line: string) => T | null;
  /** Keeps a parsed record; default keeps all. */
  match?: (r: T) => boolean;
  limit: number;
  /** Byte offset to scan backward from (default: end of file). */
  before?: number;
}

/**
 * Newest first from a JSONL file, scanning backward from byte offset `before` in CHUNK reads, so memory stays bounded.
 * ponytail: a rare filter scans the whole file backward; add an index if the log grows past a few MB.
 */
export function readTail<T>(path: string, o: TailOptions<T>): TailPage<T> {
  if (!existsSync(path)) return { items: [] };
  const fd = openSync(path, "r");
  try {
    let end = Math.min(o.before ?? Infinity, fstatSync(fd).size);
    let carry = Buffer.alloc(0);
    const items: T[] = [];
    for (;;) {
      const start = Math.max(0, end - CHUNK);
      const buf = Buffer.alloc(end - start);
      readSync(fd, buf, 0, buf.length, start);
      let data = Buffer.concat([buf, carry]); // bytes [start, start + data.length)
      for (;;) {
        let len = data.length;
        while (len && data[len - 1] === NL) len--;
        data = data.subarray(0, len);
        if (!len) break;
        const nl = data.lastIndexOf(NL);
        if (nl < 0 && start > 0) break; // the line starts in an earlier chunk
        const lineStart = nl + 1;
        const rec = o.parse(data.subarray(lineStart).toString("utf8"));
        data = data.subarray(0, Math.max(nl, 0));
        if (rec && (!o.match || o.match(rec))) {
          items.push(rec);
          if (items.length === o.limit) return { items, ...(start + lineStart > 0 ? { next: start + lineStart } : {}) };
        }
        if (nl < 0) break;
      }
      if (start === 0) break;
      carry = data;
      end = start;
    }
    return { items };
  } finally {
    closeSync(fd);
  }
}
