import { CliError } from "../cli.error.ts";
import { folderName } from "../jobs/job.folder.ts";
import { isEndless, isWaitingForOk, jobSubject, type AskCheck, type Job, type JobNotice, type JobRun, type JobSchedule } from "../jobs/job.types.ts";
import { words } from "../lang/lang.ts";
import { startCap } from "../web/lib/plain.names.ts";

// Parsing and plain-text lines of `claude-manager jobs`.

const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const UNIT_MIN = { m: 1, h: 60, d: 1440 } as const;
const MIN_MS = 60_000;
const SHOW_CHARS = 100;

/** "90m", "2h" or "7d" as minutes. */
export function parseDuration(text: string, flag: string): number {
  const m = /^(\d{1,5})([mhd])$/.exec(text.trim().toLowerCase());
  if (!m || Number(m[1]) < 1) throw new CliError(`${flag} expects a duration such as 30m, 2h or 7d; got ${JSON.stringify(text)}`);
  return Number(m[1]) * UNIT_MIN[m[2] as keyof typeof UNIT_MIN];
}

/** "mon-fri", "sat,sun" or "mon-wed,fri" as weekday numbers (0 = Sunday); a range may wrap ("fri-mon"). */
export function parseDays(text: string): number[] {
  const out = new Set<number>();
  for (const part of text.toLowerCase().split(",")) {
    const ends = part.trim().split("-").map((n) => DAY_NAMES.indexOf(n.trim().slice(0, 3)));
    const a = ends[0] ?? -1, b = ends[1] ?? a;
    if (a < 0 || b < 0 || ends.length > 2) throw new CliError(`--days expects weekday names such as mon-fri or sat,sun; got ${JSON.stringify(text)}`);
    for (let d = a; ; d = (d + 1) % 7) {
      out.add(d);
      if (d === b) break;
    }
  }
  return [...out].sort((x, y) => x - y);
}

