import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../cli.error.ts";
import type { HostHandler, HostHandlers } from "../host/host.socket.ts";
import type { SentNote } from "./telegram.context.ts";
import type { SentMedia } from "./telegram.contracts.ts";
import { requireDashboardKey } from "./telegram.dashkey.ts";
import { openTelegramDb, telegramDir, type Migration } from "./telegram.db.ts";
import { dropFiles, keepMedia, pruneMedia, sweepOrphans } from "./telegram.history.media.ts";
import type { TelegramServices } from "./telegram.host.ts";
import { OUTBOX_MAX } from "./telegram.outbox.ts";
import { SEND_TEXT_MAX } from "./telegram.send.ts";
import { ROUTER_SENDER, type Clock, type OutItem, type OutRow, type TgMessage } from "./telegram.types.ts";
import type { TelegramHistoryVerbs, TgHistoryItem, TgHistoryMedia } from "./telegram.verbs.types.ts";

// The owner↔bot conversation for the dashboard (T-565): history.db in the telegram folder, beside telegram.db, so a
// history reset never touches pairing or the outbox. Every text is masked before it is stored; message text is never logged.

const DAY_MS = 24 * 60 * 60 * 1000;
/** Text rows are kept this long (owner decision 2026-12-19)… */
export const HISTORY_KEEP_MS = 90 * DAY_MS;
/** …and at most this many, oldest dropped first. */
export const HISTORY_MAX_ROWS = 5_000;
/** One stored text is cut here. */
export const HISTORY_TEXT_MAX = 16_000;
/** A reply quote's text is cut here. */
export const REPLY_QUOTE_MAX = 120;
export const HISTORY_PAGE = 50;
export const HISTORY_PAGE_MAX = 100;
export const HISTORY_Q_MAX = 100;
/** The dedupe prefix of a dashboard note (`telegram.note`): marks the sent row `via_dashboard`. */
export const NOTE_DEDUPE = "note:";

// Append-only, like telegram.db's: entry i migrates user_version i -> i+1.
export const HISTORY_MIGRATIONS: Migration[] = [
  `
  CREATE TABLE IF NOT EXISTS tg_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL,
    dir TEXT NOT NULL CHECK (dir IN ('in','out')), kind TEXT NOT NULL, text TEXT NOT NULL DEFAULT '',
    tg_first INTEGER, tg_last INTEGER, reply_to INTEGER, media TEXT, buttons TEXT,
    forwarded INTEGER NOT NULL DEFAULT 0, via_dashboard INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'sent');
  CREATE INDEX IF NOT EXISTS tg_messages_at ON tg_messages(at);
  CREATE INDEX IF NOT EXISTS tg_messages_tg ON tg_messages(tg_first);
  `,
];

/** The inbound context's limits: how far back, and how many messages. */
export const RECENT_AGE_MS = DAY_MS;
export const RECENT_COUNT = 3;

export type HistoryArgs = TelegramHistoryVerbs["telegram.history"]["args"];

export interface TelegramHistory {
  /** An outbox item Telegram accepted (`ids`: one per part). */
  sent(item: OutItem, ids: number[]): void;
  /** An outbox row given up: shown as not sent. */
  dropped(row: OutRow): void;
  /** An owner message (a photo is noted without a copy). */
  received(m: TgMessage): void;
  /**
   * A file the bot sent; resolves once its copy is written (or skipped). `copyOf`: it is that message again (a voice note):
   * it takes its sender, is no second "recent" message, and quoting it quotes the original.
   */
  media(m: SentMedia & { managerId?: string; copyOf?: number }): Promise<void>;
  /**
   * What the bot sent between the owner's previous message and his message `messageId`, at most RECENT_COUNT within
   * RECENT_AGE_MS, oldest first; without what `receiver` wrote itself and the router's echoes.
   */
  recent(messageId: number, receiver: string): SentNote[];
  /** The bot message that Telegram message `messageId` is (any part of a split one); null when unknown. */
  quoted(messageId: number): SentNote | null;
  list(a: HistoryArgs): { messages: TgHistoryItem[]; more: boolean };
  /** Applies the retention caps (host tick). */
  prune(now: number): void;
  close(): void;
}

export interface HistoryDeps { db: Database; redact: (text: string) => string; now: Clock; log: (line: string) => void; mediaDir: string }

