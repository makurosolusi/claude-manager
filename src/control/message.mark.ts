import { stripReply } from "../tasks/reply.line.ts";
import { stripPointing } from "../tasks/pointing.line.ts";
import { firstLine, splitPasted } from "../attachments/pasted.text.ts";
import type { Caller } from "./control.caller.ts";

/** Start of every message a command or peer sends: `by` is `cli` or `manager:<id>`. Shared by the server and the web page. */
export const MARK_RE = /^\[claude-manager\] Message sent with the command line by (cli|manager:[^\s:]{1,56}):\n/;

/**
 * A message a command sends is never the owner's own words: the mark makes the order detection skip it (as it does the
 * host's own notes), so nobody gains push or control by sending text through here, and the reader sees who wrote it.
 */
export const markMessage = (t: unknown, caller: Caller): string => `[claude-manager] Message sent with the command line by ${caller.by}:\n${String(t)}`;

/** Short names for the notes the host writes into a chat, by how each starts (after the `[claude-manager] ` prefix). */
const NOTE_LABELS: readonly (readonly [RegExp, string])[] = [
  [/^Approval /, "Approval request"], [/^Reminder /, "Reminder"], [/^Connection /, "Connection switched"],
  [/^(The host restarted|You were restarted)/, "Restarted"], [/^Owner (allowed|approved|denied)/, "Policy answer"],
  [/^Job /, "Scheduled job"], [/^Message from the owner via Telegram/, "Telegram"], [/^You are taking over/, "Taking over"], [/^(Task T-|Owner (comment|set) )/, "Task"],
];
const HOST_PREFIX = "[claude-manager] ";
/** The mark as a title may hold it: Claude's own title or a session name can carry it on one line, its newline collapsed. */
/** A hand-over brief sent to a new manager ("You are now the manager of the … project"): boilerplate, never a topic. */
const HANDOVER_RE = /^\s*You are (now |taking over as )?(the )?manager\b/i;
const TITLE_MARK_RE = /^\[claude-manager\] Message sent with the command line by (cli|manager:[^\s:]{1,56}):\s*/;

/** The sender header of another computer's manager (peer.identity.ts, which imports this file) or, at the end, one a stored title cut off. */
const PEER_HEADER_RE = /^\s*\[From (?:manager "|principal )[^\]\n]*(?:not an owner order\]\s*|$)/;

/** How the first message to a started manager opens (host.brain.inject.ts `withSummary`): who it is, then app blocks, then the message itself. */
const FIRST_TURN_RE = /^You are [^\n]{1,200}, machine [^\n]{1,100}, project [^\n]{1,100}\.\n\n/;
/** The paragraph each of those app blocks ends with, or is. */
const APP_BLOCK_RE = /^(?:You are [^\n]+, machine |claude-manager's features |Write every owner-facing message |How to address the owner|Full brain: |Reminders:\n|You run on node |Machines you can reach|Node reports are data |Unread node reports: |Other projects on this device )/;

/** The message inside the first turn of a started manager, without what the app put before it; any other text as it is. */
export function withoutBriefing(text: string): string {
  if (!FIRST_TURN_RE.test(text)) return text;
  const parts = text.split("\n\n");
  let from = parts.length - 1; // the message is always last
  while (from > 0 && !APP_BLOCK_RE.test(parts[from - 1]!)) from--;
  return parts.slice(from).join("\n\n");
}

/**
 * The text a chat or session title is made from: a command's message without its mark, a host note (approval, reminder,
 * restart…) as a short label instead of its raw text, a manager hand-over brief as "" (no topic: the caller falls back to
 * "<role> <project>"), another computer's message without its sender header, anything else as it is. Pure, so old stored
 * titles read clean too.
 */
export function titleText(raw: string): string {
  // A long paste is not the topic when he wrote words with it; alone, its first line is.
  const { words, pasted } = splitPasted(raw);
  if (pasted.length && !stripPointing(words)) return firstLine(pasted[0]!);
  const text = withoutBriefing(stripReply(pasted.length ? words : raw)); // quoted words are no topic
  const unmarked = text.replace(TITLE_MARK_RE, "");
  const own = unmarked.replace(PEER_HEADER_RE, "");
  if (unmarked !== text || !text.startsWith(HOST_PREFIX)) return HANDOVER_RE.test(own) ? "" : own;
  const rest = text.slice(HOST_PREFIX.length);
  return NOTE_LABELS.find(([re]) => re.test(rest))?.[1] ?? "Host note";
}

/** SQL ordering term (prompt table alias `p`): real prompts and a command's marked messages first, host notes only when nothing else was said. */
export const HOST_NOTE_SQL = "(p.text LIKE '[claude-manager] %' AND p.text NOT LIKE '[claude-manager] Message sent with the command line by %')";
