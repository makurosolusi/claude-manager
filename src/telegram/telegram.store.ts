import type { TelegramDbDeps, TelegramStore, TgStateKey } from "./telegram.contracts.ts";
import type { OutItem, OutRow, SentRecord, TgButton, TgKind } from "./telegram.types.ts";

/** How long a sent message stays editable and deduped (tg_sent rows). */
export const SENT_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

interface OutboxRow {
  id: number; kind: string; text: string; buttons: string | null; dedupe: string | null; urgent: number;
  attempts: number; next_at: number; created_at: number; last_error: string | null; manager_id: string | null;
}
interface SentRow { dedupe: string; chat_id: number; message_id: number; kind: string; sent_at: number }

const toOutRow = (r: OutboxRow): OutRow => ({
  id: r.id, kind: r.kind as TgKind, text: r.text, urgent: r.urgent === 1, attempts: r.attempts, nextAt: r.next_at,
  createdAt: r.created_at, lastError: r.last_error,
  ...(r.buttons ? { buttons: JSON.parse(r.buttons) as TgButton[][] } : {}),
  ...(r.dedupe ? { dedupe: r.dedupe } : {}),
  ...(r.manager_id ? { managerId: r.manager_id } : {}),
});

/** telegram.db access over an open database (`openTelegramDb`). */
export function createStore(deps: TelegramDbDeps): TelegramStore {
  const { db } = deps;
  // Added without a new user_version, so an update that is rolled back still opens telegram.db.
  db.transaction(() => {
    if (!db.query("SELECT 1 FROM pragma_table_info('tg_outbox') WHERE name = 'manager_id'").get()) db.run("ALTER TABLE tg_outbox ADD COLUMN manager_id TEXT");
  }).immediate();
  const getState = db.query<{ value: string }, [string]>("SELECT value FROM tg_state WHERE key = ?");
  const putState = db.query<unknown, [string, string]>("INSERT INTO tg_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  const delState = db.query<unknown, [string]>("DELETE FROM tg_state WHERE key = ?");
  const sentRow = db.query<SentRow, [string]>("SELECT * FROM tg_sent WHERE dedupe = ?");
  const queued = db.query<{ id: number }, [string]>("SELECT id FROM tg_outbox WHERE dedupe = ?");

  const get = (key: TgStateKey) => getState.get(key)?.value ?? null;
  const set = (key: TgStateKey, value: string | null) => void (value === null ? delState.run(key) : putState.run(key, value));

  const enqueue = db.transaction((item: OutItem, now: number): number | null => {
    if (item.dedupe && (sentRow.get(item.dedupe) || queued.get(item.dedupe))) return null;
    const r = db.query("INSERT INTO tg_outbox (kind, text, buttons, dedupe, urgent, next_at, created_at, manager_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(item.kind, item.text, item.buttons ? JSON.stringify(item.buttons) : null, item.dedupe ?? null, item.urgent ? 1 : 0, now, now, item.managerId ?? null);
    return Number(r.lastInsertRowid);
  });

  const finish = db.transaction((id: number, sent: { chatId: number; messageId: number } | null, now: number) => {
    const row = db.query<{ kind: string; dedupe: string | null }, [number]>("SELECT kind, dedupe FROM tg_outbox WHERE id = ?").get(id);
    if (!row) return;
    if (sent && row.dedupe) {
      db.query("INSERT OR REPLACE INTO tg_sent (dedupe, chat_id, message_id, kind, sent_at) VALUES (?, ?, ?, ?, ?)")
        .run(row.dedupe, sent.chatId, sent.messageId, row.kind, now);
    }
    db.query("DELETE FROM tg_outbox WHERE id = ?").run(id);
  });

  return {
    get,
    set,
    offset() {
      const v = Number(get("offset"));
      return Number.isSafeInteger(v) && v > 0 ? v : 0;
    },
    setOffset(next) {
      if (!Number.isSafeInteger(next) || next < 0) throw new Error(`telegram store: bad offset ${next}`);
      set("offset", next === 0 ? null : String(next));
    },
    enqueue: (item, now) => enqueue(item, now),
    due(now, limit) {
      return db.query<OutboxRow, [number, number]>("SELECT * FROM tg_outbox WHERE next_at <= ? ORDER BY id LIMIT ?").all(now, limit).map(toOutRow);
    },
    retry(id, nextAt, error) {
      db.query("UPDATE tg_outbox SET attempts = attempts + 1, next_at = ?, last_error = ? WHERE id = ?").run(nextAt, error, id);
    },
    finish: (id, sent, now) => finish(id, sent, now),
    sent(dedupe) {
      const r = sentRow.get(dedupe);
      return r ? ({ dedupe: r.dedupe, chatId: r.chat_id, messageId: r.message_id, kind: r.kind as TgKind, sentAt: r.sent_at } satisfies SentRecord) : null;
    },
    size: () => db.query<{ n: number }, []>("SELECT count(*) AS n FROM tg_outbox").get()!.n,
    prune(now) {
      db.query("DELETE FROM tg_sent WHERE sent_at < ?").run(now - SENT_KEEP_MS);
      db.query("DELETE FROM tg_callbacks WHERE expires_at <= ? AND (action NOT LIKE 'apps.%' OR expires_at <= ?)").run(now, now - SENT_KEEP_MS);
    },
    close: () => db.close(),
  };
}