// The page draws these two in its language; in the command line and the host it stays English.
const SAY = words(
  {
    days: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
    every: (span: string) => `every ${span}`, hours: (n: number) => `${n}h`, minutes: (n: number) => `${n}m`, at: (days: string, at: string) => `${days || "daily"} ${at}`,
    loop: (check: string | undefined, gap: string) => `loop${check ? ` until \`${check}\` passes` : ""}, gap ${gap}`,
    monthly: (day: number, at: string) => `monthly on day ${day} ${at}`, once: (date: string, at: string) => `once ${date} ${at}`,
  },
  {
    days: ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"],
    every: (span) => `tiap ${span}`, hours: (n) => `${n} jam`, minutes: (n) => `${n} mnt`, at: (days, at) => `${days || "tiap hari"} ${at}`,
    loop: (check, gap) => `berulang${check ? ` sampai \`${check}\` lolos` : ""}, jeda ${gap}`,
    monthly: (day, at) => `tiap tanggal ${day} ${at}`, once: (date, at) => `sekali ${date} ${at}`,
  },
);

/** Weekday numbers as "Mon-Fri", "Sat, Sun", or "" for every day. */
export function daysLabel(days: readonly number[] | undefined): string {
  if (!days?.length || days.length === 7) return "";
  const names = days.map((d) => SAY().days[d]!);
  const run = days.every((d, i) => i === 0 || d === days[i - 1]! + 1);
  return run && days.length > 2 ? `${names[0]}-${names.at(-1)}` : names.join(", ");
}

const every = (min: number) => (min % 60 === 0 ? SAY().hours(min / 60) : SAY().minutes(min));

/** A schedule's times of the day: "07:00" or "07:00, 17:00". */
const clocks = (s: JobSchedule) => [s.at!, ...(s.more ?? [])].sort().join(", ");

/** What the job does and when: "every 2h", "daily 08:00", "Mon-Fri 08:00", "loop until `cmd` passes, gap 5m". */
export function whenLabel(j: Pick<Job, "schedule" | "loop">): string {
  const s = j.schedule;
  if (s?.every) return SAY().every(every(s.every));
  if (s?.at) return s.on ? SAY().once(s.on, clocks(s)) : s.monthDay ? SAY().monthly(s.monthDay, clocks(s)) : SAY().at(daysLabel(s.days), clocks(s));
  const l = j.loop;
  return l ? SAY().loop(l.checkCmd, every(l.gapMin)) : "";
}

/** "active", "paused (errors)", "waiting for your OK" for a job of the older wait-for-OK kind, "done", "expired". */
export function statusLabel(j: Job): string {
  if (isWaitingForOk(j)) return "waiting for your OK";
  return j.status === "paused" && j.pauseReason ? `paused (${j.pauseReason})` : j.status;
}

export const clip = (t: string, n = SHOW_CHARS) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);
/** The zone a job's times are shown in: its schedule's, else this machine's. */
export const jobTz = (j: Pick<Job, "schedule">): string => j.schedule?.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

/** "2026-12-19 19:50" in `tz`; "-" without a time. A zone Intl does not know falls back to UTC, which the label then says. */
export function localWhen(iso: string | undefined, tz: string): string {
  if (!iso) return "-";
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso));
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
    return `${iso.slice(0, 16).replace("T", " ")} UTC`;
  }
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}
/** A time with its zone label: "2026-12-19 19:50 Asia/Makassar". */
const when = (iso: string | undefined, tz: string) => {
  const t = localWhen(iso, tz);
  return t === "-" || t.endsWith(" UTC") ? t : `${t} ${tz}`;
};

const NOTICE_BRIEF_CHARS = 120;

const NOTICE = words(
  {
    sentence: (who: string, created: boolean, subject: string, when: string) => `${who} ${created ? "started" : "changed"} a scheduled job: ${subject}, ${when}.`,
    daily: (at: string) => `every day at ${at}`, onDays: (days: string, at: string) => `${days} at ${at}`, loop: (gap: string) => `in a loop, ${gap} apart`,
    monthly: (day: number, at: string) => `every month on day ${day} at ${at}`, once: (date: string, at: string) => `once on ${date} at ${at}`,
  },
  {
    sentence: (who, created, subject, when) => `${who} ${created ? "memulai" : "mengubah"} tugas terjadwal: ${subject}, ${when}.`,
    daily: (at) => `setiap hari pukul ${at}`, onDays: (days, at) => `${days} pukul ${at}`, loop: (gap) => `berulang dengan jeda ${gap}`,
    monthly: (day, at) => `setiap tanggal ${day} pukul ${at}`, once: (date, at) => `sekali pada ${date} pukul ${at}`,
  },
);

/** The parts of the one-sentence notice; flat, so a page can say it again in its own language. */
export type JobNoticeFacts = { who: string; created: boolean; subject: string; every: number | null; at: string | null; days: string | null; gap: number | null; monthDay?: number; on?: string };

export function jobSentence(f: JobNoticeFacts): string {
  const days = daysLabel(f.days?.split(",").map(Number));
  const when = f.every !== null ? SAY().every(every(f.every))
    : f.at !== null ? (f.on ? NOTICE().once(f.on, f.at) : f.monthDay ? NOTICE().monthly(f.monthDay, f.at) : days ? NOTICE().onDays(days, f.at) : NOTICE().daily(f.at))
    : NOTICE().loop(every(f.gap ?? 0));
  return NOTICE().sentence(f.who, f.created, f.subject, when);
}

/**
 * What the owner is told when a manager (`who`) makes or changes a job that starts at once: `body` has the job, its schedule, its caps
 * and how to pause it (Telegram and the terminal); `message` is the dashboard's one sentence.
 */
export function jobNotice(j: Job, kind: JobNotice, who: string): { title: string; body: string; code: string; message: string; facts: JobNoticeFacts; href: string } {
  const c = j.caps;
  const s = j.schedule;
  const facts: JobNoticeFacts = {
    who: startCap(who), created: kind === "created", subject: jobSubject(j),
    every: s?.every ?? null, at: s?.at ? clocks(s) : null, days: s?.days?.join(",") ?? null, gap: j.loop?.gapMin ?? null,
    ...(s?.monthDay ? { monthDay: s.monthDay } : {}), ...(s?.on ? { on: s.on } : {}),
  };
  const daily = `at most $${c.usdPerDay} a day`;
  return {
    code: `job:${j.id}:${kind}`, message: jobSentence(facts), facts, href: `#/jobs/${j.id}`,
    title: `${startCap(who)} ${kind === "created" ? "started" : "changed"} job ${j.id}`,
    body: (j.type === "telegram" ? `Telegram text ${jobSubject(j, NOTICE_BRIEF_CHARS)} (${whenLabel(j)}; at most ${c.maxRuns} sends). `
      : isEndless(j) ? `${clip(j.brief, NOTICE_BRIEF_CHARS)} (${whenLabel(j)}; ${daily}, ${c.maxRuntimeMin} min each). `
      : `${j.agent}: ${clip(j.brief, NOTICE_BRIEF_CHARS)} (${whenLabel(j)}; ${daily}, ${c.maxRuns} runs, ${c.maxRuntimeMin} min each). `)
      + `Pause it: open #/jobs/${j.id} in the dashboard, or run claude-manager jobs pause ${j.id}.`,
  };
}

