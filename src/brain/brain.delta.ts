import { closeSync, openSync, readSync, statSync } from "node:fs";
import { loadConfigSync } from "../config/config.store.ts";
import { peerRow } from "../managers/peer.message.ts";
import { isSaid, toMessage } from "../managers/transcript.read.ts";
import { outsideMessageTurns } from "../peers/peers.turn.text.ts";
import { stripRef } from "../tasks/reply.line.ts";

/** Default raw window per call (spec §7.4 step 1). */
export const DELTA_MAX_BYTES = 24 * 1024;
/** Longest text kept per rendered turn; keeps one long answer from crowding out the rest of the window. */
const ROW_CHARS = 2000;
const NEWLINE = 0x0a;
const SKIP_CHUNK = 64 * 1024;

export interface DeltaOptions {
  maxBytes?: number;
  /** Include user text; defaults to the `storePromptText` setting. */
  showUserText?: boolean;
}

export interface Delta {
  text: string;
  /** Byte offset just after the last complete line handled; pass it back for the next call. */
  nextOffset: number;
  /** True when the window rendered at least one turn or tool row. */
  changed: boolean;
  lastAssistantText: string | null;
}

function readAt(fd: number, start: number, length: number): Buffer {
  const buf = Buffer.alloc(length);
  const n = readSync(fd, buf, 0, length, start);
  return n === length ? buf : buf.subarray(0, n);
}

/** Offset just after the next newline at or past `from`, or null when the file ends first. */
function skipLine(fd: number, from: number, size: number): number | null {
  for (let p = from; p < size; p += SKIP_CHUNK) {
    const i = readAt(fd, p, Math.min(SKIP_CHUNK, size - p)).indexOf(NEWLINE);
    if (i >= 0) return p + i + 1;
  }
  return null;
}

const clip = (s: string) => (s.length > ROW_CHARS ? `${s.slice(0, ROW_CHARS)}...` : s);

/**
 * Renders the transcript entries after byte `offset` as compact text: `user:` / `assistant:` turns and `[tool] Name` rows.
 * Reads at most `maxBytes` of complete lines (a line larger than that is skipped), so a huge file is never loaded whole.
 * When more than `maxBytes` is pending it reads the newest window and moves the offset to its end; the older part is
 * skipped and noted as "(earlier N KB skipped)" at the top of the text.
 */
export function readDelta(path: string, offset: number, opts: DeltaOptions = {}): Delta {
  const maxBytes = opts.maxBytes ?? DELTA_MAX_BYTES;
  const showUserText = opts.showUserText ?? loadConfigSync().storePromptText ?? true;
  const fd = openSync(path, "r");
  try {
    const size = statSync(path).size;
    const from0 = Math.min(Math.max(0, offset), size);
    let start = from0;
    let buf = readAt(fd, start, Math.min(maxBytes, size - start));
    if (size - from0 > maxBytes) {
      // More than a window is pending: read the newest window, from the first whole line in it, so the brain reflects the latest state.
      const tail = readAt(fd, size - maxBytes, maxBytes);
      const nl = tail.indexOf(NEWLINE);
      if (nl >= 0) {
        start = size - maxBytes + nl + 1;
        buf = tail.subarray(nl + 1);
      }
    }
    const skipped = start - from0;
    const end = buf.lastIndexOf(NEWLINE) + 1;
    let next = start + end;
    if (end === 0 && buf.length === maxBytes) next = skipLine(fd, start + buf.length, size) ?? start; // oversized line
    const rows: string[] = [];
    const keep = outsideMessageTurns(); // judged on the real text, also when the owner's words are left out
    let last: string | null = null;
    let from = 0;
    while (from < end) {
      const nl = buf.indexOf(NEWLINE, from);
      const line = buf.subarray(from, nl).toString("utf8");
      const lineStart = start + from;
      from = nl + 1;
      if (!line.trim()) continue;
      let msg;
      try {
        msg = toMessage(JSON.parse(line), lineStart, true);
      } catch {
        continue; // a bad line renders nothing; the offset still moves past it
      }
      if (!msg || !isSaid(msg) || !keep(msg)) continue;
      if (msg.role === "user") {
        if (!showUserText) continue;
        const peer = peerRow(msg.text);
        if (msg.text) rows.push(clip(peer ?? `user: ${stripRef(msg.text)}`));
        continue;
      }
      if (msg.text) {
        rows.push(`assistant: ${clip(msg.text)}`);
        last = msg.text;
      }
      for (const t of msg.tools) rows.push(`[tool] ${t}`);
    }
    const note = skipped > 0 && rows.length ? [`(earlier ${Math.ceil(skipped / 1024)} KB skipped)`] : [];
    return { text: [...note, ...rows].join("\n"), nextOffset: next, changed: rows.length > 0, lastAssistantText: last };
  } finally {
    closeSync(fd);
  }
}
