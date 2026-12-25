import { isDeliveredPrompt } from "../policy/policy.orders.detect.ts";
import { stripRef } from "../tasks/reply.line.ts";

// Spots the owner asking for spoken replies, or for text again, in his own message (Indonesian and English). Fed only from
// owner channels; a fixed phrase list, so the same words always do the same thing.

/** A longer message is a task, not a switch. */
export const WORDS_MAX_CHARS = 400;
/** "diam", "stop" or "mute" alone switch off only in a message this short (in words). */
const SHORT_WORDS = 4;

const ON = [/\bbaca(?:kan|in)\b/, /\b(?:pakai|pake|gunakan) (?:suara|tts)\b/, /\bmode suara\b/, /\bnyala(?:kan|in) suara\b/, /\bread (?:it|this|them)? ?(?:to me|aloud|out loud)\b/, /\bread aloud\b/, /\bvoice mode\b/, /\buse (?:your )?voice\b/];
const OFF = [/\b(?:pakai|pake|gunakan) (?:teks|text)\b/, /\b(?:stop|matikan|matiin) suara\b/, /\btanpa suara\b/, /\bcukup (?:teks|text)\b/, /\btext only\b/, /\bstop (?:the )?voice\b/, /\b(?:voice|tts) off\b/];
const SHORT_OFF = /\b(?:diam|stop|mute)\b/;
/** A negation right before an "on" phrase turns it into "off" ("jangan bacakan", "don't use voice"). */
const NEGATION = /\b(?:jangan|tidak usah|tak usah|gak usah|ga usah|nggak usah|gausah|don'?t|do not|no need to|never)\s+$/;

/** Code, inline code and quoted text are what someone else wrote or an example: never a switch. */
const strip = (text: string): string =>
  text
    .replace(/```[\s\S]*?```|`[^`]*`/g, " ")
    .replace(/"[^"]*"|“[^”]*”/g, " ")
    .split("\n")
    .filter((l) => !l.trimStart().startsWith(">"))
    .join(" ")
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/[^\p{L}\p{N}' ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

/** "on" or "off" when the owner's message asks to switch spoken replies; null otherwise. Off wins over on. */
export function voiceSwitch(sent: string): "on" | "off" | null {
  const text = stripRef(sent);
  if (!text || text.length > WORDS_MAX_CHARS || isDeliveredPrompt(text)) return null;
  const t = strip(text);
  if (!t) return null;
  if (OFF.some((re) => re.test(t))) return "off";
  let on = false;
  for (const re of ON) {
    const m = re.exec(t);
    if (!m) continue;
    if (NEGATION.test(t.slice(0, m.index))) return "off";
    on = true;
  }
  if (on) return "on";
  return t.split(" ").length <= SHORT_WORDS && SHORT_OFF.test(t) ? "off" : null;
}
