import { randomBytes, timingSafeEqual } from "node:crypto";
import { CliError } from "../cli.error.ts";
import type { PairCandidate, PairedOwner, PairOffer, TelegramDbDeps, TelegramPairing, TgStateKey } from "./telegram.contracts.ts";
import { createStore } from "./telegram.store.ts";
import type { TgChat, TgMessage, TgUser } from "./telegram.types.ts";

/** How long a pairing code is valid. */
export const PAIR_TTL_MS = 15 * 60 * 1000;
/** Wrong codes a sender may try; past this they are ignored until the offer expires. */
export const PAIR_MAX_TRIES = 5;
/** Random bytes of a code: 18 bytes = 24 base64url chars, valid as a `/start` parameter. */
const CODE_BYTES = 18;
/** `/start <code>` (deep link) or `/pair <code>`, optionally addressed `/start@bot`. */
const CLAIM_RE = /^\/(?:start|pair)(?:@\w+)?\s+([A-Za-z0-9_-]{1,64})\s*$/;
const OWNER_KEYS: TgStateKey[] = ["ownerUserId", "chatId", "ownerName", "ownerUsername", "pairedAt", "closeApps"];

/** How pairing changes are announced (H3): to the previously paired chat, and as a local OS notification. */
export interface PairingNotify {
  /** Sends `text` to `chatId` through the bot; a rejection is reported with `os`. */
  chat(chatId: number, text: string): Promise<unknown>;
  os(title: string, body: string): void;
}

export interface PairingDeps extends TelegramDbDeps {
  notify: PairingNotify;
}

/** The pairing service plus `reset`, which the token service uses when the bot changes (it tells the old chat itself). */
export interface PairingService extends TelegramPairing {
  /** Clears the owner and any open offer without announcing it; returns who was paired. */
  reset(): PairedOwner | null;
}

interface PairRow {
  code: string; expires_at: number; candidate_user_id: number | null; candidate_chat_id: number | null;
  candidate_name: string | null; candidate_username: string | null; candidate_at: number | null;
}

/** "First Last", the way Telegram shows a user. */
export const displayName = (u: TgUser): string => [u.first_name, u.last_name].filter(Boolean).join(" ").trim() || `user ${u.id}`;

