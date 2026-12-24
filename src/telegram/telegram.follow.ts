import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { sha256 } from "../storage/json.file.ts";
import type { ChannelOrigin } from "./telegram.types.ts";

// The Telegram follow-up thread. After an owner message from Telegram, its manager stays "followed" for FOLLOW_WINDOW_MS:
// turns it starts by itself (a worker's completion notification) are relayed to the same chat, and reminders it adds
// meanwhile carry a Telegram origin. Tasks get one only when made in the turn the owner's message started (`turns`).
// An owner message from the dashboard or terminal ends the window. The state lives in `<appDir>/telegram/follow.json`
// (0600): the host writes it, the MCP server (remind_add), the task ticker and the SessionStart hook read it. Texts in it
// are redacted and capped; what was sent is kept as hashes only (`sent`), so a host restart never sends it again.

/** How long after the last Telegram message the manager's own follow-up turns still go to that chat. */
export const FOLLOW_WINDOW_MS = 3 * 60 * 60_000;
/** Exchanges kept per manager for the resume capsule, and their longest text. */
export const EXCHANGES_KEPT = 6;
export const EXCHANGE_CHARS = 200;
/** Telegram-started turns kept per manager (task origins), and hashes of sent texts (dedupe). */
const TURNS_KEPT = 10;
const SENT_KEPT = 50;
/** A manager whose last Telegram exchange is older than this is dropped from the file. */
const FORGET_MS = 7 * 24 * 60 * 60_000;
/** Hex characters of the chat hash in an origin, and of a sent-text hash. */
const CHAT_REF_LEN = 12;
const SENT_HASH_LEN = 16;

export interface Exchange { at: number; from: "owner" | "manager"; text: string }
/** A turn started by a Telegram message: from its `user` event to its end (null while it runs). */
export interface TgTurn { from: number; to: number | null }
export interface FollowEntry { until: number; chatRef: string; lastAt: number; exchanges: Exchange[]; turns?: TgTurn[]; sent?: string[] }
export type FollowDoc = Record<string, FollowEntry>;

export const followFile = () => join(appDir(), "telegram", "follow.json");
/** A short, stable hash of the chat: origins and the file never hold the chat id. */
export const chatRefOf = (chatId: number): string => sha256(`telegram-chat:${chatId}`).slice(0, CHAT_REF_LEN);
/** The dedupe hash of a text: whitespace and case do not make a repeat new. */
export const sentHash = (text: string): string => sha256(text.replace(/\s+/g, " ").trim().toLowerCase()).slice(0, SENT_HASH_LEN);

