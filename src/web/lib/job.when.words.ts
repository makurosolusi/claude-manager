import type { AskMissing, JobSchedule } from "../../jobs/job.types.ts";
import { words } from "../../lang/lang.ts";
import { fmtClock } from "./format.ts";
import { browserTimeZone, MON_FRI, weekdayShort } from "./job.schedule.ts";
import type { JobView } from "./jobs.client.ts";

// A schedule in words, for lists, pages and toasts. Apart from job.ask.ts so they do not load the sentence card with it.

const SAY = words(
  {
    locale: "en-GB", today: "today", tomorrow: "tomorrow", and: "and",
    everyMin: (n: number) => (n === 60 ? "Every hour" : n % 60 === 0 ? `Every ${n / 60} hours` : `Every ${n} minutes`),
    once: (day: string, at: string) => `Once, ${day} at ${at}`, monthly: (day: number, at: string) => `Monthly on day ${day} at ${at}`,
    daily: (at: string) => `Every day at ${at}`, workdays: (at: string) => `Working days at ${at}`, chosen: (days: string, at: string) => `Every ${days} at ${at}`,
    saved: (when: string) => `Saved. Runs ${when}.`, savedOnly: "Saved.",
    waits: (what: string) => `Saved as a draft. It turns on by itself once ${what}.`,
    missing: { claude: "Claude is signed in", telegram: "Telegram is linked", project: "the project is there" } satisfies Record<AskMissing, string>,
  },
  {
    locale: "id-ID", today: "hari ini", tomorrow: "besok", and: "dan",
    everyMin: (n) => (n === 60 ? "Setiap jam" : n % 60 === 0 ? `Setiap ${n / 60} jam` : `Setiap ${n} menit`),
    once: (day, at) => `Sekali, ${day} ${at}`, monthly: (day, at) => `Tanggal ${day} tiap bulan ${at}`,
    daily: (at) => `Setiap hari ${at}`, workdays: (at) => `Hari kerja ${at}`, chosen: (days, at) => `Setiap ${days} ${at}`,
    saved: (when) => `Tersimpan. Berjalan ${when}.`, savedOnly: "Tersimpan.",
    waits: (what) => `Tersimpan sebagai draf. Menyala sendiri begitu ${what}.`,
    missing: { claude: "Claude sudah masuk", telegram: "Telegram terhubung", project: "proyeknya ada" },
  },
);

/** "2026-12-27" of `d` in `tz`. */
const dayKey = (d: Date, tz: string): string => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
export const tomorrowKey = (tz: string, now: Date): string => dayKey(new Date(now.getTime() + 86_400_000), tz);

/** Indonesian writes "07.00". */
const clock = (at: string): string => (SAY().locale === "id-ID" ? at.replace(":", ".") : at);
const joined = (list: string[]): string => (list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} ${SAY().and} ${list.at(-1)}`);

/** "today", "tomorrow", else "3 Jan" (with the year when it is not this one). `key` is "YYYY-MM-DD" in `tz`. */
function dayWord(key: string, tz: string, now: Date): string {
  const t = SAY();
  if (key === dayKey(now, tz)) return t.today;
  if (key === tomorrowKey(tz, now)) return t.tomorrow;
  const year = key.slice(0, 4) === dayKey(now, tz).slice(0, 4) ? undefined : ("numeric" as const);
  // Noon on this computer's clock: the day reads the same wherever it is.
  return new Intl.DateTimeFormat(t.locale, { day: "numeric", month: "short", year }).format(new Date(`${key}T12:00:00`));
}

/** "Every day at 07:00 and 17:00" / "Setiap hari 07.00 dan 17.00". */
export function whenText(s: JobSchedule, now = new Date()): string {
  const t = SAY();
  if (s.every !== undefined) return t.everyMin(s.every);
  const at = joined([s.at!, ...(s.more ?? [])].sort().map(clock));
  if (s.on) return t.once(dayWord(s.on, s.tz, now), at);
  if (s.monthDay) return t.monthly(s.monthDay, at);
  if (!s.days?.length || s.days.length === 7) return t.daily(at);
  if (s.days.join() === MON_FRI.join()) return t.workdays(at);
  return t.chosen(s.days.map((d) => weekdayShort()[d]!).join(", "), at);
}

/** "tomorrow 07:00": when a saved job runs next, on this computer's clock. */
export function runText(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const tz = browserTimeZone();
  return `${dayWord(dayKey(d, tz), tz, now)} ${clock(fmtClock(d))}`;
}

/** The toast line after Save: when it runs next, or what a draft waits for. */
export function savedText(job: JobView, now = new Date()): string {
  const t = SAY();
  if (job.draft) return t.waits(job.draft.missing.map((m) => t.missing[m]).join(` ${t.and} `));
  return job.nextDueAt ? t.saved(runText(job.nextDueAt, now)) : t.savedOnly;
}