const sameCode = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Pairing codes, candidates and the paired owner, stored in telegram.db. */
export function createPairing(deps: PairingDeps): PairingService {
  const { db, now, notify } = deps;
  const store = createStore(deps);
  let botUsername = "";

  /** The open offer, unexpired; an expired one is deleted with its tries. */
  const row = (): PairRow | null => {
    const r = db.query<PairRow, []>("SELECT * FROM tg_pairing WHERE id = 1").get();
    if (r && r.expires_at > now()) return r;
    if (r) clearOffer();
    return null;
  };
  const clearOffer = () => {
    db.query("DELETE FROM tg_pairing").run();
    db.query("DELETE FROM tg_pair_tries").run();
  };
  const linkOf = (code: string) => `https://t.me/${botUsername || store.get("botUsername") || ""}?start=${code}`;
  const tell = (chatId: number, text: string) => {
    notify.chat(chatId, text).catch((err: unknown) =>
      notify.os("Telegram", `Could not tell the previously paired Telegram chat: ${(err as Error).message ?? String(err)}`));
  };

  const owner = (): PairedOwner | null => {
    const userId = Number(store.get("ownerUserId"));
    const chatId = Number(store.get("chatId"));
    if (!store.get("ownerUserId") || !Number.isSafeInteger(userId) || !Number.isSafeInteger(chatId)) return null;
    return { userId, chatId, name: store.get("ownerName") ?? "", username: store.get("ownerUsername"), pairedAt: Number(store.get("pairedAt")) || 0 };
  };
  /** Drops queued messages and open buttons: they were for the old owner and must never reach the next one paired. */
  const forgetQueued = () => {
    db.query("DELETE FROM tg_outbox").run();
    db.query("DELETE FROM tg_callbacks WHERE used_at IS NULL").run();
  };
  const clearOwner = db.transaction((): PairedOwner | null => {
    const was = owner();
    for (const k of OWNER_KEYS) store.set(k, null);
    clearOffer();
    forgetQueued();
    return was;
  });
  const isOwner = (from: TgUser | undefined, chat: TgChat): boolean => {
    const o = owner();
    return !!o && !!from && chat.type === "private" && from.id === o.userId && chat.id === o.chatId;
  };
  const candidate = (): PairCandidate | null => {
    const r = row();
    if (!r || r.candidate_user_id === null || r.candidate_chat_id === null) return null;
    return { userId: r.candidate_user_id, chatId: r.candidate_chat_id, name: r.candidate_name ?? "", username: r.candidate_username, at: r.candidate_at ?? 0 };
  };

  const claim = db.transaction((msg: TgMessage): PairCandidate | null => {
    const from = msg.from;
    const m = CLAIM_RE.exec(msg.text ?? "");
    if (!m || !from || from.is_bot || msg.chat.type !== "private" || msg.chat.id !== from.id || isOwner(from, msg.chat)) return null;
    const r = row();
    if (!r || r.candidate_user_id !== null) return null; // no open offer, or its single use is spent
    const tries = db.query<{ tries: number }, [number]>("SELECT tries FROM tg_pair_tries WHERE user_id = ?").get(from.id)?.tries ?? 0;
    if (tries >= PAIR_MAX_TRIES) return null;
    if (!sameCode(m[1]!, r.code)) {
      db.query("INSERT INTO tg_pair_tries (user_id, tries, last_at) VALUES (?, 1, ?) ON CONFLICT(user_id) DO UPDATE SET tries = tries + 1, last_at = excluded.last_at")
        .run(from.id, now());
      return null;
    }
    const c: PairCandidate = { userId: from.id, chatId: msg.chat.id, name: displayName(from), username: from.username ?? null, at: now() };
    db.query("UPDATE tg_pairing SET candidate_user_id = ?, candidate_chat_id = ?, candidate_name = ?, candidate_username = ?, candidate_at = ? WHERE id = 1")
      .run(c.userId, c.chatId, c.name, c.username, c.at);
    return c;
  });

  const bind = db.transaction((c: PairCandidate): { was: PairedOwner | null; now: PairedOwner } => {
    const was = owner();
    const paired: PairedOwner = { userId: c.userId, chatId: c.chatId, name: c.name, username: c.username, pairedAt: now() };
    store.set("ownerUserId", String(paired.userId));
    store.set("chatId", String(paired.chatId));
    store.set("ownerName", paired.name);
    store.set("ownerUsername", paired.username);
    store.set("pairedAt", String(paired.pairedAt));
    clearOffer();
    const moved = was !== null && (was.userId !== paired.userId || was.chatId !== paired.chatId);
    if (was === null || moved) store.set("closeApps", null); // another owner starts with it off
    if (moved) forgetQueued();
    return { was, now: paired };
  });

  return {
    open(bot) {
      botUsername = bot;
      const code = randomBytes(CODE_BYTES).toString("base64url");
      const expiresAt = now() + PAIR_TTL_MS;
      db.transaction(() => {
        clearOffer();
        db.query("INSERT INTO tg_pairing (id, code, created_at, expires_at) VALUES (1, ?, ?, ?)").run(code, now(), expiresAt);
      })();
      return { code, link: linkOf(code), expiresAt };
    },
    offer(): PairOffer | null {
      const r = row();
      return r ? { code: r.code, link: linkOf(r.code), expiresAt: r.expires_at } : null;
    },
    claim: (msg) => claim(msg),
    candidate,
    confirm() {
      const c = candidate();
      if (!c) throw new CliError("No Telegram user is waiting to be paired: open a pairing code and press Start in Telegram first.", 1, "not_found");
      const { was, now: paired } = bind(c);
      const who = paired.username ? `${paired.name} (@${paired.username})` : paired.name;
      if (was && was.chatId !== paired.chatId) tell(was.chatId, `claude-manager: this chat is no longer paired. The owner channel moved to ${who}.`);
      tell(paired.chatId, "claude-manager: paired. Only this chat gets owner messages from now on.");
      notify.os("Telegram paired", `Owner channel paired with ${who}.`);
      return paired;
    },
    owner,
    unpair() {
      const was = clearOwner();
      if (was) {
        tell(was.chatId, "claude-manager: this chat was unpaired from the dashboard and gets no more messages.");
        notify.os("Telegram unpaired", `The owner channel to ${was.name || was.userId} was unpaired.`);
      }
      return was;
    },
    reset: () => clearOwner(),
    isOwner,
  };
}
