import type { TelegramSendVerbs } from "./telegram.verbs.types.ts";

export type SendResult = TelegramSendVerbs["telegram.send"]["result"];

/** What the CLI and the MCP tool tell the manager after a send: the outcome in plain words, and the owner's next step when not linked. */
export function sendAnswer(r: SendResult): string {
  if (r.status === "not-linked") return r.next;
  return r.status === "queued" ? "Queued for the owner's Telegram; it is sent in a moment and survives a restart." : "Duplicate: this same text is already queued or was sent to the owner in the last 10 minutes; not sent again.";
}
