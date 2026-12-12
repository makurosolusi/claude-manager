import type { Caller } from "./control.caller.ts";

/** Start of every message a command or peer sends: `by` is `cli` or `manager:<id>`. Shared by the server and the web page. */
export const MARK_RE = /^\[claude-manager\] Message sent with the command line by (cli|manager:[^\s:]{1,56}):\n/;

/**
 * A message a command sends is never the owner's own words: the mark makes the order detection skip it (as it does the
 * host's own notes), so nobody gains push or control by sending text through here, and the reader sees who wrote it.
 */
export const markMessage = (t: unknown, caller: Caller): string => `[claude-manager] Message sent with the command line by ${caller.by}:\n${String(t)}`;

/** The text of a marked message without its mark; any other text is returned as it is. */
export const unmarkMessage = (text: string): string => text.replace(MARK_RE, "");