const runCount = (j: Job) => (isEndless(j) ? String(j.runs) : `${j.runs}/${j.caps.maxRuns}`);

export const jobLine = (j: Job) => `${j.id.padEnd(5)} ${statusLabel(j).padEnd(20)} ${(j.type === "telegram" || j.type === "ask" ? `${j.type} ${jobSubject(j)}` : j.agent).padEnd(14)} ${whenLabel(j).padEnd(24)} ${runCount(j).padEnd(7)} next ${when(j.nextDueAt, jobTz(j))}`;

/** `jobs show`: every time in the job's zone; `last` is its newest run, when there is one. */
export function jobDetail(j: Job, last?: JobRun): string {
  const tz = jobTz(j);
  return [
    `${j.id}  ${j.type}  ${statusLabel(j)}`,
    ...(j.type === "telegram" || j.type === "ask" ? [] : [`agent     ${j.agent}${j.division ? `  (division ${j.division})` : ""}`]),
    ...(j.title ? [`title     ${j.title}`] : []),
    `project   ${j.project || "Central"}`,
    `when      ${whenLabel(j)}${j.schedule ? `  (${j.schedule.tz})` : ""}`,
    j.type === "telegram" ? `text      ${j.brief}  (sent to your paired Telegram; no agent, no tokens)` : `brief     ${j.brief}`,
    ...(j.deliver ? [`deliver   ${j.deliver}`] : []),
    `runs      ${runCount(j)}, ${j.failStreak} failed in a row (pause at ${j.caps.failPause})`,
    ...(j.type === "telegram" ? [] : [`caps      ${j.caps.maxRuntimeMin} min per run, $${j.caps.usdPerDay} per day`]),
    `next run  ${when(j.nextDueAt, tz)}`,
    ...(last ? [`last run  ${last.status}, ${when(last.startedAt, tz)}`] : []),
    ...(isEndless(j) ? [] : [`expires   ${when(j.expiresAt, tz)}`]),
    `by        ${j.createdBy}, ${when(j.createdAt, tz)}`,
    ...(j.lastResult ? [`last      ${clip(j.lastResult, 300)}`] : []),
  ].join("\n");
}

const MISSING_SAY = { claude: "Claude is not signed in", telegram: "Telegram is not linked", project: "the project was not found" } as const;

export const cannotText = (c: { what: string; nearest?: string }): string =>
  `Nothing was saved. ${c.what}${c.nearest ? ` The nearest thing that works: ${JSON.stringify(c.nearest)}` : ""}`;

/** What `jobs ask` and `job_add` answer: what was saved, or the draft it became and why. */
export function saidLines(said: { job: Job; checks: readonly AskCheck[]; note?: string; again?: true }): string {
  const { job: j, checks, note, again } = said;
  const tz = jobTz(j);
  const missing = j.draft?.missing ?? [];
  const name = checks.find((c) => c.need === "project" && !c.ok)?.name;
  const why = missing.map((m) => (m === "project" && name ? `the project "${name}" was not found` : MISSING_SAY[m]));
  return [
    `${again ? "Already saved a moment ago" : j.draft ? "Saved as a draft" : "Saved"}: ${j.id} ${jobSubject(j)}`,
    `when      ${whenLabel(j)}  (${tz})`,
    `next run  ${when(j.nextDueAt, tz)}`,
    `goes to   ${j.deliver === "telegram" ? "your Telegram" : "the app"}`,
    `runs in   ${j.project ? folderName(j.project) : "Central"}`,
    ...(note ? [`note      ${note}`] : []),
    ...(why.length ? [`missing   ${why.join(", ")}`] : []),
    ...(!j.draft ? [] : missing.includes("project")
      ? [`It does not run until its project is chosen (claude-manager jobs edit ${j.id} --project <dir>); then it turns on by itself.`]
      : ["It turns on by itself once that is there."]),
  ].join("\n");
}

/** One run of `jobs runs`; its start time is in `tz` (the job's zone, named once in the header). */
export function runLine(r: JobRun, tz: string): string {
  const ms = r.endedAt ? Date.parse(r.endedAt) - Date.parse(r.startedAt) : undefined;
  const took = ms === undefined ? "running" : `${Math.max(1, Math.round(ms / MIN_MS))}m`;
  return `${r.id.padEnd(6)} #${String(r.n).padEnd(3)} ${r.status.padEnd(8)} ${localWhen(r.startedAt, tz)}  ${took.padEnd(8)} ${r.costUsd === undefined ? "-" : `$${r.costUsd.toFixed(2)}`}  ${r.summary ? clip(r.summary) : ""}`.trimEnd();
}
