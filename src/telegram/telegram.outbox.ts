import { hostLog } from "../host/host.state.ts";
import { backoffDelay } from "../nodes/nodes.supervisor.stream.ts";
import { isParseError } from "./telegram.api.ts";
import type { OutboxDeps, TelegramOutbox } from "./telegram.contracts.ts";
import { clipPart, formatCaption, formatParts } from "./telegram.format.ts";
import { TG_TEXT_MAX } from "./telegram.text.ts";
import { TgApiError, type OutItem, type OutRow, type TgApi, type TgMessage } from "./telegram.types.ts";

// The outbox keeps every item in tg_outbox (M7) until Telegram accepts it, so a restart re-sends what is pending; the
// dedupe key (tg_sent) keeps a re-sent approval from arriving twice. One loop sends to the owner's chat at most 1/s.

/** Telegram's per-chat rate: one message per second. */
export const PER_CHAT_GAP_MS = 1000;
/** Queue cap; beyond it new items are dropped rather than flooding the owner later. */
export const OUTBOX_MAX = 200;
/** Attempts before a failing item is dropped. */
export const OUTBOX_MAX_ATTEMPTS = 5;
/** Parts one item may take; the rest is cut with a note pointing at the dashboard. */
export const OUTBOX_MAX_PARTS = 5;
/** Idle wait between queue checks when nothing is due (push wakes it early). */
export const OUTBOX_IDLE_MS = 5_000;
/** Wait while there is no usable token or no paired chat. */
export const OUTBOX_PARKED_MS = 30_000;

const CUT_NOTE = "\n\n(cut here; the full text is in the dashboard)";

/** Thrown by `pace` when the outbox stopped before an item's first part: nothing went out, the row stays due as stored. */
class Stopped extends Error {}

/** Test seams: a clock-driven sleep, the jitter source and the log. */
export interface OutboxOptions {
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  log?: (line: string) => void;
  /** True in the owner's quiet hours: what still goes out then (urgent items) is sent silently. */
  quiet?: (now: number) => boolean;
}

/** A 4xx the item itself causes (bad request, bot blocked); network, 5xx and a dead token (401) are worth waiting out. */
const permanent = (err: unknown): boolean => err instanceof TgApiError && err.code >= 400 && err.code < 500 && err.code !== 401;

/** Sends `text` (Markdown) as HTML parts (buttons on the last part); a part Telegram cannot parse is resent as clean plain text. */
async function sendParts(api: TgApi, chatId: number, item: OutItem, paceBefore: (first: boolean) => Promise<void>, silent: boolean): Promise<number[]> {
  let parts = formatParts(item.text);
  if (parts.length > OUTBOX_MAX_PARTS) parts = [...parts.slice(0, OUTBOX_MAX_PARTS - 1), clipPart(parts[OUTBOX_MAX_PARTS - 1]!, TG_TEXT_MAX, CUT_NOTE)];
  const ids: number[] = [];
  for (const [i, part] of parts.entries()) {
    const markup = { ...(i === parts.length - 1 && item.buttons?.length ? { reply_markup: { inline_keyboard: item.buttons } } : {}), ...(silent ? { disable_notification: true } : {}) };
    await paceBefore(i === 0);
    let msg: TgMessage;
    try {
      msg = await api.call<TgMessage>("sendMessage", { chat_id: chatId, text: part.html, parse_mode: "HTML", ...markup });
    } catch (err) {
      if (!isParseError(err)) throw err;
      await paceBefore(false);
      msg = await api.call<TgMessage>("sendMessage", { chat_id: chatId, text: part.plain, ...markup });
    }
    ids.push(msg.message_id);
  }
  return ids;
}

