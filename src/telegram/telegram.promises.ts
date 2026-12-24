import type { HostArgs, HostResult, HostVerb } from "../host/host.types.ts";
import { listReminders } from "../reminders/reminder.store.ts";
import { NEXT_SESSION, REMINDER_TEXT_MAX, type Reminder } from "../reminders/reminder.types.ts";
import { sweptRef } from "../tasks/tasks.finish.ts";
import { OPEN_STATUSES, taskRef, type Task } from "../tasks/tasks.types.ts";
import type { TelegramFollow } from "./telegram.follow.ts";
import { STATUS_HEAD } from "./telegram.label.ts";
import type { Reminded } from "./telegram.reminded.ts";
import type { ChannelOrigin, OutItem } from "./telegram.types.ts";

// Promises made in a Telegram conversation: reminders and tasks with a Telegram origin (telegram.follow.ts). A reminder that
// came due is sent to that chat; tasks done since the last tick go out as one batched, non-urgent notice. Each is sent once:
// its key is recorded in follow.json, so a host restart does not repeat it. While workers run or promises are open, a
// Telegram message carries a status line listing them, so "how is it going?" is answered about the running job.
// Every other reminder with a time (set in the dashboard, the CLI or by a manager) also goes to the chat when due, once per
// id and due time (telegram.reminded.ts), unless it says `telegram: false` or the setting `telegram.reminders` is off.
// Agent-written texts (worker briefs, reminder and task texts) are always quoted, never part of the host's own wording.

/** A reminder that fired or a task done longer ago than this is not sent any more (a host that was down a day). */
export const PROMISE_LOOKBACK_MS = 24 * 60 * 60_000;
/** Reminders read per tick, and tasks per list call. */
const READ_MAX = 200;
/** Items named in the status line and in a batch of done tasks; the rest are counted. */
const LIST_ITEMS = 5;
const TITLE_MAX = 80;
const MIN_MS = 60_000;
const LIVE_WORKERS = new Set(["running", "stopping", "paused"]);

export interface PromiseDeps {
  /** A host verb through its normal handler (workers.list, tasks.list). */
  call: <V extends HostVerb>(verb: V, args: HostArgs<V>) => Promise<HostResult<V>>;
  /** Queues a message to the owner (a due reminder: urgent, it is what he asked for). */
  push: (item: OutItem) => void;
  /** Sends through the notifier (kind switch, quiet hours, the manager's follow-up rate): a manager's batched done-tasks notice. */
  followUp: (managerId: string, text: string, dedupe: string, keys: string[]) => void;
  /** What was already sent to a manager's chat (persisted). */
  follow: Pick<TelegramFollow, "seen" | "sent">;
  /** Due reminders from any source already sent (persisted; telegram.reminded.ts). */
  reminded: Reminded;
  /** Setting `telegram.reminders`: every due reminder with a time goes out, not only those promised in the chat. */
  remindAll: () => boolean;
  /** The paired chat's ref (`chatRefOf`); null when unpaired. */
  chatRef: () => string | null;
  now: () => number;
  /** test-only: the reminders, instead of reading the store. */
  reminders?: () => Promise<Reminder[]>;
}

export interface TelegramPromises {
  /** The STATUS_HEAD line for a message to `managerId`, or null when nothing runs and nothing is promised. */
  statusNote(managerId: string): Promise<string | null>;
  /** Sends due reminders and done tasks promised in the paired chat. */
  tick(): Promise<void>;
}

/** Agent text as a quoted, one-line, capped string. */
export const quote = (s: string, max = TITLE_MAX): string => {
  const t = s.replace(/\s+/g, " ").trim();
  return JSON.stringify(t.length <= max ? t : `${t.slice(0, max - 1)}…`);
};
const pad2 = (n: number) => String(n).padStart(2, "0");
/** A due time as local `YYYY-MM-DD HH:MM`. */
const dueText = (iso: string) => {
  const t = new Date(iso);
  return `${t.getFullYear()}-${pad2(t.getMonth() + 1)}-${pad2(t.getDate())} ${pad2(t.getHours())}:${pad2(t.getMinutes())}`;
};
/** The Telegram text of a due reminder set anywhere (the panel, the Reminders page, the CLI, a manager). */
export const reminderText = (r: Pick<Reminder, "text" | "due">): string =>
  `Reminder: ${quote(r.text, REMINDER_TEXT_MAX)}\nDue ${dueText(r.due)}. Open Reminders in the dashboard to snooze it or mark it done.`;