interface Row {
  id: number; at: number; dir: "in" | "out"; kind: string; text: string; tg_first: number | null; tg_last: number | null; reply_to: number | null;
  media: string | null; buttons: string | null; forwarded: number; via_dashboard: number; status: TgHistoryItem["status"]; manager_id: string | null;
}
type NewRow = { dir: "in" | "out"; kind: string; text: string; managerId?: string; at?: number; first?: number; last?: number; replyTo?: number; media?: Omit<TgHistoryMedia, "file">; buttons?: string[]; forwarded?: boolean; via?: boolean; status: Row["status"] };

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const COMMAND_RE = /^\/[a-z_]{1,32}(?:@\w+)?(?:\s|$)/;
/** LIKE pattern for `q`: `\`, `%` and `_` match themselves. */
export const likePattern = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

function parseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null; // a hand-edited row reads as none; the message itself still shows
  }
}

/** What the owner sent besides text: type, name and size as Telegram tells them; never downloaded. */
function inboundMedia(m: TgMessage): Omit<TgHistoryMedia, "file"> | undefined {
  const of = (v: unknown) => (v && typeof v === "object" ? (v as { file_name?: unknown; file_size?: unknown }) : null);
  const bytes = (v: { file_size?: unknown } | null) => (typeof v?.file_size === "number" ? v.file_size : 0);
  if (Array.isArray(m.photo) && m.photo.length) return { type: "photo", name: "photo", bytes: bytes(of(m.photo[m.photo.length - 1])) };
  for (const type of ["animation", "video", "document"] as const) {
    const f = of(m[type]);
    if (f) return { type, name: typeof f.file_name === "string" ? f.file_name : type, bytes: bytes(f) };
  }
  return undefined;
}