/** The persistent outbox that sends queued items to the paired owner. */
export function createOutbox(deps: OutboxDeps, opts: OutboxOptions = {}): TelegramOutbox {
  const random = opts.random ?? Math.random;
  const log = opts.log ?? hostLog;
  let running = false;
  let loop: Promise<void> | null = null;
  let lastSentAt = -Infinity;
  let pausedUntil = 0;
  let wake: (() => void) | null = null;

  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => {
    const timer = setTimeout(() => { wake = null; resolve(); }, ms);
    wake = () => { clearTimeout(timer); wake = null; resolve(); };
  }));

  /**
   * Waits out the per-chat gap and any 429 pause, then stamps the send. A stop before an item's first part throws
   * `Stopped` (the next host sends the row); once a part went out the item is finished, so no part is ever sent twice.
   */
  async function pace(first: boolean): Promise<void> {
    const at = Math.max(lastSentAt + PER_CHAT_GAP_MS, pausedUntil);
    for (let wait = at - deps.now(); ; wait = at - deps.now()) {
      if (first && !running) throw new Stopped("telegram outbox: stopped before sending");
      if (wait <= 0) break;
      await sleep(wait); // stop() wakes it early: the loop re-checks, and a later part waits out the rest of the gap
    }
    lastSentAt = deps.now();
  }

  function failed(row: OutRow, err: unknown): void {
    const why = err instanceof Error ? err.message : String(err);
    if (err instanceof TgApiError && err.code === 429 && err.retryAfter !== undefined) {
      pausedUntil = deps.now() + err.retryAfter * 1000;
      deps.store.retry(row.id, pausedUntil, why); // a rate limit is not the item's fault: it never leads to a drop
      return;
    }
    if (permanent(err) && row.attempts + 1 >= OUTBOX_MAX_ATTEMPTS) {
      log(`telegram outbox: dropped item ${row.id} (${row.kind}) after ${row.attempts + 1} attempts: ${why}`);
      deps.store.finish(row.id, null, deps.now());
      deps.onDropped?.(row);
      return;
    }
    deps.store.retry(row.id, deps.now() + backoffDelay(row.attempts, random), why);
  }

  /** `deps.stale`; when it cannot tell, the item goes out: a button on a settled question answers nothing. */
  async function isStale(dedupe: string): Promise<boolean> {
    try {
      return (await deps.stale?.(dedupe)) ?? false;
    } catch (err) {
      log(`telegram outbox: whether ${dedupe} still matters is unknown, so it is sent: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  async function sendRow(api: TgApi, chatId: number, row: OutRow): Promise<void> {
    if (row.dedupe && deps.store.sent(row.dedupe)) {
      deps.store.finish(row.id, null, deps.now()); // sent before a restart; the row outlived it
      return;
    }
    if (row.dedupe && (await isStale(row.dedupe))) {
      deps.store.finish(row.id, null, deps.now());
      deps.onSettled?.(row);
      return;
    }
    const item: OutItem = { kind: row.kind, text: deps.redact(row.text), urgent: row.urgent, ...(row.buttons ? { buttons: row.buttons } : {}), ...(row.dedupe ? { dedupe: row.dedupe } : {}), ...(row.managerId ? { managerId: row.managerId } : {}) };
    try {
      const ids = await sendParts(api, chatId, item, pace, opts.quiet?.(deps.now()) ?? false);
      deps.store.finish(row.id, { chatId, messageId: ids[ids.length - 1]! }, deps.now());
      deps.onSent?.(item, ids);
    } catch (err) {
      if (!(err instanceof Stopped)) failed(row, err);
    }
  }

  async function run(): Promise<void> {
    while (running) {
      const api = deps.api();
      const chatId = deps.chatId();
      if (!api || chatId === null) {
        await sleep(OUTBOX_PARKED_MS);
        continue;
      }
      if (pausedUntil > deps.now()) {
        await sleep(pausedUntil - deps.now());
        continue;
      }
      const [row] = deps.store.due(deps.now(), 1);
      if (!row) {
        await sleep(OUTBOX_IDLE_MS);
        continue;
      }
      await sendRow(api, chatId, row);
    }
  }

  return {
    push(item) {
      if (deps.chatId() === null || deps.store.size() >= OUTBOX_MAX || !item.text.trim()) return false;
      // Redacted before it is stored, so a secret never reaches telegram.db; redacted again at send time (M9).
      const dedupe = item.dedupe ?? item.newsKey;
      const id = deps.store.enqueue({ ...item, ...(dedupe ? { dedupe } : {}), text: deps.redact(item.text) }, deps.now());
      if (id === null) return false;
      wake?.();
      return true;
    },
    start() {
      if (running) return;
      running = true;
      loop = run().catch((err: unknown) => {
        running = false;
        log(`telegram outbox: loop stopped: ${(err as Error).message}`);
      });
    },
    /** Resolves once the loop returned: a send in flight is finished and recorded, an item not yet started stays due. */
    async stop() {
      running = false;
      wake?.();
      await loop;
      loop = null;
    },
    size: () => deps.store.size(),
  };
}

/** How `sendPhoto` sends: as a photo (default) or a file, under which name, silently, with what timeout. */
export interface PhotoOptions {
  method?: "sendPhoto" | "sendDocument" | "sendVideo" | "sendAnimation";
  filename?: string;
  silent?: boolean;
  timeoutMs?: number;
}

/** The form field each upload method takes its file in. */
const FILE_FIELD = { sendPhoto: "photo", sendDocument: "document", sendVideo: "video", sendAnimation: "animation" } as const;

/** Sends a photo (or a file, video or animation) with a redacted caption cut to 1024 characters; not queued (phase 2 screenshots). Returns the message id. */
export async function sendPhoto(deps: Pick<OutboxDeps, "api" | "chatId" | "redact">, photo: Blob, caption: string, o: PhotoOptions = {}): Promise<number> {
  const api = deps.api();
  const chatId = deps.chatId();
  const method = o.method ?? "sendPhoto";
  if (!api || chatId === null) throw new Error(`telegram ${method}: no usable token or no paired owner`);
  const form = new FormData();
  form.set("chat_id", String(chatId));
  form.set(FILE_FIELD[method], photo, o.filename ?? "screenshot.png");
  if (method === "sendVideo") form.set("supports_streaming", "true");
  if (o.silent) form.set("disable_notification", "true");
  const send = async () => (await api.call<TgMessage>(method, form, o.timeoutMs)).message_id;
  const text = formatCaption(deps.redact(caption));
  if (!text) return send();
  form.set("caption", text.html);
  form.set("parse_mode", "HTML");
  try {
    return await send();
  } catch (err) {
    if (!isParseError(err)) throw err;
    form.set("caption", text.plain);
    form.delete("parse_mode");
    return send();
  }
}

/** Sends a voice note (OGG/Opus, MP3 or M4A) without a caption, as a reply when asked; not queued. Returns the message id. */
export async function sendNote(deps: Pick<OutboxDeps, "api" | "chatId">, file: Blob, filename: string, o: { replyTo?: number; silent?: boolean; timeoutMs?: number } = {}): Promise<number> {
  const api = deps.api();
  const chatId = deps.chatId();
  if (!api || chatId === null) throw new Error("telegram sendVoice: no usable token or no paired owner");
  const form = new FormData();
  form.set("chat_id", String(chatId));
  form.set("voice", file, filename);
  if (o.replyTo !== undefined) form.set("reply_parameters", JSON.stringify({ message_id: o.replyTo, allow_sending_without_reply: true }));
  if (o.silent) form.set("disable_notification", "true");
  return (await api.call<TgMessage>("sendVoice", form, o.timeoutMs)).message_id;
}
