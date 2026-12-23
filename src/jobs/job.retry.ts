import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ManagerRecord } from "../host/manager.record.ts";
import { READ_ONLY_TOOLS, TRANSIENT } from "../host/turn.error.classify.ts";
import { findTranscript } from "../managers/transcript.read.ts";

// Whether a failed job run may be tried once more by itself: the cause must be a passing one, and the run must certainly
// have changed nothing. Anything unsure is a no.

export const RETRY_WAIT_MS = 5 * 60_000;
/** A transcript past this size is not read: unsure. */
const TRANSCRIPT_MAX_BYTES = 8 * 1024 * 1024;
/** A hand-off changes nothing itself; what the helper did is read from its own transcript. */
const HAND_OFF_TOOLS: ReadonlySet<string> = new Set(["Agent", "Task"]);
const REFUSED = /^\s*(?:claude-manager(?: sleep mode)?: |This node is unattended|The owner did not answer within|The owner is asleep until |Permission to use |The user doesn't want to )/;
/** Ways a session ends that are nobody's decision and say nothing about the job. */
const PASSING_EXITS: ReadonlySet<string> = new Set(["crash", "host-restart", "host-stop", "connection", "restart"]);

/** True when the session failed for a reason that is likely gone later; a stop, a budget cut or a refused request is not. */
export function passingFailure(rec: ManagerRecord): boolean {
  const exit = rec.exit;
  if (rec.ownerStopHeld || exit?.reason === "owner" || exit?.reason === "budget" || exit?.cut?.by === "owner" || exit?.problem === "signed-out") return false;
  if (rec.lastError) return TRANSIENT.has(rec.lastError.class) || rec.lastError.class === "exit";
  return !!exit && PASSING_EXITS.has(exit.reason);
}

interface Block { type?: string; name?: string; is_error?: boolean; content?: unknown }

const textOf = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((b: { text?: string }) => b?.text ?? "").join("\n") : "";

/** The hand-offs of one transcript file, or null when it holds a change, a refusal or a line that can't be read. */
function handOffs(path: string): number | null {
  if (statSync(path).size > TRANSCRIPT_MAX_BYTES) return null;
  let count = 0;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let content: unknown;
    try {
      content = (JSON.parse(line) as { message?: { content?: unknown } }).message?.content;
    } catch {
      return null; // a torn or foreign line may hide a tool call
    }
    for (const b of Array.isArray(content) ? (content as Block[]) : []) {
      if (b.type === "tool_result" && b.is_error && REFUSED.test(textOf(b.content))) return null;
      if (b.type !== "tool_use") continue;
      if (HAND_OFF_TOOLS.has(b.name ?? "")) count++;
      else if (!READ_ONLY_TOOLS.has(b.name ?? "")) return null;
    }
  }
  return count;
}

/** True only when the session's transcript, and one for every helper it handed off to, show nothing but reading. */
export function changedNothing(sessionId: string, log: (line: string) => void): boolean {
  try {
    const main = findTranscript(sessionId);
    if (!main) return false;
    const dir = join(dirname(main), sessionId, "subagents");
    const helpers = existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".jsonl")) : [];
    let asked = 0;
    for (const path of [main, ...helpers.map((f) => join(dir, f))]) {
      const n = handOffs(path);
      if (n === null) return false;
      asked += n;
    }
    return helpers.length >= asked;
  } catch (err) {
    log(`job session ${sessionId}: no retry, its transcript could not be read: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}
