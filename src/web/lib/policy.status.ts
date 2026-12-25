import type { PolicyResponse, SleepView } from "../../server/policy.types.ts";
import { dismissedMark } from "./dismissed.ts";
import { fmtInt, plural } from "./format.ts";
import { words } from "../../lang/lang.ts";
import { settingsHref } from "./settings.routes.ts";
// policy.sleep.ts pulls in node modules, so the browser keeps its own clock format; the constants file is node-free.
import { HOUR_MS, SLEEP_DEFAULT_HOURS, SLEEP_NO_END, SLEEP_NO_END_TEXT } from "../../policy/policy.sleep.constants.ts";

const SAY = words(
  {
    noEnd: SLEEP_NO_END_TEXT, sleeping: (at: string) => `Sleeping until ${at}. Agents keep working; anything that would ask you is saved for the morning report.`,
    over: "Sleep time is over, but agents still can't ask you until you wake.", wake: "Wake now", report: "View report",
    slept: (from: string, to: string, decisions: number, things: number) => `While you slept (${from}–${to}): ${plural(decisions, "decision")}, ${plural(things, "thing")} saved for you.`,
    hint: "Run: claude-manager sleep off", needsBinary: "Start the dashboard from the installed binary to use sleep mode",
    notInstalled: "Not installed yet. Run: claude-manager install",
    endless: "no end", underMinute: "under a minute", mins: (m: number) => `${m}m`, hoursMins: (h: number, m: number) => `${h}h ${m}m`,
    hoursChip: (n: number) => `${n} h`, asleep: (at: string) => `Owner asleep until ${at}`, notWoken: "Sleep time is over, not woken yet",
    you: "you", cli: "the command line", manager: (id: string) => `manager ${id}`,
  },
  {
    noEnd: "Anda bangunkan", sleeping: (at) => `Tidur sampai ${at}. Agent terus bekerja; apa pun yang perlu bertanya kepada Anda disimpan untuk laporan pagi.`,
    over: "Waktu tidur sudah habis, tetapi agent belum bisa bertanya kepada Anda sampai Anda bangun.", wake: "Bangunkan sekarang", report: "Lihat laporan",
    slept: (from, to, decisions, things) => `Selama Anda tidur (${from}–${to}): ${fmtInt(decisions)} keputusan, ${fmtInt(things)} hal disimpan untuk Anda.`,
    hint: "Jalankan: claude-manager sleep off", needsBinary: "Jalankan dashboard dari aplikasi yang terpasang untuk memakai mode tidur",
    notInstalled: "Belum terpasang. Jalankan: claude-manager install",
    endless: "tanpa batas", underMinute: "kurang dari semenit", mins: (m) => `${m} mnt`, hoursMins: (h, m) => `${h} jam ${m} mnt`,
    hoursChip: (n) => `${n} jam`, asleep: (at) => `Pemilik tidur sampai ${at}`, notWoken: "Waktu tidur sudah habis, belum dibangunkan",
    you: "Anda", cli: "baris perintah", manager: (id) => `manager ${id}`,
  },
);

