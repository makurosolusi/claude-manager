import { maskText } from "../claude/secret.mask.ts";
import { TELEGRAM_TOKEN_RE } from "./telegram.types.ts";

// Outbound redaction (M9): everything that leaves for Telegram (text, captions) is masked first.

/** Shorter vault values are not masked by value: they would blank ordinary words. */
export const SECRET_MIN = 6;
const TOKEN_G = new RegExp(TELEGRAM_TOKEN_RE.source, "g");

/** A masker of `maskText` patterns, bot-token patterns and every vault value `secrets()` returns (read on each call). */
export function createRedactor(secrets: () => readonly string[]): (text: string) => string {
  return (text) => {
    let out = maskText(text, { prose: true }).text.replace(TOKEN_G, "***");
    for (const s of secrets()) if (s.length >= SECRET_MIN) out = out.split(s).join("***");
    return out;
  };
}
