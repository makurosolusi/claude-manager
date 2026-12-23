import type { NeedItem, NeedKind } from "../needs/needs.types.ts";
import type { OwnerLang } from "../telegram/telegram.lang.ts";
import type { SinceCost, SinceList, Span } from "./since.types.ts";

// The one Telegram message of the morning: when it is due and what it says. No model writes it.

/** From this time on this computer's clock; past the end of the morning the day goes without one. */
export const MORNING_AT = { hour: 7, minute: 30 } as const;
const MORNING_ENDS_HOUR = 12;
/** "Yesterday evening" starts here. */
const EVENING_HOUR = 18;
/** Names per line; the rest are counted. */
const NAMES_MAX = 3;
const NAME_MAX = 80;
/** Kinds named by their title when it is about one task or chat; the rest are only counted: a friend's name, a command, the app's own English words. */
const NAMED: ReadonlySet<NeedKind> = new Set<NeedKind>(["question", "finished"]);

const pad = (n: number) => String(n).padStart(2, "0");
/** The local day, "2026-12-23". */
export const dayOf = (now: number): string => { const t = new Date(now); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`; };
const clock = (ms: number): string => { const t = new Date(ms); return `${pad(t.getHours())}:${pad(t.getMinutes())}`; };

/** It is morning and `last` (the day of the last summary) is not today. */
export function morningDue(now: number, last: string | null): boolean {
  const t = new Date(now);
  const at = t.getHours() * 60 + t.getMinutes();
  return last !== dayOf(now) && at >= MORNING_AT.hour * 60 + MORNING_AT.minute && at < MORNING_ENDS_HOUR * 60;
}

/** From yesterday evening until now. */
export function overnight(now: number): Span {
  const t = new Date(now);
  return { from: new Date(t.getFullYear(), t.getMonth(), t.getDate() - 1, EVENING_HOUR).getTime(), to: now };
}

/** Midnight at the end of today. */
export function endOfDay(now: number): number {
  const t = new Date(now);
  return new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1).getTime();
}

export interface Morning {
  span: Span;
  finished: SinceList;
  stuck: SinceList;
  waits: readonly Pick<NeedItem, "kind" | "title" | "taskId">[];
  cost: SinceCost | null;
  /** Reminders and jobs that come up today. */
  plan: readonly { at: number; text: string }[];
}

const WORDS = {
  id: { hello: "Selamat pagi.", since: (t: string) => `Sejak kemarin ${t}:`, finished: "selesai", stuck: "macet atau gagal", waits: "menunggu Anda", more: (n: number) => `dan ${n} lagi`, cost: "Biaya", about: "sekitar", today: "Hari ini" },
  en: { hello: "Good morning.", since: (t: string) => `Since yesterday ${t}:`, finished: "finished", stuck: "stuck or failed", waits: "waiting for you", more: (n: number) => `and ${n} more`, cost: "Cost", about: "about", today: "Today" },
} as const;

const cut = (s: string) => { const c = Array.from(s); return c.length > NAME_MAX ? `${c.slice(0, NAME_MAX - 1).join("")}…` : s; };

/** The message, or null on a day with nothing to say. What is planned and what it cost come along, but are no news alone. */
export function morningText(m: Morning, lang: OwnerLang): string | null {
  if (!m.finished.count && !m.stuck.count && !m.waits.length) return null;
  const w = WORDS[lang];
  const line = (count: number, what: string, names: readonly string[]): string[] => {
    if (!count) return [];
    const said = names.slice(0, NAMES_MAX).map(cut);
    const left = count - said.length;
    return [`• ${count} ${what}${said.length ? `: ${said.join("; ")}${left > 0 ? ` ${w.more(left)}` : ""}` : ""}`];
  };
  const named = m.waits.filter((i) => NAMED.has(i.kind) && (i.kind === "question" || i.taskId !== null)).map((i) => i.title);
  const plan = m.plan.toSorted((a, b) => a.at - b.at);
  const usd = m.cost?.usd.toFixed(2);
  return [
    `${w.hello} ${w.since(clock(m.span.from))}`,
    ...line(m.finished.count, w.finished, m.finished.items.map((i) => i.title)),
    ...line(m.stuck.count, w.stuck, m.stuck.items.map((i) => i.title)),
    ...line(m.waits.length, w.waits, named),
    ...(m.cost ? [`• ${w.cost}: ${m.cost.about ? `${w.about} ` : ""}$${lang === "id" ? usd!.replace(".", ",") : usd}`] : []),
    ...(plan.length ? [`${w.today}: ${plan.slice(0, NAMES_MAX).map((p) => `${clock(p.at)} ${cut(p.text)}`).join("; ")}${plan.length > NAMES_MAX ? ` ${w.more(plan.length - NAMES_MAX)}` : ""}`] : []),
  ].join("\n");
}
