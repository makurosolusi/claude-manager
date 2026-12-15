import type { ChannelOrigin } from "../telegram/telegram.types.ts";

export const REMINDER_STATUSES = ["open", "snoozed", "done", "deleted"] as const;
export type ReminderStatus = (typeof REMINDER_STATUSES)[number];
export const REMINDER_TEXT_MAX = 300;
/** `due` of a reminder that fires at the next session start instead of at a time. */
export const NEXT_SESSION = "next-session";

/** `owner`, or `manager:<id>`. */
export type Actor = string;

export interface Reminder {
  id: string; // "r<n>"
  text: string;
  due: string; // ISO time or NEXT_SESSION
  scope: "project" | "global";
  project?: string;
  author: Actor;
  status: ReminderStatus;
  createdAt: string;
  updatedAt: string;
  notifiedAt?: string;
  /** The Telegram chat it was promised in (added during a Telegram-followed turn); it is sent there when due. */
  origin?: ChannelOrigin;
}

export type HistoryOp = "add" | "edit" | "snooze" | "done" | "rm" | "due";
export interface HistoryLine { at: string; by: Actor | "system"; op: HistoryOp; id: string; before?: Reminder; after?: Reminder }

export interface ReminderPage { items: Reminder[]; next?: number }