const pad = (n: number) => String(n).padStart(2, "0");
/** HH:MM of an ISO time in the browser's local time zone. */
export const clockOf = (iso: string): string => { if (iso === SLEEP_NO_END) return SAY().noEnd; const d = new Date(iso); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const MINUTE_MS = 60_000;
const FIVE_MIN_MS = 5 * MINUTE_MS;
const MINUTES_PER_HOUR = 60;

export type SleepAction = "wake" | "report" | "finish";
export interface SleepBanner {
  tone: "info" | "success" | "warning";
  text: string;
  /** Primary button; null when read-only (asleep/expired) so only a hint shows. */
  cta: { label: string; action: SleepAction; href?: string } | null;
  hint?: string;
}
export const SLEEP_HINT = SAY("en").hint;
export const SLEEP_REPORT_HREF = settingsHref("protection", { sleep: "report" });

/** Sleep banner (PLAN/09 §6.1); null when no sleep is current or recent. */
export function sleepBanner(p: PolicyResponse | null, readOnly: boolean): SleepBanner | null {
  const s = p?.sleep;
  if (!s) return null;
  const t = SAY();
  const roHint = readOnly ? { cta: null, hint: t.hint } : null;
  if (s.state === "asleep") {
    return { tone: "info", text: t.sleeping(clockOf(s.until)), cta: { label: t.wake, action: "wake", href: settingsHref("protection") }, ...roHint };
  }
  if (s.state === "expired") return { tone: "warning", text: t.over, cta: { label: t.wake, action: "finish" }, ...roHint };
  const { decisions: d, queued: q } = s.counts;
  return {
    tone: "success", cta: { label: t.report, action: "report", href: SLEEP_REPORT_HREF },
    text: t.slept(clockOf(s.since), clockOf(s.endedAt ?? s.until), d, q),
  };
}

/** Why sleep mode can't start from the UI, with what to do; null when it can. */
export function sleepBlocker(p: Pick<PolicyResponse, "can_apply" | "config">): string | null {
  if (!p.can_apply) return SAY().needsBinary;
  return p.config?.enabled ? null : SAY().notInstalled;
}

/** "3h 12m" left until `until`; "under a minute" at the end; "no end" for a sleep that lasts until you wake it. */
export function timeLeft(until: string, now: number = Date.now()): string {
  const t = SAY();
  if (until === SLEEP_NO_END) return t.endless;
  const min = Math.max(0, Math.floor((Date.parse(until) - now) / MINUTE_MS));
  if (min < 1) return t.underMinute;
  return min < MINUTES_PER_HOUR ? t.mins(min) : t.hoursMins(Math.floor(min / MINUTES_PER_HOUR), min % MINUTES_PER_HOUR);
}

/** Wake time `hours` from now, rounded to 5 minutes, as "HH:MM" (the server reads HH:MM as its next occurrence). */
export function defaultWake(now: Date = new Date(), hours: number = SLEEP_DEFAULT_HOURS): string {
  const t = new Date(Math.round((now.getTime() + hours * HOUR_MS) / FIVE_MIN_MS) * FIVE_MIN_MS);
  return clockOf(t.toISOString());
}

/** The wake time the form starts with. */
export const MORNING = "07:00";
const MORNING_HOUR = 7;
/** Quick wake chips: `value` goes into the time input. The morning one says "Today" before 07:00. */
export const wakeChips = (now: Date = new Date()): { label: string; value: string }[] => [
  { label: SAY().hoursChip(6), value: defaultWake(now, 6) },
  { label: SAY().hoursChip(8), value: defaultWake(now, 8) },
  { label: (now.getHours() < MORNING_HOUR ? CHOICE_SAY().today : CHOICE_SAY().tomorrow)(MORNING), value: MORNING },
];

/** True while the owner is asleep right now: state "asleep" and the end (if any) still ahead. */
export function isAsleep(s: Pick<SleepView, "state" | "until"> | null | undefined, now: number = Date.now()): boolean {
  return !!s && s.state === "asleep" && (s.until === SLEEP_NO_END || Date.parse(s.until) > now);
}

/** The strip's words: "Owner asleep until 07:00", or that the time is over but nobody has woken it; null when no sleep is current. */
export function sleepStripText(s: SleepView | null | undefined, now: number = Date.now()): string | null {
  if (isAsleep(s, now)) return SAY().asleep(clockOf(s!.until));
  return s && s.state !== "ended" ? SAY().notWoken : null;
}

/** Who started the sleep, in words ("you", "manager <id>", "the command line"); "" for a sleep from an older build. */
export function sleepStarter(by: string | undefined): string {
  if (!by) return "";
  if (by === "dashboard") return SAY().you;
  if (by === "cli") return SAY().cli;
  return by.startsWith("manager:") ? SAY().manager(by.slice("manager:".length)) : by;
}

const CHOICE_SAY = words(
  { hours: (n: number) => `For ${n} h`, today: (at: string) => `Today ${at}`, tomorrow: (at: string) => `Tomorrow ${at}`, day: "For 1 day", open: "Until I wake it" },
  { hours: (n) => `Selama ${n} jam`, today: (at) => `Hari ini ${at}`, tomorrow: (at) => `Besok ${at}`, day: "Selama 1 hari", open: "Sampai saya bangunkan" },
);

/** What the sleep popover offers when awake: `input` goes to PUT /api/policy/sleep as is. */
export interface SleepChoice { key: string; label: string; input: { for: string } | { until: string } }
export const sleepChoices = (now: Date = new Date()): SleepChoice[] => {
  const t = CHOICE_SAY();
  return [
    { key: "8h", label: t.hours(SLEEP_DEFAULT_HOURS), input: { for: `${SLEEP_DEFAULT_HOURS}h` } },
    { key: "morning", label: (now.getHours() < MORNING_HOUR ? t.today : t.tomorrow)(MORNING), input: { until: MORNING } },
    { key: "1d", label: t.day, input: { for: "1d" } },
    { key: "open", label: t.open, input: { until: "off" } },
  ];
};

/** How long "+2 h" adds. */
export const SLEEP_EXTEND_HOURS = 2;
/** The end `hours` later than the sleep's own, as an ISO time; null for a sleep without an end (nothing to extend). */
export const extendedUntil = (until: string, hours: number = SLEEP_EXTEND_HOURS): string | null =>
  until === SLEEP_NO_END ? null : new Date(Date.parse(until) + hours * HOUR_MS).toISOString();

const reportRead = dismissedMark("browser", "cm.sleep.report.read");
/** True when this viewer marked the report of the sleep that began at `since` as read (unreadable storage = unread). */
export const isReportRead = (since: string): boolean => reportRead.get() === since;
/** Marks the report of the sleep that began at `since` as read; false when storage is blocked (it shows again on reload). */
export const markReportRead = (since: string): boolean => reportRead.set(since);