/** The follow file; {} when there is none. A malformed file throws with its path. */
export function readFollow(path = followFile()): FollowDoc {
  if (!existsSync(path)) return {};
  try {
    const j = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return j && typeof j === "object" && !Array.isArray(j) ? (j as FollowDoc) : {};
  } catch (err) {
    throw new Error(`read ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** Atomic write, dir 0700, file 0600. */
export function writeFollow(doc: FollowDoc, path = followFile()): void {
  assertTestWriteSafe(path);
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    chmodSync(dirname(path), 0o700);
    writeFileSync(tmp, `${JSON.stringify(doc)}\n`, { mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** The origin a reminder added now by `managerId` carries: Telegram while it is followed, else null. */
export function originFor(managerId: string, now: number, doc: FollowDoc = readFollow()): ChannelOrigin | null {
  const e = doc[managerId];
  return e && e.until > now ? { channel: "telegram", chatRef: e.chatRef } : null;
}

/** The origin of a task made at `at`: Telegram only inside a turn the owner's Telegram message started, else null. */
export function turnOriginFor(managerId: string, at: number, doc: FollowDoc = readFollow()): ChannelOrigin | null {
  const e = doc[managerId];
  return e?.turns?.some((t) => at >= t.from && (t.to === null || at <= t.to)) ? { channel: "telegram", chatRef: e.chatRef } : null;
}

/** Runs an origin lookup that never throws: a read failure is one log line and no origin (the promise is still made). */
export function originOrNull(managerId: string, lookup: () => ChannelOrigin | null, log: (line: string) => void): ChannelOrigin | null {
  try {
    return lookup();
  } catch (err) {
    log(`telegram: follow state unreadable, ${managerId} gets no Telegram origin: ${(err as Error).message}`);
    return null;
  }
}

export interface FollowDeps {
  now: () => number;
  /** Masks secrets before a text is stored. */
  redact: (text: string) => string;
  /** The paired owner's chat ref; null when unpaired (nothing is followed then). */
  chatRef: () => string | null;
  log: (line: string) => void;
  path?: string;
}

export interface TelegramFollow {
  /** An owner message from Telegram reached `managerId`: (re)opens the window and keeps the text. */
  start(managerId: string, ownerText: string): void;
  /** The turn of that message started (`true`) or ended (`false`); tasks made in between carry the chat. */
  turn(managerId: string, started: boolean): void;
  /** The owner wrote from the dashboard or terminal: the window closes. */
  end(managerId: string): void;
  /** The window is open and the chat it was opened for is still the paired one. */
  active(managerId: string): boolean;
  /** He waits to hear from it: he wrote within the window and it answered at most once since. */
  awaits(managerId: string): boolean;
  /** `key` (a text, or a promise id) already went to this manager's chat. */
  seen(managerId: string, key: string): boolean;
  /** Records `keys` as sent; a manager reply `text` is also kept as an exchange for the capsule. */
  sent(managerId: string, keys: readonly string[], text?: string): void;
}

const short = (s: string) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= EXCHANGE_CHARS ? t : `${t.slice(0, EXCHANGE_CHARS - 1)}…`;
};

/** Creates the host's follow state over the file; a failed write is logged and the in-memory state still applies. */
export function createFollow(d: FollowDeps): TelegramFollow {
  let doc: FollowDoc;
  try {
    doc = readFollow(d.path);
  } catch (err) {
    d.log(`telegram: follow state reset: ${(err as Error).message}`);
    doc = {};
  }
  const save = () => {
    const now = d.now();
    for (const [id, e] of Object.entries(doc)) if (now - e.lastAt > FORGET_MS) delete doc[id];
    try {
      writeFollow(doc, d.path);
    } catch (err) {
      d.log(`telegram: follow state not saved: ${(err as Error).message}`);
    }
  };
  const add = (e: FollowEntry, from: Exchange["from"], text: string) => {
    e.lastAt = d.now();
    const said = short(d.redact(text));
    const last = e.exchanges.at(-1);
    if (from === "manager" && last?.from === from && last.text === said) return; // one reply, recorded by the gate and its sender
    e.exchanges = [...e.exchanges, { at: e.lastAt, from, text: said }].slice(-EXCHANGES_KEPT);
  };
  const active = (managerId: string) => {
    const e = doc[managerId];
    return !!e && e.until > d.now() && e.chatRef === d.chatRef();
  };
  return {
    start(managerId, ownerText) {
      const chatRef = d.chatRef();
      if (!chatRef) return;
      const e = (doc[managerId] ??= { until: 0, chatRef, lastAt: 0, exchanges: [] });
      e.chatRef = chatRef;
      e.until = d.now() + FOLLOW_WINDOW_MS;
      add(e, "owner", ownerText);
      save();
    },
    turn(managerId, started) {
      const e = doc[managerId];
      if (!e) return;
      const turns = e.turns ?? [];
      if (started) e.turns = [...turns, { from: d.now(), to: null }].slice(-TURNS_KEPT);
      else e.turns = turns.map((t) => (t.to === null ? { ...t, to: d.now() } : t));
      save();
    },
    end(managerId) {
      const e = doc[managerId];
      if (!e || e.until <= d.now()) return;
      e.until = 0;
      save();
    },
    active,
    awaits(managerId) {
      if (!active(managerId)) return false;
      const said = doc[managerId]!.exchanges;
      const asked = said.findLastIndex((x) => x.from === "owner");
      return asked >= 0 && d.now() - said[asked]!.at < FOLLOW_WINDOW_MS && said.length - 1 - asked <= 1;
    },
    seen(managerId, key) {
      return doc[managerId]?.sent?.includes(sentHash(key)) ?? false;
    },
    sent(managerId, keys, text) {
      const e = doc[managerId];
      if (!e) return;
      e.sent = [...new Set([...(e.sent ?? []), ...keys.map(sentHash)])].slice(-SENT_KEPT);
      if (text) add(e, "manager", text);
      save();
    },
  };
}
