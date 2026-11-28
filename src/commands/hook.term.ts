import { closeSync, constants, mkdirSync, openSync, writeSync } from "node:fs";
import { join } from "node:path";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import { ensureHostDir, hostDir } from "../host/host.paths.ts";
import { safe } from "./hook.audit.ts";
import { readStdin } from "./hook.command.ts";

// PTY ledger (v0.6.2): `claude-manager hook term` turns the TUI's SubagentStart/SubagentStop/UserPromptSubmit/Stop/
// Notification hooks into one line each in `host/term/<managerId>.jsonl`, which src/host/workers.* reads.
// Fast path: no config, no sqlite, never the host socket, never starts the host.

export type TermEv = "subagent_start" | "subagent_stop" | "prompt" | "stop" | "notify";

/** One ledger line. `kind` = Notification `notification_type` (never the message text). */
export interface TermLine {
  ts: string;
  ev: TermEv;
  agent_id?: string;
  agent_type?: string;
  /** SubagentStop `agent_transcript_path` (SubagentStart has none, spike S6). */
  transcript?: string;
  kind?: string;
}

export const TERM_LINE_MAX_BYTES = 512;
const TRANSCRIPT_MAX_CHARS = 256; // with the other capped fields keeps a line under 512 B
const MANAGER_RE = /^[A-Za-z0-9_-]{1,100}$/;
const EVENTS: Record<string, TermEv> = {
  SubagentStart: "subagent_start", SubagentStop: "subagent_stop", UserPromptSubmit: "prompt", Stop: "stop", Notification: "notify",
};
type Env = Record<string, string | undefined>;

export const termLedgerPath = (managerId: string) => join(hostDir(), "term", `${managerId}.jsonl`);

/** The ledger line for one hook input, or null when the event is not ledgered. */
export function termLine(input: Record<string, unknown>, now = new Date()): TermLine | null {
  const ev = EVENTS[input.hook_event_name as string];
  if (!ev) return null;
  const line: TermLine = { ts: now.toISOString(), ev };
  if (ev === "notify") {
    const kind = safe(input.notification_type);
    return kind ? { ...line, kind } : line;
  }
  if (ev !== "subagent_start" && ev !== "subagent_stop") return line;
  const agentType = safe(input.agent_type);
  // ponytail: the internal SubagentStop (agent_type "", no SubagentStart, spike S6) is dropped by its empty type alone,
  // with no lookup of earlier starts; real workers always carry a type. A typeless real worker would need that lookup.
  if (ev === "subagent_stop" && !agentType) return null;
  const agentId = safe(input.agent_id);
  const t = input.agent_transcript_path;
  const transcript = ev === "subagent_stop" && typeof t === "string" && t && t.length <= TRANSCRIPT_MAX_CHARS ? t : undefined;
  return { ...line, ...(agentId ? { agent_id: agentId } : {}), ...(agentType ? { agent_type: agentType } : {}), ...(transcript ? { transcript } : {}) };
}

/** Appends one line (O_APPEND, file 0600, dirs 0700); throws on I/O errors or an oversized line. */
export function appendTermLine(managerId: string, line: TermLine): void {
  const text = `${JSON.stringify(line)}\n`;
  if (Buffer.byteLength(text) > TERM_LINE_MAX_BYTES) throw new Error(`term ledger line over ${TERM_LINE_MAX_BYTES} bytes`);
  mkdirSync(join(ensureHostDir(), "term"), { recursive: true, mode: 0o700 });
  const path = termLedgerPath(managerId);
  const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT, 0o600);
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

/** Ledgers one hook input for the host child named by `CLAUDE_MANAGER_HOST_SESSION`; does nothing without it. */
export function handleTerm(input: Record<string, unknown>, env: Env): void {
  const managerId = env[HOST_SESSION_ENV];
  if (!managerId) return;
  if (!MANAGER_RE.test(managerId)) throw new Error(`invalid ${HOST_SESSION_ENV}`);
  const line = termLine(input);
  if (line) appendTermLine(managerId, line);
}

/** `claude-manager hook term`. Prints nothing and always returns 0 (fail open); a failure is one stderr line. */
export async function runTermHook(): Promise<number> {
  try {
    const parsed: unknown = JSON.parse(await readStdin());
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new TypeError("stdin is not a JSON object");
    handleTerm(parsed as Record<string, unknown>, process.env);
  } catch (err) {
    // Name only: JSON.parse messages can quote the input.
    process.stderr.write(`claude-manager hook term: failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name}); continuing normally\n`);
  }
  return 0;
}
