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
  [/^Job /, "Scheduled job"], [/^You are taking over/, "Taking over"], [/^(Task T-|Owner (comment|set) )/, "Task"],
];
const HOST_PREFIX = "[claude-manager] ";
/** The mark as a title may hold it: Claude's own title or a session name can carry it on one line, its newline collapsed. */
const TITLE_MARK_RE = /^\[claude-manager\] Message sent with the command line by (cli|manager:[^\s:]{1,56}):\s*/;

/**
 * The text a chat or session title is made from: a command's message without its mark, a host note (approval, reminder,
 * restart…) as a short label instead of its raw text, anything else as it is. Pure, so old stored titles read clean too.
 */
export function titleText(text: string): string {
  const own = text.replace(TITLE_MARK_RE, "");
  if (own !== text || !text.startsWith(HOST_PREFIX)) return own;
  const rest = text.slice(HOST_PREFIX.length);
  return NOTE_LABELS.find(([re]) => re.test(rest))?.[1] ?? "Host note";
}

/** SQL ordering term (prompt table alias `p`): real prompts and a command's marked messages first, host notes only when nothing else was said. */
export const HOST_NOTE_SQL = "(p.text LIKE '[claude-manager] %' AND p.text NOT LIKE '[claude-manager] Message sent with the command line by %')";
