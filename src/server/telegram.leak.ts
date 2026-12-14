import type { Database } from "bun:sqlite";
import { TELEGRAM_TOKEN_RE } from "../telegram/telegram.types.ts";

// The bot-token paste helpers of the Telegram settings: shared by PUT /api/telegram/token and the wizard's live format check.
// Pure on purpose (no runtime import but the shared regex) so the web bundle can import it too.

/** Quotes, backticks and angle brackets a token is often wrapped in when copied out of a chat. */
const WRAPPERS = /^["'`<\s]+|["'`>\s]+$/g;

/** The bot token inside a paste (spaces, quotes and surrounding words removed), or null when none has the `<id>:<secret>` shape. */
export function cleanTokenPaste(raw: string): string | null {
  return TELEGRAM_TOKEN_RE.exec(raw.replace(WRAPPERS, ""))?.[0] ?? null;
}

/**
 * True when the token shows up in a stored prompt: it was pasted into a chat with an agent, so treat it as leaked and
 * revoke it with BotFather. instr() instead of LIKE, so `_` and `-` in the token are not wildcards (critic L).
 */
export function tokenSeenInPrompts(db: Database, token: string): boolean {
  return db.query("SELECT 1 FROM prompts WHERE text IS NOT NULL AND instr(text, ?) > 0 LIMIT 1").get(token) !== null;
}
