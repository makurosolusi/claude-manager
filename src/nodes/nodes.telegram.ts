import type { Database } from "bun:sqlite";
import { readableVaultValues, readVaultValue } from "../feedback/feedback.vault.ts";
import { createTgApi } from "../telegram/telegram.api.ts";
import { createRedactor } from "../telegram/telegram.redact.ts";
import { TELEGRAM_NODE_SECRET, TELEGRAM_TOKEN_RE, TgApiError, type NodeTgLink, type TgApi } from "../telegram/telegram.types.ts";
import type { NodesSettings } from "./nodes.config.ts";
import { immediate } from "./nodes.db.ts";
import { listedAck, principalsUnseen } from "./nodes.outbox.ts";
import { cleanLine } from "./nodes.text.ts";

// The node's send-only Telegram fallback: while the laptop has not followed this node for `escalateAfterMin`, the
// blocker/approval/alert reports it has not acked go to the owner's chat through the laptop's bot, one message per tick.
// The node never polls Telegram (no getUpdates, so it never competes with the laptop's poller) and has no inbound path.
// Dedupe: outbox.tgSentAt, set after a successful send and kept across restarts; the laptop skips items carrying it.

const MIN_MS = 60_000;
/** Most reports in one Telegram message; the rest go on the next tick (one message per tick is the rate limit). */
export const TG_ROWS_PER_TICK = 20;
/** Bot API text limit. */
const TG_TEXT_MAX = 4096;
const TITLE_MAX = 120;
const NAME_MAX = 64;
/** meta key: the `linkedAt` of a link Telegram refused (401/403); a newer link from the laptop clears it by differing. */
const DEAD_KEY = "telegramLinkDead";
const TOKEN_FULL_RE = new RegExp(`^${TELEGRAM_TOKEN_RE.source}$`);
const USERNAME_RE = /^[A-Za-z0-9_]{1,64}$/;
const isId = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n !== 0;

/** The link as stored, or why it is not one. Never quotes the input: it holds the token. */
export function checkNodeLink(raw: unknown): NodeTgLink | string {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (o.v !== 1) return "unknown link version";
  if (typeof o.token !== "string" || !TOKEN_FULL_RE.test(o.token)) return "the token is not a bot token";
  if (!isId(o.botId) || o.botId < 0 || o.token.split(":")[0] !== String(o.botId)) return "the token does not belong to botId";
  if (!isId(o.chatId)) return "chatId is not an integer";
  if (!isId(o.ownerUserId) || o.ownerUserId < 0) return "ownerUserId is not a user id";
  if (typeof o.botUsername !== "string" || !USERNAME_RE.test(o.botUsername)) return "botUsername is not a bot username";
  const laptop = typeof o.laptop === "string" ? cleanLine(o.laptop, NAME_MAX) : "";
  if (!laptop) return "laptop is missing";
  if (!isId(o.linkedAt) || o.linkedAt < 0) return "linkedAt is not a time";
  return { v: 1, token: o.token, chatId: o.chatId, ownerUserId: o.ownerUserId, botId: o.botId, botUsername: o.botUsername, laptop, linkedAt: o.linkedAt };
}

/** This node's stored link, or null when there is none or it does not parse (logged without its content). */
export async function readNodeLink(log: (line: string) => void): Promise<NodeTgLink | null> {
  const raw = await readVaultValue(TELEGRAM_NODE_SECRET);
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    log("nodes telegram: the stored link is not JSON; link this node again from the laptop");
    return null;
  }
  const link = checkNodeLink(parsed);
  if (typeof link === "string") { log(`nodes telegram: the stored link is unusable (${link}); link this node again from the laptop`); return null; }
  return link;
}

export interface TelegramTickDeps {
  db: Database;
  settings: Pick<NodesSettings, "escalateAfterMin">;
  nodeName: string;
  now: () => number;
  log: (line: string) => void;
  /** Test seams: the stored link, the Bot API client (H1: the base URL only through here) and the vault values to mask. */
  readLink?: () => Promise<NodeTgLink | null>;
  apiFor?: (token: string) => TgApi;
  secrets?: () => Promise<string[]>;
}

/**
 * The message text: node, how long the laptop is away, one line per report. Plain text, no parse mode. Labelled unverified
 * like the laptop's relay of node reports (telegram.notify.ts): agents on the node wrote the titles and nothing checked them.
 */
function messageText(node: string, min: number, rows: { kind: string; title: string }[]): string {
  const lines = rows.map((r) => `• [${r.kind}] ${cleanLine(r.title, TITLE_MAX)}`);
  return [
    `[node ${cleanLine(node, NAME_MAX)}, unverified] The laptop has not followed this node for over ${min} min. ${rows.length} report${rows.length === 1 ? "" : "s"}:`,
    ...lines,
    "This node only sends and cannot read replies: open its dashboard to act, or wait for the laptop.",
  ].join("\n");
}

/**
 * One fallback pass. Sends one sendMessage for the unsent, unacked blocker/approval/alert reports older than
 * `escalateAfterMin` when no listed follower was seen in that time, then marks them `tgSentAt`. A refused link (401/403)
 * is marked dead until the laptop links again; 429 and network errors wait for the next tick. Never throws.
 */
export async function telegramEscalateTick(d: TelegramTickDeps): Promise<void> {
  const min = d.settings.escalateAfterMin;
  try {
    if (min === null) return;
    const now = d.now();
    if (!principalsUnseen(d.db, min, now)) return;
    const rows = d.db.query<{ rowid: number; kind: string; title: string }, [number, number, number]>(
      "SELECT rowid, kind, title FROM outbox WHERE kind IN ('blocker', 'approval', 'alert') AND tgSentAt IS NULL AND createdAt <= ? AND rowid > ? ORDER BY rowid LIMIT ?",
    ).all(now - min * MIN_MS, listedAck(d.db), TG_ROWS_PER_TICK);
    if (rows.length === 0) return;
    const link = await (d.readLink ?? (() => readNodeLink(d.log)))();
    if (!link) return;
    const dead = d.db.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key = ?").get(DEAD_KEY)?.value;
    if (dead === String(link.linkedAt)) return;
    const vault = await (d.secrets ?? readableVaultValues)();
    const redact = createRedactor(() => [link.token, ...vault]);
    const text = redact(messageText(d.nodeName, min, rows)).slice(0, TG_TEXT_MAX);
    const api = (d.apiFor ?? createTgApi)(link.token);
    try {
      await api.call("sendMessage", { chat_id: link.chatId, text, disable_web_page_preview: true });
    } catch (err) {
      if (err instanceof TgApiError && (err.code === 401 || err.code === 403)) {
        d.db.run("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [DEAD_KEY, String(link.linkedAt)]);
        d.log(`nodes telegram: Telegram refused the link (${err.code}); nothing more is sent until the laptop links this node again`);
        return;
      }
      d.log(`nodes telegram: send failed, retrying next tick: ${redact(err instanceof Error ? err.message : String(err))}`);
      return;
    }
    immediate(d.db, () => {
      d.db.run("UPDATE outbox SET tgSentAt = ? WHERE rowid IN (SELECT value FROM json_each(?)) AND tgSentAt IS NULL", [now, JSON.stringify(rows.map((r) => r.rowid))]);
    });
  } catch (err) {
    d.log(`nodes telegram fallback failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}