export function createHistory(d: HistoryDeps): TelegramHistory {
  const { db } = d;
  mkdirSync(d.mediaDir, { recursive: true, mode: 0o700 });
  // Who sent a bot message (telegram.context.ts); older rows stay null. No new user_version, as in telegram.store.ts:
  // an update that is rolled back still opens history.db.
  db.transaction(() => {
    if (!db.query("SELECT 1 FROM pragma_table_info('tg_messages') WHERE name = 'manager_id'").get()) db.run("ALTER TABLE tg_messages ADD COLUMN manager_id TEXT");
  }).immediate();
  try {
    sweepOrphans(db, d.mediaDir);
  } catch (err) {
    d.log(`telegram: stray media copies not swept: ${msg(err)}`);
  }
  const insert = db.query<unknown, (string | number | null)[]>(
    "INSERT INTO tg_messages (at, dir, kind, text, tg_first, tg_last, reply_to, media, buttons, forwarded, via_dashboard, status, manager_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const note = (r: Row): SentNote => ({ id: r.id, at: r.at, text: r.text || `(${parseJson<TgHistoryMedia>(r.media)?.name ?? "a file"})`, managerId: r.manager_id });
  const quote = db.query<{ id: number; dir: Row["dir"]; text: string }, [number]>("SELECT id, dir, text FROM tg_messages WHERE ? BETWEEN tg_first AND tg_last ORDER BY id DESC LIMIT 1");
  // The narrowest range first: a file sent between the parts of a long text is its own message.
  const sentAs = db.query<Row, [number]>("SELECT * FROM tg_messages WHERE dir = 'out' AND ? BETWEEN tg_first AND tg_last ORDER BY tg_last - tg_first, id DESC LIMIT 1");

  /** Inserts a row (text masked and cut); a failure is logged, never thrown into the channel. */
  function add(r: NewRow): number | null {
    try {
      const text = d.redact(r.text).slice(0, HISTORY_TEXT_MAX);
      const res = insert.run(r.at ?? d.now(), r.dir, r.kind, text, r.first ?? null, r.last ?? null, r.replyTo ?? null,
        r.media ? JSON.stringify({ ...r.media, name: d.redact(r.media.name), file: null }) : null, r.buttons?.length ? JSON.stringify(r.buttons) : null,
        r.forwarded ? 1 : 0, r.via ? 1 : 0, r.status, r.managerId ?? null);
      return Number(res.lastInsertRowid);
    } catch (err) {
      d.log(`telegram: a ${r.dir === "in" ? "received" : "sent"} message was not kept in the history: ${msg(err)}`);
      return null;
    }
  }

  const toItem = (r: Row): TgHistoryItem => {
    const q = r.reply_to === null ? null : quote.get(r.reply_to);
    return {
      id: r.id, at: new Date(r.at).toISOString(), from: r.dir === "in" ? "owner" : "bot", kind: r.kind as TgHistoryItem["kind"], text: r.text,
      replyTo: q ? { id: q.id, from: q.dir === "in" ? "owner" : "bot", text: q.text.slice(0, REPLY_QUOTE_MAX) } : null,
      media: parseJson<TgHistoryMedia>(r.media), buttons: parseJson<string[]>(r.buttons) ?? [],
      forwarded: r.forwarded === 1, viaDashboard: r.via_dashboard === 1, status: r.status,
    };
  };

  return {
    sent(item, ids) {
      add({ dir: "out", kind: item.kind, text: item.text, managerId: item.managerId, first: ids[0], last: ids[ids.length - 1], buttons: (item.buttons ?? []).flat().map((b) => b.text), via: item.dedupe?.startsWith(NOTE_DEDUPE), status: "sent" });
    },
    dropped(row) {
      add({ dir: "out", kind: row.kind, text: row.text, buttons: (row.buttons ?? []).flat().map((b) => b.text), via: row.dedupe?.startsWith(NOTE_DEDUPE), status: "dropped" });
    },
    received(m) {
      const text = m.text ?? m.caption ?? "";
      const forwarded = m.forward_origin !== undefined;
      const at = Number.isFinite(m.date) && m.date > 0 ? m.date * 1000 : undefined;
      add({ dir: "in", kind: !forwarded && COMMAND_RE.test(text) ? "command" : "message", text, at, first: m.message_id, last: m.message_id,
        replyTo: m.reply_to_message?.message_id, media: inboundMedia(m), forwarded, status: "received" });
    },
    async media(m) {
      const original = m.copyOf === undefined ? null : sentAs.get(m.copyOf);
      const id = add({ dir: "out", kind: "other", text: m.caption, managerId: original?.manager_id ?? m.managerId, replyTo: m.copyOf, first: m.messageId, last: m.messageId, media: { type: m.as, name: m.name, bytes: m.bytes }, status: "sent" });
      if (id === null) return;
      try {
        const file = await keepMedia(d.mediaDir, id, m.mime, m.data);
        if (file) db.query("UPDATE tg_messages SET media = json_set(media, '$.file', ?) WHERE id = ?").run(file, id);
      } catch (err) {
        d.log(`telegram: no copy kept of sent file ${id}: ${msg(err)}`);
      }
    },
    recent(messageId, receiver) {
      // His current message is already a row; without one (it was not kept) everything after his latest one counts.
      const own = db.query<{ id: number }, [number]>("SELECT id FROM tg_messages WHERE dir = 'in' AND tg_first = ? ORDER BY id DESC LIMIT 1").get(messageId)?.id ?? Number.MAX_SAFE_INTEGER;
      const prev = db.query<{ id: number | null }, [number]>("SELECT max(id) AS id FROM tg_messages WHERE dir = 'in' AND id < ?").get(own)?.id ?? 0;
      return db.query<Row, [number, number, number, string, string, number]>(
        "SELECT * FROM tg_messages WHERE dir = 'out' AND reply_to IS NULL AND status = 'sent' AND id > ? AND id < ? AND at >= ? AND (manager_id IS NULL OR manager_id NOT IN (?, ?)) ORDER BY id DESC LIMIT ?",
      ).all(prev, own, d.now() - RECENT_AGE_MS, receiver, ROUTER_SENDER, RECENT_COUNT).reverse().map(note);
    },
    quoted(messageId) {
      const r = sentAs.get(messageId);
      if (!r) return null;
      return note((r.reply_to === null ? null : sentAs.get(r.reply_to)) ?? r);
    },
    list(a) {
      const num = (v: unknown, name: string) => {
        if (v === undefined || v === null) return undefined;
        if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) throw new CliError(`telegram history: ${name} must be a whole number`, 1, "invalid");
        return v;
      };
      const before = num(a?.before, "before"), after = num(a?.after, "after");
      const limit = Math.min(HISTORY_PAGE_MAX, Math.max(1, num(a?.limit, "limit") ?? HISTORY_PAGE));
      if (a?.q !== undefined && typeof a.q !== "string") throw new CliError("telegram history: q must be text", 1, "invalid");
      const q = a?.q?.trim() ?? "";
      if (q.length > HISTORY_Q_MAX) throw new CliError(`telegram history: q is at most ${HISTORY_Q_MAX} characters`, 1, "invalid");
      const where: string[] = [], params: (string | number)[] = [];
      if (before !== undefined) (where.push("id < ?"), params.push(before));
      if (after !== undefined) (where.push("id > ?"), params.push(after));
      if (q) (where.push("(text LIKE ? ESCAPE '\\' OR json_extract(media, '$.name') LIKE ? ESCAPE '\\')"), params.push(likePattern(q), likePattern(q)));
      const asc = after !== undefined && before === undefined; // newer than `after`; otherwise the newest page (before `before`)
      const rows = db.query<Row, (string | number)[]>(
        `SELECT * FROM tg_messages ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id ${asc ? "ASC" : "DESC"} LIMIT ?`,
      ).all(...params, limit + 1);
      const page = rows.slice(0, limit);
      return { messages: (asc ? page : page.reverse()).map(toItem), more: rows.length > limit };
    },
    prune(now) {
      try {
        const old = db.query<{ file: string | null }, [number, number]>(
          "SELECT json_extract(media, '$.file') AS file FROM tg_messages WHERE at < ? OR id <= (SELECT id FROM tg_messages ORDER BY id DESC LIMIT 1 OFFSET ?)",
        ).all(now - HISTORY_KEEP_MS, HISTORY_MAX_ROWS);
        db.query("DELETE FROM tg_messages WHERE at < ? OR id <= (SELECT id FROM tg_messages ORDER BY id DESC LIMIT 1 OFFSET ?)").run(now - HISTORY_KEEP_MS, HISTORY_MAX_ROWS);
        dropFiles(d.mediaDir, old.map((r) => r.file));
        pruneMedia(db, d.mediaDir, now);
      } catch (err) {
        d.log(`telegram: history retention not applied: ${msg(err)}`);
      }
    },
    close: () => db.close(),
  };
}

