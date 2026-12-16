import { open } from "node:fs/promises";
import type { WorkerRegistry } from "./workers.registry.ts";

// A worker (an in-process subagent of a chat manager) has no pid, so the process check never ends it, and its end event
// (the parent's tool_result of a sync call, the task notification of a background one) may be missed. Its own transcript
// (`<session>/subagents/agent-<id>.jsonl`) always tells: the last assistant or user line is an assistant message that stopped
// with `end_turn` (a later user line means it was revived by SendMessage and works again).

/** Bytes read from the end of a transcript: enough for the last turn, never the whole file. */
export const ENDED_TAIL_BYTES = 256 * 1024;

type Line = { type?: string; message?: { stop_reason?: string | null; content?: unknown } };

/** True when the transcript's last conversation line is a final assistant message. A missing or unreadable file is not an end. */
export async function transcriptEnded(path: string): Promise<boolean> {
  const fh = await open(path, "r").catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return null;
    throw new Error(`read worker transcript ${path}: ${err.message}`, { cause: err });
  });
  if (!fh) return false;
  let text: string;
  let midFile: boolean;
  try {
    const size = (await fh.stat()).size;
    const start = Math.max(0, size - ENDED_TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    const { bytesRead } = await fh.read(buf, 0, buf.length, start);
    text = buf.subarray(0, bytesRead).toString("utf8");
    midFile = start > 0;
  } finally {
    await fh.close();
  }
  const lines = text.split("\n");
  if (midFile) lines.shift(); // cut at the read start
  if (!text.endsWith("\n")) lines.pop(); // still being written
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    if (!l.includes('"assistant"') && !l.includes('"user"')) continue; // attachments, api-request lines
    let j: Line;
    try {
      j = JSON.parse(l) as Line;
    } catch {
      continue; // a damaged line: the one before it decides
    }
    if (j.type === "user") return false;
    if (j.type !== "assistant") continue;
    const blocks = Array.isArray(j.message?.content) ? (j.message!.content as { type?: string }[]) : [];
    return j.message?.stop_reason === "end_turn" && !blocks.some((b) => b.type === "tool_use");
  }
  return false;
}

/**
 * Ends every running worker of `workers` whose transcript says it finished (completed, by the host); a failed read is logged and
 * leaves that worker running. Async: the periodic process check starts it and does not wait. Returns how many ended.
 */
export async function endFinishedWorkers(workers: Pick<WorkerRegistry, "list" | "find" | "markControlled">, log: (line: string) => void): Promise<number> {
  const running = workers.list().filter((w) => w.status === "running" && w.transcriptPath);
  const ended = await Promise.all(running.map(async (w) => {
    try {
      return (await transcriptEnded(w.transcriptPath!)) ? w.taskId : null;
    } catch (err) {
      log(`worker end check failed: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }));
  // Re-checked after the reads: an end event may have come first.
  return ended.filter((id): id is string => id !== null && workers.find(id)?.status === "running" && workers.markControlled(id, "completed", "host")).length;
}
