import { withoutBriefing } from "../control/message.mark.ts";
import { commandLine } from "../host/chat.events.tasks.ts";
import { NARRATION_ROW } from "../managers/said.blocks.ts";
import { queuedTurn } from "../managers/transcript.queued.ts";
import { isSaid, toMessage } from "../managers/transcript.read.ts";
import { MESSAGE_TURN_HEAD, outsideMessageTurns } from "../peers/peers.turn.text.ts";
import { ownWords } from "../policy/own.words.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { stripReply } from "../tasks/reply.line.ts";

// What of a transcript may be searched: the owner's own words and the managers' answers. Never tool output, thinking, app notes,
// commands, workers' reports, nor another person's words (a message turn is left out whole, with the answer that repeats them).

/** One message for the index: secrets masked. `near`: the owner's message it belongs to. */
export interface Said { id: string; near: string | null; role: "user" | "assistant"; ts: number; text: string }

/** GET /api/search/mine: the owner's messages of one chat, newest first; `before` asks for the next, older page. */
export interface MinePage { messages: { id: string; at: string; line: string }[]; before: number | null; state: "ready" | "reading" }

/** Where the reading of one chat stands between two steps. */
export interface SaidState { near: string | null; /** Inside a message turn: nothing counts until the next turn. */ outside: boolean }
export const SAID_START: SaidState = { near: null, outside: false };

// Raw markers: inside JSON strings quotes are escaped, so they only match keys. They keep huge tool results from being parsed.
const USER = '"type":"user"';
const ASSISTANT = '"type":"assistant"';
const TEXT_BLOCK = '"type":"text"';
const TOOL_RESULT = '"toolUseResult":';
const QUEUED = '"queued_command"';
/** Worth parsing: a user turn, an answer with text, or what arrived while Claude was working. */
const candidate = (line: Buffer): boolean =>
  !line.includes(TOOL_RESULT) && (line.includes(USER) || (line.includes(ASSISTANT) && (line.includes(TEXT_BLOCK) || line.includes(NARRATION_ROW))) || line.includes(QUEUED));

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
      // Sent mid-turn: his words are read like a user line, but start no turn, so what is left out (and `near`) stays as it was.
      const queued = (entry.attachment as { type?: string } | undefined)?.type === "queued_command" && !line.includes(MESSAGE_TURN_HEAD);
      const turn = queued ? queuedTurn(entry) : entry;
      if (!turn) return null;
      if (turn.type !== "user" && turn.type !== "assistant") {
        // Only a message turn starts what is left out; a line that merely names a queued command changes nothing.
        if (!line.includes(MESSAGE_TURN_HEAD)) return null;
        keep({ role: "user", text: MESSAGE_TURN_HEAD });
        outside = true;
        return null;
      }
      const read = toMessage(turn, offset, true);
      if (!read || !isSaid(read)) return null;
      const m = read.role === "user" ? { ...read, text: withoutBriefing(read.text) } : read;
      if (!queued) outside = !keep(m);
      if ((!queued && outside) || !m.ts) return null;
      // A slash command reads as "/name" in the chat, but it is nothing he said.
      const content = (turn.message as { content?: unknown } | undefined)?.content;
      const command = typeof content === "string" && commandLine(content) !== undefined;
      const words = m.role === "user" ? (command ? "" : ownWords(stripReply(m.text))) : m.text.trim();
      if (!words) return null;
      if (m.role === "user" && !queued) near = m.id;
      const ts = Date.parse(m.ts);
      return Number.isNaN(ts) ? null : { id: m.id, near: queued ? m.id : near, role: m.role, ts, text: redactSecrets(words) };
    },
  };
}
