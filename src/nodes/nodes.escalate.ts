import type { Database } from "bun:sqlite";
import { NOTIFY_TITLE_MAX, runNotify } from "../host/notify.ts";
import { immediate } from "./nodes.db.ts";
import type { NodesSettings } from "./nodes.config.ts";
import { listedAck, principalsUnseen } from "./nodes.outbox.ts";
import { telegramEscalateTick } from "./nodes.telegram.ts";
import { cleanLine } from "./nodes.text.ts";

const MIN_MS = 60_000;
/** How often the node host checks for reports to escalate. */
export const ESCALATE_TICK_MS = 60_000;
const TITLE_CLEAN_MAX = 200;
const MIN_TITLE = 10;

export interface EscalateDeps {
  db: Database;
  settings: Pick<NodesSettings, "escalateAfterMin">;
  notifyCommand: string[] | null;
  now: () => number;
  log: (line: string) => void;
  nodeName: string;
  /** Test seam; defaults to the real notify runner. */
  notify?: typeof runNotify;
  /** false = no Telegram fallback step (test seam). */
  telegram?: false;
}

/**
 * One escalation pass: when no listed follower was seen within `escalateAfterMin` minutes, sends one notification
 * for the unescalated, unacked blocker/approval/alert items older than that, then marks them. A failed notify leaves
 * them unmarked so the next tick retries. Never throws.
 */
export async function escalateTick(d: EscalateDeps): Promise<void> {
  const n = d.settings.escalateAfterMin;
  try {
    if (n === null) return;
    const now = d.now();
    const cutoff = now - n * MIN_MS;
    if (!principalsUnseen(d.db, n, now)) return;
    const rows = d.db.query<{ rowid: number; title: string }, [number, number]>(
      "SELECT rowid, title FROM outbox WHERE kind IN ('blocker', 'approval', 'alert') AND escalatedAt IS NULL AND createdAt <= ? AND rowid > ? ORDER BY rowid",
    ).all(cutoff, listedAck(d.db));
    if (rows.length === 0) return;
    const more = rows.length > 1 ? ` (+${rows.length - 1} more)` : "";
    const head = `${cleanLine(d.nodeName, TITLE_CLEAN_MAX)}: `;
    // The notifier cuts at NOTIFY_TITLE_MAX; cut the first title, not the "(+K more)" tail.
    const title = `${head}${cleanLine(rows[0]!.title, Math.max(MIN_TITLE, NOTIFY_TITLE_MAX - head.length - more.length))}${more}`;
    const res = await (d.notify ?? runNotify)(d.notifyCommand, { kind: "node", managerId: "nodes", title });
    if (!res.ok) { d.log(`nodes escalation notify failed: ${res.error}`); return; }
    immediate(d.db, () => {
      for (const r of rows) d.db.run("UPDATE outbox SET escalatedAt = ? WHERE rowid = ? AND escalatedAt IS NULL", [now, r.rowid]);
    });
  } catch (err) {
    d.log(`nodes escalation failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Runs `escalateTick` and the send-only Telegram step (nodes.telegram.ts) every minute; `dispose` stops it. */
export function startEscalation(d: EscalateDeps): { dispose: () => void } {
  const timer = setInterval(() => {
    void escalateTick(d);
    if (d.telegram !== false) void telegramEscalateTick(d);
  }, ESCALATE_TICK_MS);
  return { dispose: () => clearInterval(timer) };
}
