import { parsePeer } from "../managers/peer.message.ts";
import { stripRef } from "../tasks/reply.line.ts";
import { TELEGRAM_LABEL } from "../telegram/telegram.label.ts";
import { APP_MARK } from "./policy.orders.delivered.ts";

// Which words of a user turn are the owner's own. Kept light (no config, no sqlite): the chat index and the hooks share it.

/** User turns only the machine wrote: notifications, reminders, slash commands and their output, a summary of an earlier chat, an interrupt, watch lines, hook feedback, `/compact`. */
export const MACHINE = /^\s*(?:<(?:task-notification|system-reminder|local-command-|command-|bash-|cross-session|teammate-message|agent-message)|This session is being continued from a previous conversation|\[Request interrupted by user|\[watch r-|[A-Z][A-Za-z]+(?::\S+)? hook feedback:|\/compact(?:\s|$))/;
const REMINDERS = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

/** The owner's own words in a user turn; null when it holds none. */
export function ownWords(sent: string): string | null {
  const text = stripRef(sent);
  if (text.startsWith(APP_MARK)) return text.startsWith(TELEGRAM_LABEL) ? text.split("\n").filter((l) => !l.startsWith(APP_MARK)).join("\n").trim() || null : null;
  if (MACHINE.test(text) || parsePeer(text)) return null;
  return text.replace(REMINDERS, "").trim() || null;
}
