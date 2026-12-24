import { randomBytes } from "node:crypto";
import type { CallbackAction, CallbackGrant, TelegramCallbacks, TelegramDbDeps } from "./telegram.contracts.ts";
import type { TgCallbackQuery } from "./telegram.types.ts";

/** Random bytes per nonce: 16 bytes = 22 base64url chars, well under Telegram's 64-byte callback_data limit. */
const NONCE_BYTES = 16;
const NONCE_RE = /^[A-Za-z0-9_-]{22}$/;
/** Every action, as a record so the compiler refuses a CallbackAction missing here. */
const ACTION_SET: Record<CallbackAction, true> = {
  "approval.allow": true, "approval.deny": true, "policy.approve": true, "policy.deny": true, "order.confirm": true, "order.cancel": true,
  "stop.confirm": true, "stop.cancel": true, "photo.send": true, "photo.discard": true,
  "profile.approve": true, "profile.reject": true, "question.answer": true, "question.all": true, "voice.listen": true,
  "apps.close": true, "apps.quit": true, "apps.keep": true,
};
const ACTIONS = Object.keys(ACTION_SET) as readonly CallbackAction[];

interface NonceRow {
  nonce: string; action: string; target: string; chat_id: number | null; message_id: number | null; expires_at: number; used_at: number | null;
}

/**
 * Inline-button nonces, stored in telegram.db (H4). The callback data is only the nonce; the action and target come from
 * the server-side row. Redeeming one button spends every button of the same message, so Allow then Deny cannot both land.
 */
export function createCallbacks(deps: TelegramDbDeps): TelegramCallbacks {
  const { db, now } = deps;

  /** The grant of a live button pressed where it was sent; it is not spent. */
  const find = (nonce: string, chatId: number, messageId: number): CallbackGrant | null => {
    const r = db.query<NonceRow, [string]>("SELECT * FROM tg_callbacks WHERE nonce = ?").get(nonce);
    if (!r || r.used_at !== null || r.expires_at <= now()) return null;
    if (r.chat_id !== chatId || r.message_id !== messageId) return null; // unbound, or pressed on another message (forgery)
    if (!ACTIONS.includes(r.action as CallbackAction)) return null;
    return { nonce, action: r.action as CallbackAction, target: r.target, chatId, messageId };
  };
  const spend = db.transaction((nonce: string, chatId: number, messageId: number): CallbackGrant | null => {
    const g = find(nonce, chatId, messageId);
    if (g) db.query("UPDATE tg_callbacks SET used_at = ? WHERE chat_id = ? AND message_id = ? AND used_at IS NULL").run(now(), chatId, messageId);
    return g;
  });
  /** `use` on the pressed button, only for the owner in their private chat. */
  const pressed = (q: TgCallbackQuery, ownerUserId: number, use: typeof find): CallbackGrant | null => {
    const msg = q.message;
    if (!msg || q.from.id !== ownerUserId || msg.chat.type !== "private" || msg.chat.id !== ownerUserId) return null;
    if (typeof q.data !== "string" || !NONCE_RE.test(q.data)) return null;
    return use(q.data, msg.chat.id, msg.message_id);
  };

  return {
    issue(action, target, ttlMs) {
      if (!ACTIONS.includes(action)) throw new Error(`telegram callbacks: unknown action ${String(action)}`);
      if (!(ttlMs > 0)) throw new Error(`telegram callbacks: ttl must be positive, got ${ttlMs}`);
      const nonce = randomBytes(NONCE_BYTES).toString("base64url");
      db.query("INSERT INTO tg_callbacks (nonce, action, target, created_at, expires_at) VALUES (?, ?, ?, ?, ?)").run(nonce, action, target, now(), now() + ttlMs);
      return nonce;
    },
    bind(nonces, chatId, messageId) {
      const q = db.query("UPDATE tg_callbacks SET chat_id = ?, message_id = ? WHERE nonce = ? AND message_id IS NULL");
      db.transaction(() => { for (const n of nonces) q.run(chatId, messageId, n); })();
    },
    stored: (nonce) => db.query<Pick<NonceRow, "action" | "target">, [string]>("SELECT action, target FROM tg_callbacks WHERE nonce = ?").get(nonce),
    redeem: (q, ownerUserId) => pressed(q, ownerUserId, spend),
    peek: (q, ownerUserId) => pressed(q, ownerUserId, find),
  };
}
