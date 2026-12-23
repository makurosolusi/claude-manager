import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { withoutLabels } from "../attachments/picture.marks.ts";
import { isDeliveredPrompt } from "../policy/policy.orders.detect.ts";

/** How much of the transcript's end is read to find the owner's last message. */
export const OWNER_TAIL_BYTES = 128 * 1024;
/** The owner's text is cut to this many characters (a language check needs no more). */
const OWNER_TEXT_MAX = 1000;

const textOf = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return withoutLabels(content).map((b) => (b && typeof b === "object" && (b as { type?: unknown }).type === "text" ? String((b as { text?: unknown }).text ?? "") : "")).join(" ");
};

interface Row {
  type?: unknown;
  isMeta?: unknown;
  isCompactSummary?: unknown;
  origin?: { kind?: unknown };
  message?: { content?: unknown };
}

/** A "user" row Claude Code or the host wrote: none of its words are the owner's. */
const machineRow = (row: Row, text: string): boolean =>
  row.isMeta === true || row.isCompactSummary === true || (row.origin !== undefined && row.origin.kind !== "human") || isDeliveredPrompt(text);

/**
 * The text of the owner's last message (not a tool result or a machine-written row) in the tail of a Claude Code
 * transcript, or "" when there is none, the file is missing or unreadable (the check then has no owner language).
 */
export function lastOwnerText(transcript: string): string {
  let fd = -1;
  try {
    fd = openSync(transcript, "r");
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - OWNER_TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString("utf8").split("\n");
    if (start > 0) lines.shift(); // the first line may be cut
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i]!.includes('"user"')) continue;
      let row: Row;
      try {
        row = JSON.parse(lines[i]!);
      } catch {
        continue; // a half-written last line: look further back
      }
      if (row.type !== "user") continue;
      const text = textOf(row.message?.content).trim();
      if (text && !machineRow(row, text)) return text.slice(0, OWNER_TEXT_MAX);
    }
    return "";
  } catch {
    return ""; // advisory check: no transcript, no language to compare
  } finally {
    if (fd >= 0) closeSync(fd);
  }
}