const ours = (o: ChannelOrigin | null | undefined, ref: string | null): boolean => !!ref && o?.channel === "telegram" && o.chatRef === ref;
const openReminder = (r: Reminder) => r.status === "open" || r.status === "snoozed";
const managerOf = (author: string) => (author.startsWith("manager:") ? author.slice("manager:".length) : null);
const listed = (items: string[], sep: string) => `${items.slice(0, LIST_ITEMS).join(sep)}${items.length > LIST_ITEMS ? `${sep}and ${items.length - LIST_ITEMS} more` : ""}`;

/** Creates the promise sender. */
export function createPromises(d: PromiseDeps): TelegramPromises {
  const reminders = d.reminders ?? (async () => (await listReminders({ limit: READ_MAX })).items);
  const tasks = async (a: HostArgs<"tasks.list">): Promise<Task[]> => (await d.call("tasks.list", { limit: READ_MAX, ...a })).items;
  /** Closed by the one-time pass over old requests: old work, so no news. */
  const swept = async (id: number): Promise<boolean> => sweptRef((await d.call("tasks.get", { id })).history.find((h) => h.kind === "status")?.ref ?? null);

  return {
    async statusNote(managerId) {
      const ref = d.chatRef();
      const now = d.now();
      const { workers } = await d.call("workers.list", { managerId });
      const items = [
        ...workers.filter((w) => LIVE_WORKERS.has(w.status)).map((w) =>
          `worker ${w.name ?? w.type} (${w.type}, ${w.status} ${Math.max(0, Math.floor((now - Date.parse(w.startedAt)) / MIN_MS))} min) ${quote(w.description)}`),
        ...(await reminders()).filter((r) => openReminder(r) && r.author === `manager:${managerId}` && ours(r.origin, ref)).map((r) => `reminder ${r.id} ${quote(r.text)}`),
        ...(await tasks({ managerId, status: [...OPEN_STATUSES] })).filter((t) => ours(t.origin, ref)).map((t) => `task ${taskRef(t.id)} [${t.status}] ${quote(t.title)}`),
      ];
      return items.length ? `${STATUS_HEAD} ${listed(items, "; ")}.` : null;
    },
    async tick() {
      const ref = d.chatRef();
      if (!ref) return;
      const now = d.now();
      const since = now - PROMISE_LOOKBACK_MS;
      for (const r of await reminders()) {
        if (r.telegram === false) continue;
        const mgr = managerOf(r.author);
        if (mgr && ours(r.origin, ref)) {
          const key = `reminder:${r.id}:${r.notifiedAt}`;
          if (!r.notifiedAt || Date.parse(r.notifiedAt) < since || d.follow.seen(mgr, key)) continue;
          d.follow.sent(mgr, [key]);
          d.push({ kind: "other", urgent: true, text: `Reminder the manager set for you (${r.id}): ${quote(r.text)}`, dedupe: `promise:${key}`, why: "order" });
          continue;
        }
        // Any other reminder with a time: the owner asked for it, so it is urgent, on the same path as a promised one.
        const at = Date.parse(r.due);
        const key = `${r.id}:${r.due}`;
        if (!d.remindAll() || !openReminder(r) || r.due === NEXT_SESSION || r.fromNextSession || Number.isNaN(at) || at > now || at < since || d.reminded.seen(key)) continue;
        d.reminded.add(key);
        d.push({ kind: "other", urgent: true, text: reminderText(r), dedupe: `reminder:${key}`, why: "order" });
      }
      const unseen = (await tasks({ status: ["done"] })).filter((t) => t.managerId && t.doneAt && t.doneAt >= since && ours(t.origin, ref) && !d.follow.seen(t.managerId, `task:${t.id}`));
      const done: Task[] = [];
      for (const t of unseen) if (!(await swept(t.id))) done.push(t);
      // One notice per manager: each manager's follow-up rate applies to its own notice (telegram.followup.gate.ts).
      for (const mgr of new Set(done.map((t) => t.managerId!))) {
        const mine = done.filter((t) => t.managerId === mgr);
        // Marked sent by the notifier once it went out (`keys`), so a held notice is offered again, never lost.
        const lines = mine.map((t) => `${taskRef(t.id)} ${quote(t.title)}${t.unverified ? " [unverified]" : ""}`);
        d.followUp(mgr, `Done, as the manager promised: ${listed(lines, "; ")}`, `promise:tasks:${mine.map((t) => t.id).join(",")}`, mine.map((t) => `task:${t.id}`));
      }
    },
  };
}
