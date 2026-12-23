import { withoutBriefing } from "../control/message.mark.ts";
import { parsePeer } from "../managers/peer.message.ts";
import { toMessage } from "../managers/transcript.read.ts";
import { MESSAGE_TURN_HEAD, outsideMessageTurns } from "../peers/peers.turn.text.ts";
import { APP_MARK } from "../policy/policy.orders.delivered.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { TELEGRAM_LABEL } from "../telegram/telegram.label.ts";

// What of a transcript may be searched: the owner's own words and the managers' answers. Never tool output, thinking, app notes,
// commands, workers' reports, nor another person's words (a message turn is left out whole, with the answer that repeats them).

/** One message for the index: secrets masked. `near`: the owner's message it belongs to. */
export interface Said { id: string; near: string | null; role: "user" | "assistant"; ts: number; text: string }

/** Where the reading of one chat stands between two steps. */
export interface SaidState { near: string | null; /** Inside a message turn: nothing counts until the next turn. */ outside: boolean }
export const SAID_START: SaidState = { near: null, outside: false };

/** User turns only the machine wrote: notifications, reminders, slash commands and their output, a summary of an earlier chat, an interrupt. */
const MACHINE = /^\s*(?:<(?:task-notification|system-reminder|local-command-|command-|bash-|cross-session|teammate-message|agent-message)|This session is being continued from a previous conversation|\[Request interrupted by user)/;
const REMINDERS = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

/** The owner's own words in a user turn; null when it holds none. */
function ownWords(text: string): string | null {
  if (text.startsWith(APP_MARK)) return text.startsWith(TELEGRAM_LABEL) ? text.split("\n").filter((l) => !l.startsWith(APP_MARK)).join("\n").trim() || null : null;
  if (MACHINE.test(text) || parsePeer(text)) return null;
  return text.replace(REMINDERS, "").trim() || null;
}

// Raw markers: inside JSON strings quotes are escaped, so they only match keys. They keep huge tool results from being parsed.
const USER = '"type":"user"';
const ASSISTANT = '"type":"assistant"';
const TEXT_BLOCK = '"type":"text"';
const TOOL_RESULT = '"toolUseResult":';
const QUEUED = '"queued_command"';
/** Worth parsing: a user turn, an answer with text, or a message turn that arrived while Claude was working. */
const candidate = (line: Buffer): boolean =>
  !line.includes(TOOL_RESULT) && (line.includes(USER) || (line.includes(ASSISTANT) && line.includes(TEXT_BLOCK)) || (line.includes(QUEUED) && line.includes(MESSAGE_TURN_HEAD)));

/** Reads transcript lines in order from `state` on; `state` afterwards is where the next step goes on. */
export function saidReader(state: SaidState): { take: (line: Buffer, offset: number) => Said | null; state: () => SaidState; /** The folder the chat ran in, from the lines read so far. */ cwd: () => string | null } {
  const keep = outsideMessageTurns();
  let outside = state.outside;
  let near = state.near;
  let cwd: string | null = null;
  if (outside) keep({ role: "user", text: MESSAGE_TURN_HEAD });
  return {
    state: () => ({ near, outside }),
    cwd: () => cwd,
    take(line, offset) {
      if (!candidate(line)) return null;
      let entry: Record<string, unknown>;
      try {
        entry = JSON.parse(line.toString("utf8"));
      } catch {
        return null; // a broken line holds no message; the chat page skips it too
      }
      if (!cwd && typeof entry.cwd === "string") cwd = entry.cwd;
      if (entry.type !== "user" && entry.type !== "assistant") {
        keep({ role: "user", text: MESSAGE_TURN_HEAD });
        outside = true;
        return null;
      }
      const read = entry.isCompactSummary === true ? null : toMessage(entry, offset, true);
      if (!read) return null;
      const m = read.role === "user" ? { ...read, text: withoutBriefing(read.text) } : read;
      outside = !keep(m);
      if (outside || !m.ts) return null;
      const words = m.role === "user" ? ownWords(m.text) : m.text.trim();
      if (!words) return null;
      if (m.role === "user") near = m.id;
      const ts = Date.parse(m.ts);
      return Number.isNaN(ts) ? null : { id: m.id, near, role: m.role, ts, text: redactSecrets(words) };
    },
  };
}
