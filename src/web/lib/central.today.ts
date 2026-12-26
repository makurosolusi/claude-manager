// What Central's "Today" block says, most urgent first (docs/plans/ux-daily-pages-t1662.md, Central). Pure.
import { BUDGET_ROUTE } from "./budget.model.ts";
import type { ToneKey } from "./color.tokens.ts";
import { fmtInt, fmtUsd } from "./format.ts";
import { hashHref } from "./hash.route.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    waits: (n: number) => `${n} ${n === 1 ? "thing waits" : "things wait"} for you`, open: "Open",
    stuck: (name: string) => `${name} is stuck`, openChat: "Open its chat",
    limit: (spent: string, limit: string) => `Today's limit is reached: about ${spent} of ${limit}`, paused: "Paused by budget", budget: "Open budget",
    due: (n: number) => `${n} ${n === 1 ? "reminder is" : "reminders are"} due`, reminders: "Open reminders", unread: "Couldn't read your reminders",
    tasks: (n: number) => `${n} ${n === 1 ? "task is" : "tasks are"} stuck`,
    done: (n: number) => `${n} done since you left`, see: "See them",
    checking: "Checking…", unknown: "Couldn't check what waits for you", again: "Try again", readOnly: "You can look here, not answer.",
    partial: "Nothing waits for you; some checks failed", calm: "Nothing needs you.",
    atWork: (n: number) => `Nothing needs you. ${n} ${n === 1 ? "manager" : "managers"} at work.`,
  },
  {
    waits: (n) => `${fmtInt(n)} hal menunggu Anda`, open: "Buka",
    stuck: (name) => `${name} macet`, openChat: "Buka chat-nya",
    limit: (spent, limit) => `Batas hari ini tercapai: sekitar ${spent} dari ${limit}`, paused: "Dijeda oleh anggaran", budget: "Buka anggaran",
    due: (n) => `${fmtInt(n)} pengingat sudah waktunya`, reminders: "Buka pengingat", unread: "Pengingat tidak bisa dibaca",
    tasks: (n) => `${fmtInt(n)} tugas macet`,
    done: (n) => `${fmtInt(n)} selesai sejak Anda pergi`, see: "Lihat",
    checking: "Memeriksa…", unknown: "Tidak bisa memeriksa apa yang menunggu Anda", again: "Coba lagi", readOnly: "Di sini hanya bisa melihat.",
    partial: "Tidak ada yang menunggu; sebagian pemeriksaan gagal", calm: "Tidak ada yang perlu Anda.",
    atWork: (n) => `Tidak ada yang perlu Anda. ${fmtInt(n)} manager bekerja.`,
  },
);

/** How one read stands. */
export type ReadState = "ok" | "loading" | "failed";

export interface TodayInput {
  /** `ok`: the list is whole and fresh. */
  needs: ReadState;
  waits: number;
  /** Why the needs list is old or incomplete. */
  note?: string;
  readOnly: boolean;
  stuckProjects: readonly { name: string; managerId: string }[];
  /** Set only while a set limit is reached or a budget pause is on. */
  budget: { spentUsd: number; limitUsd: number } | "paused" | null;
  due: number;
  reminders: ReadState;
  /** Central's own stuck tasks that the needs list does not already ask about. */
  stuckTasks: number;
  /** Finished while he was away and not yet seen. */
  finished: number;
  working: number;
  /** The other reads together (projects, tasks, budget, since). */
  others: ReadState;
}

/** `needs`: go to the list. `retry`: read again. `since`: go to "Since you left". */
export type TodayAction = { label: string } & ({ href: string } | { run: "needs" | "retry" | "since" });
export interface TodayItem { key: string; tone: ToneKey; text: string; action?: TodayAction; hint?: string; /** Nothing to do: a phone draws no line for it. */ calm?: boolean }

export function todayItems(i: TodayInput): TodayItem[] {
  const t = SAY();
  const items: TodayItem[] = [];
  const hint = i.note || undefined;
  if (i.waits > 0) {
    const lines = [i.readOnly && t.readOnly, hint].filter(Boolean).join(" · ");
    items.push({ key: "needs", tone: "warning", text: t.waits(i.waits), action: { label: t.open, run: "needs" }, hint: lines || undefined });
  } else if (i.needs === "failed") {
    items.push({ key: "unknown", tone: "neutral", text: t.unknown, action: { label: t.again, run: "retry" }, hint });
  } else if (i.needs === "loading") {
    items.push({ key: "checking", tone: "neutral", text: t.checking });
  }
  for (const p of i.stuckProjects) items.push({ key: `stuck ${p.managerId}`, tone: "danger", text: t.stuck(p.name), action: { label: t.openChat, href: hashHref("/workspace", { chat: p.managerId }) } });
  if (i.budget) {
    const text = i.budget === "paused" ? t.paused : t.limit(fmtUsd(i.budget.spentUsd), fmtUsd(i.budget.limitUsd));
    items.push({ key: "budget", tone: "danger", text, action: { label: t.budget, href: hashHref(BUDGET_ROUTE) } });
  }
  if (i.due > 0) items.push({ key: "due", tone: "warning", text: t.due(i.due), action: { label: t.reminders, href: hashHref("/reminders") } });
  if (i.stuckTasks > 0) items.push({ key: "tasks", tone: "warning", text: t.tasks(i.stuckTasks), action: { label: t.see, href: hashHref("/tasks", { status: "blocked" }) } });
  if (i.finished > 0) items.push({ key: "since", tone: "info", text: t.done(i.finished), action: { label: t.see, run: "since" } });
  if (i.reminders === "failed") items.push({ key: "unread", tone: "neutral", text: t.unread, action: { label: t.reminders, href: hashHref("/reminders") } });
  if (items.length) return items;
  if (i.reminders === "loading" || i.others === "loading") return [{ key: "checking", tone: "neutral", text: t.checking }];
  if (i.others === "failed") return [{ key: "partial", tone: "neutral", text: t.partial, action: { label: t.again, run: "retry" } }];
  return [{ key: "calm", tone: "success", text: i.working > 0 ? t.atWork(i.working) : t.calm, calm: true }];
}