/** Opens history.db and its media folder; a failure is logged and the channel runs without a history. */
export function openHistory(w: Pick<HistoryDeps, "redact" | "now" | "log">, dir = telegramDir()): TelegramHistory | undefined {
  try {
    return createHistory({ ...w, db: openTelegramDb(join(dir, "history.db"), HISTORY_MIGRATIONS), mediaDir: join(dir, "media") });
  } catch (err) {
    w.log(`telegram: the conversation history is off: ${msg(err)}`);
    return undefined;
  }
}

/** What the history verbs use of the running channel. */
export interface HistoryVerbContext { svc: Pick<TelegramServices, "store" | "pairing" | "history">; dashKey: string; push: (item: OutItem) => boolean }

/** `telegram.history` and `telegram.note`: dashboard-only (the dashboard key). */
export function historyVerbs(c: HistoryVerbContext): HostHandlers {
  const { svc } = c;
  const history: HostHandler<"telegram.history"> = (a) => {
    requireDashboardKey(c.dashKey, a);
    const page = svc.history?.list(a) ?? { messages: [], more: false };
    // Queued rows, oldest first; last_error is never exposed.
    const queued = a?.before === undefined && !(typeof a?.q === "string" && a.q.trim()) ? svc.store.due(Number.MAX_SAFE_INTEGER, OUTBOX_MAX).map((r) => ({ id: `q${r.id}`, at: new Date(r.createdAt).toISOString(), kind: r.kind, text: r.text, attempts: r.attempts })) : [];
    const botId = Number(svc.store.get("botId"));
    return { ...page, queued, linked: !!svc.pairing.owner(), bot: botId ? { name: svc.store.get("botName") ?? "", username: svc.store.get("botUsername") ?? "" } : null };
  };
  const note: HostHandler<"telegram.note"> = (a) => {
    requireDashboardKey(c.dashKey, a);
    if (typeof a?.text !== "string" || !a.text.trim()) throw new CliError("telegram note: the text is empty", 1, "invalid");
    if (a.text.length > SEND_TEXT_MAX) throw new CliError(`telegram note: the text is ${a.text.length} characters; the limit is ${SEND_TEXT_MAX}`, 1, "invalid");
    if (!svc.pairing.owner()) return { status: "not-linked" };
    if (!c.push({ kind: "other", urgent: true, text: a.text, dedupe: `${NOTE_DEDUPE}${randomUUID()}`, why: "order" })) throw new CliError("telegram note: the Telegram queue has no room right now; try again in a minute", 1, "conflict");
    return { status: "queued" };
  };
  const handlers: { [V in keyof TelegramHistoryVerbs]: HostHandler<V> } = { "telegram.history": history, "telegram.note": note };
  return handlers as HostHandlers;
}
