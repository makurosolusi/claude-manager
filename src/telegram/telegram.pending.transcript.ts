// Reads a manager's session transcript (jsonl) for the answer to one owner message, so a reply written while the host was
// frozen or restarting is still found. Read only, async, and bounded to the file's tail.
import { saidBlocks } from "../managers/said.blocks.ts";
import { takeMarks } from "../managers/topic.mark.ts";

/** The last bytes of a transcript that are scanned; an owner message older than that is treated as unanswered. */
export const TRANSCRIPT_TAIL_BYTES = 4 * 1024 * 1024;

interface Line { type?: string; uuid?: string; isSidechain?: boolean; message?: { content?: unknown } }

/** One transcript line, or null for a line that is not a JSON object (the tail may start mid-line). */
function parseLine(raw: string): Line | null {
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === "object" ? (v as Line) : null;
  } catch {
    return null; // a cut first line of the tail, or a partly written last line: not part of any answer
  }
}

const blocks = (c: unknown): { type?: string; text?: string }[] => (Array.isArray(c) ? (c as { type?: string; text?: string }[]) : []);

/** A user line that starts a turn (not a tool result handed back to the assistant). */
const startsTurn = (l: Line) => l.type === "user" && !l.isSidechain && !(blocks(l.message?.content).length > 0 && blocks(l.message?.content).every((b) => b.type === "tool_result"));

/**
 * The assistant's non-empty text messages written after the user line `uuid` and before the next turn; null when that
 * line is not in the scanned tail (so the caller can tell "no such message" from "not answered yet").
 */
export async function answerAfter(path: string, uuid: string, maxBytes = TRANSCRIPT_TAIL_BYTES): Promise<string[] | null> {
  const file = Bun.file(path);
  if (!(await file.exists())) return null;
  const text = await file.slice(Math.max(0, file.size - maxBytes), file.size).text();
  let found = false;
  const msgs: string[] = [];
  for (const raw of text.split("\n")) {
    const l = raw ? parseLine(raw) : null;
    if (!l) continue;
    if (l.uuid === uuid && l.type === "user") {
      found = true;
      msgs.length = 0;
    } else if (found && startsTurn(l)) break;
    else if (found && l.type === "assistant" && !l.isSidechain) {
      for (const b of saidBlocks(l)) {
        const said = b.type === "text" ? takeMarks(b.text ?? "").text.trim() : "";
        if (said) msgs.push(said);
      }
    }
  }
  return found ? msgs : null;
}
