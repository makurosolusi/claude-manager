import { existsSync, readFileSync } from "node:fs";
import { remindersFile } from "../reminders/reminder.store.ts";
import { NEXT_SESSION, type Reminder } from "../reminders/reminder.types.ts";
import { readOpenSnapshot } from "../tasks/tasks.open.ts";
import { readFollow, type Exchange } from "./telegram.follow.ts";

// What the resume capsule keeps of the Telegram thread after a compaction: the last channel, the last few exchanges and
// the open promises (reminders and tasks with a Telegram origin). Sync file reads only (no sqlite): it runs in a hook.

export interface ChannelMemory {
  /** The follow-up window is still open: the manager's turns still go to the chat. */
  followed: boolean;
  /** Epoch ms of the last exchange; 0 when there was none. */
  lastAt: number;
  exchanges: Exchange[];
  /** One line per open reminder or task promised on Telegram. */
  promises: string[];
}

const readReminders = (): Reminder[] => {
  const path = remindersFile();
  if (!existsSync(path)) return [];
  const doc = JSON.parse(readFileSync(path, "utf8")) as { items?: Reminder[] };
  return Array.isArray(doc?.items) ? doc.items : [];
};

/** The Telegram thread of `managerId`, or null when it never talked over Telegram and promised nothing there. */
export function channelMemory(managerId: string, now: number): ChannelMemory | null {
  const e = readFollow()[managerId];
  const reminders = readReminders().filter((r) => (r.status === "open" || r.status === "snoozed") && r.author === `manager:${managerId}` && r.origin?.channel === "telegram");
  const tasks = (readOpenSnapshot()?.managers[managerId] ?? []).filter((t) => t.tg);
  const promises = [
    ...reminders.map((r) => `reminder ${r.id} (due ${r.due === NEXT_SESSION ? "next session" : r.due}): ${r.text}`),
    ...tasks.map((t) => `task T-${t.id} [${t.status}]: ${t.title}`),
  ];
  if (!e && !promises.length) return null;
  return { followed: !!e && e.until > now, lastAt: e?.lastAt ?? 0, exchanges: e?.exchanges ?? [], promises };
}
