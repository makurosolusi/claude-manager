import { lintVoice, voiceNudge } from "../voice/voice.lint.ts";
import type { TelegramSendVerbs } from "./telegram.verbs.types.ts";

export type SendResult = TelegramSendVerbs["telegram.send"]["result"];

/**
 * What the CLI and the MCP tool tell the manager after a send: the outcome in plain words, and the owner's next step when not linked.
 * With the sent `text`, a queued send also carries the plain-words note when the text is full of ids or jargon (advisory).
 */
export function sendAnswer(r: SendResult, text = ""): string {
  if (r.status === "not-linked") return r.next;
  if (r.status !== "queued") return "Duplicate: this same text is already queued or was sent to the owner in the last 10 minutes; not sent again.";
  const found = text ? lintVoice(text) : null;
  const queued = "Queued for the owner's Telegram; it is sent in a moment and survives a restart.";
  return found?.fires ? `${queued} ${voiceNudge(found)}` : queued;
}
