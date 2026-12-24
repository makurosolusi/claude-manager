import { BRIEF_MAX, CAP_CEILINGS, CHECK_CMD_MAX, DAY_MS, DEFAULT_CAPS, DEFAULT_EXPIRY_DAYS, MAX_EXPIRY_DAYS, MIN_GAP_MIN } from "../../jobs/job.limits.ts";
import type { Job, JobType } from "../../jobs/job.types.ts";
import { words } from "../../lang/lang.ts";
import { MON_FRI, scheduleOf, type SchedulePreset } from "./job.schedule.ts";

// The job form's model: fields as typed, validation per field, the POST body, a session draft, and server errors mapped
// back to the field they are about. Pure, so the sections stay presentational.

/** What the job form holds; every text field is a string as typed. */
export interface JobForm {
  type: JobType; agent: string; project: string; brief: string;
  preset: SchedulePreset; at: string; hours: string; days: number[]; cron: string;
  checkCmd: string; gap: string;
  maxRuns: string; maxRuntimeMin: string; usdPerDay: string; failPause: string; expiresDays: string;
}
export const EMPTY_FORM: JobForm = {
  type: "schedule", agent: "", project: "", brief: "", preset: "weekdays", at: "09:00", hours: "1", days: [1], cron: "0 9 * * 1-5",
  checkCmd: "", gap: "5",
  maxRuns: String(DEFAULT_CAPS.maxRuns), maxRuntimeMin: String(DEFAULT_CAPS.maxRuntimeMin), usdPerDay: String(DEFAULT_CAPS.usdPerDay), failPause: String(DEFAULT_CAPS.failPause), expiresDays: String(DEFAULT_EXPIRY_DAYS),
};

export type LimitKey = "maxRuns" | "maxRuntimeMin" | "usdPerDay" | "failPause" | "expiresDays";
export type FieldKey = "agent" | "project" | "brief" | "when" | "checkCmd" | "gap" | LimitKey;
export type FieldErrors = Partial<Record<FieldKey, string>>;

const SAY = words(
  {
    label: { maxRuns: "Max runs", maxRuntimeMin: "Time limit per run", usdPerDay: "Spend limit per day", failPause: "Pause after failures in a row", expiresDays: "Expires after" } satisfies Record<LimitKey, string>,
    unit: { maxRuns: "runs", maxRuntimeMin: "min", usdPerDay: "USD", failPause: "failures", expiresDays: "days" } satisfies Record<LimitKey, string>,
    number: (min: number, max: number) => `Enter a number from ${min} to ${max}.`, whole: "Use a whole number.", range: (min: number, max: number, unit: string) => `From ${min} to ${max} ${unit}.`,
    agent: "Choose an agent.", project: "Choose a project.", message: "Write the message to send.", brief: "Say what the agent should do on each run.",
    long: (length: number, max: number) => `${length} of ${max} characters; shorten it.`, gap: (min: number) => `Whole minutes, at least ${min}.`, check: (max: number) => `At most ${max} characters.`,
    field: { agent: "agent", project: "project", brief: "brief", when: "schedule", checkCmd: "check command", gap: "gap", maxRuns: "max runs", maxRuntimeMin: "time limit", usdPerDay: "spend limit", failPause: "failure pause", expiresDays: "expiry" } satisfies Record<FieldKey, string>,
    fix: (field: string) => `Fix the ${field}.`,
    telegramSummary: (runs: string, fails: string) => `${runs} messages · pause after ${fails} ${fails === "1" ? "failure" : "failures"}`,
    summary: (runs: string, min: string, usd: string, fails: string) => `${runs} runs · ${min} min/run · $${usd}/day · pause after ${fails} ${fails === "1" ? "failure" : "failures"}`,
    news: "Summarise the news", newsText: "Read today's main news and summarise it in five short points in plain words, each with a link to its source. Say so when something is not certain.",
    yesterday: "Look at yesterday's work", yesterdayText: "Summarise what changed in this project yesterday in five short points, then say what is still open and what to do next.",
    price: "Check a price", priceText: "Look up the price of <what> on <which site>. Write today's price, the last one you noted, and whether it went up or down.",
    week: "Plan the week", weekText: "Read the notes and open tasks of this project and write a short plan for the week: at most five things, the most important first.",
    morning: "Summarise the news every morning", morningText: "A researcher reads the news every day at 07:00 and writes five short points.",
    hourly: "Send me a message every hour", hourlyText: "A Telegram message with your own text, sent to you every hour. No agent runs.", hourlyBrief: "Hourly reminder: stand up, stretch and drink some water.",
    monday: "Plan the week every Monday", mondayText: "A researcher reads your notes and open tasks on Monday at 08:00 and writes a short plan.",
  },
  {
    label: { maxRuns: "Maksimal dijalankan", maxRuntimeMin: "Batas waktu sekali jalan", usdPerDay: "Batas biaya per hari", failPause: "Jeda setelah gagal berturut-turut", expiresDays: "Berakhir setelah" },
    unit: { maxRuns: "kali", maxRuntimeMin: "mnt", usdPerDay: "USD", failPause: "gagal", expiresDays: "hari" },
    number: (min, max) => `Isi angka dari ${min} sampai ${max}.`, whole: "Pakai angka bulat.", range: (min, max, unit) => `Dari ${min} sampai ${max} ${unit}.`,
    agent: "Pilih agent.", project: "Pilih proyek.", message: "Tulis pesan yang akan dikirim.", brief: "Sebutkan apa yang dikerjakan agent tiap kali jalan.",
    long: (length, max) => `${length} dari ${max} karakter; persingkat.`, gap: (min) => `Menit bulat, minimal ${min}.`, check: (max) => `Paling banyak ${max} karakter.`,
    field: { agent: "agent", project: "proyek", brief: "perintah", when: "jadwal", checkCmd: "perintah cek", gap: "selang", maxRuns: "maksimal dijalankan", maxRuntimeMin: "batas waktu", usdPerDay: "batas biaya", failPause: "jeda karena gagal", expiresDays: "masa berlaku" },
    fix: (field) => `Perbaiki ${field}.`,
    telegramSummary: (runs, fails) => `${runs} pesan · jeda setelah ${fails} kali gagal`,
    summary: (runs, min, usd, fails) => `${runs} kali · ${min} mnt/jalan · $${usd}/hari · jeda setelah ${fails} kali gagal`,
    news: "Rangkum berita", newsText: "Baca berita utama hari ini dan rangkum dalam lima poin singkat dengan bahasa sederhana, masing-masing dengan tautan sumbernya. Katakan bila ada yang belum pasti.",
    yesterday: "Lihat pekerjaan kemarin", yesterdayText: "Rangkum apa yang berubah di proyek ini kemarin dalam lima poin singkat, lalu sebutkan yang masih terbuka dan langkah berikutnya.",
    price: "Cek harga", priceText: "Cari harga <apa> di <situs mana>. Tulis harga hari ini, harga terakhir yang dicatat, dan apakah naik atau turun.",
    week: "Rencanakan minggu ini", weekText: "Baca catatan dan tugas yang masih terbuka di proyek ini, lalu tulis rencana singkat untuk minggu ini: paling banyak lima hal, yang terpenting dulu.",
    morning: "Rangkum berita tiap pagi", morningText: "Peneliti membaca berita tiap hari pukul 07:00 dan menulis lima poin singkat.",
    hourly: "Kirim pesan ke saya tiap jam", hourlyText: "Pesan Telegram berisi teks Anda sendiri, tiba tiap jam. Tanpa agent.", hourlyBrief: "Pengingat tiap jam: berdiri, regangkan badan, dan minum air.",
    monday: "Rencanakan minggu tiap Senin", mondayText: "Peneliti membaca catatan dan tugas terbuka Anda tiap Senin pukul 08:00 dan menulis rencana singkat.",
  },
);

/** The number inputs of the Limits section: range and step. Ceilings are the host's own. */
export const LIMITS: { key: LimitKey; min: number; max: number; step: number; whole: boolean }[] = [
  { key: "maxRuns", min: 1, max: CAP_CEILINGS.maxRuns, step: 1, whole: true },
  { key: "maxRuntimeMin", min: 1, max: CAP_CEILINGS.maxRuntimeMin, step: 5, whole: true },
  { key: "usdPerDay", min: 0.01, max: CAP_CEILINGS.usdPerDay, step: 0.5, whole: false },
  { key: "failPause", min: 1, max: CAP_CEILINGS.failPause, step: 1, whole: true },
  { key: "expiresDays", min: 1, max: MAX_EXPIRY_DAYS, step: 1, whole: true },
];
export const limitLabel = (key: LimitKey): string => SAY().label[key];
export const limitUnit = (key: LimitKey): string => SAY().unit[key];

/** Limits a Telegram message has no use for: it runs no agent, so no run time and no spend. */
const AGENT_ONLY_LIMITS: readonly LimitKey[] = ["maxRuntimeMin", "usdPerDay"];
/** The limits the form shows and checks for a job of this type. */
export const limitsFor = (type: JobType): typeof LIMITS => (type === "telegram" ? LIMITS.filter((l) => !AGENT_ONLY_LIMITS.includes(l.key)) : LIMITS);

const num = (v: string) => (v.trim() === "" ? NaN : Number(v));

/** Why `v` is not a valid value for the limit, or null. */
export function limitError(key: LimitKey, v: string): string | null {
  const l = LIMITS.find((x) => x.key === key)!;
  const n = num(v);
  const t = SAY();
  if (Number.isNaN(n)) return t.number(l.min, l.max);
  if (l.whole && !Number.isInteger(n)) return t.whole;
  if (n < l.min || n > l.max) return t.range(l.min, l.max, t.unit[key]);
  return null;
}

/** Every field's problem, in form order; an empty object means the job can be created. */
export function validateForm(f: JobForm): FieldErrors {
  const e: FieldErrors = {};
  const telegram = f.type === "telegram";
  const t = SAY();
  if (!telegram && !f.agent) e.agent = t.agent;
  if (!f.project) e.project = t.project;
  if (!f.brief.trim()) e.brief = telegram ? t.message : t.brief;
  else if (f.brief.trim().length > BRIEF_MAX) e.brief = t.long(f.brief.trim().length, BRIEF_MAX);
  if (f.type !== "loop") {
    const s = scheduleOf(f);
    if ("error" in s) e.when = s.error;
  } else {
    const g = num(f.gap);
    if (!Number.isInteger(g) || g < MIN_GAP_MIN) e.gap = t.gap(MIN_GAP_MIN);
    if (f.checkCmd.trim().length > CHECK_CMD_MAX) e.checkCmd = t.check(CHECK_CMD_MAX);
  }
  for (const l of limitsFor(f.type)) {
    const err = limitError(l.key, f[l.key]);
    if (err) e[l.key] = err;
  }
  return e;
}

/** The reason Create is off, for its tooltip and screen readers: "Fix the schedule" or "Choose an agent". */
export function blockedReason(e: FieldErrors): string | null {
  const [key, msg] = Object.entries(e)[0] ?? [];
  if (!key) return null;
  return key === "agent" || key === "project" || key === "brief" ? msg! : SAY().fix(SAY().field[key as FieldKey]);
}

/** The POST body; the store checks it again against the same limits. */
export function jobBody(f: JobForm, tz: string, now: number = Date.now()): Record<string, unknown> {
  const s = scheduleOf(f);
  return {
    type: f.type, ...(f.type === "telegram" ? {} : { agent: f.agent }), project: f.project, brief: f.brief.trim(),
    ...(f.type !== "loop" ? { schedule: "schedule" in s ? { ...s.schedule, tz } : {} } : { loop: { ...(f.checkCmd.trim() ? { checkCmd: f.checkCmd.trim() } : {}), gapMin: num(f.gap) } }),
    caps: { maxRuns: num(f.maxRuns), maxRuntimeMin: num(f.maxRuntimeMin), usdPerDay: num(f.usdPerDay), failPause: num(f.failPause) },
    expiresAt: new Date(now + num(f.expiresDays) * DAY_MS).toISOString(),
  };
}

const SERVER_FIELD: [RegExp, FieldKey][] = [
  [/^agent\b/, "agent"], [/^project\b/, "project"], [/^brief\b/, "brief"], [/^(a schedule job|schedule\b)/, "when"],
  [/^loop\.checkCmd\b/, "checkCmd"], [/^loop\.gapMin\b/, "gap"], [/^caps\.maxRuns\b/, "maxRuns"], [/^caps\.maxRuntimeMin\b/, "maxRuntimeMin"],
  [/^caps\.usdPerDay\b/, "usdPerDay"], [/^caps\.failPause\b/, "failPause"], [/^expiresAt\b/, "expiresDays"],
];
/** The field a server validation message is about (the store names it first: "caps.maxRuns is 600; ..."), or null. */
export const serverField = (message: string): FieldKey | null => SERVER_FIELD.find(([re]) => re.test(message))?.[1] ?? null;

/** "20 runs · 30 min/run · $1/day · pause after 2 failures": the collapsed Limits line. */
export const limitsSummary = (f: JobForm): string =>
  f.type === "telegram" ? SAY().telegramSummary(f.maxRuns || "?", f.failPause || "?") :
  SAY().summary(f.maxRuns || "?", f.maxRuntimeMin || "?", f.usdPerDay || "?", f.failPause || "?");

/** The most the job can cost over its life: the daily cap times the days until it expires. */
export function worstCase(f: JobForm): number | null {
  const usd = num(f.usdPerDay), days = num(f.expiresDays);
  return usd > 0 && days > 0 ? usd * days : null;
}

const HOUR_MIN = 60;
const MAX_HOURLY = 24;
/** The form filled from a job, for Edit: the schedule as the closest preset (minute intervals become a cron line). */
export function formOf(j: Job, now: number = Date.now()): JobForm {
  const s = j.schedule;
  const when: Partial<JobForm> = !s ? {}
    : s.every !== undefined ? (s.every % HOUR_MIN === 0 && s.every / HOUR_MIN <= MAX_HOURLY ? { preset: "hourly", hours: String(s.every / HOUR_MIN) } : { preset: "custom", cron: `*/${s.every} * * * *` })
    : !s.days?.length ? { preset: "daily", at: s.at! }
    : s.days.join() === MON_FRI.join() ? { preset: "weekdays", at: s.at! }
    : { preset: "weekly", at: s.at!, days: [...s.days] };
  return {
    ...EMPTY_FORM, ...when, type: j.type, agent: j.agent, project: j.project, brief: j.brief,
    checkCmd: j.loop?.checkCmd ?? "", gap: String(j.loop?.gapMin ?? EMPTY_FORM.gap),
    maxRuns: String(j.caps.maxRuns), maxRuntimeMin: String(j.caps.maxRuntimeMin), usdPerDay: String(j.caps.usdPerDay), failPause: String(j.caps.failPause),
    expiresDays: String(Math.max(1, Math.ceil((Date.parse(j.expiresAt) - now) / DAY_MS))),
  };
}

const WHEN_FIELDS: readonly (keyof JobForm)[] = ["type", "preset", "at", "hours", "days", "cron", "checkCmd", "gap"];
/** True when the When section differs from where the form started: an edit sends the schedule (and the zone) only then. */
export const whenChanged = (f: JobForm, start: JobForm): boolean => WHEN_FIELDS.some((k) => JSON.stringify(f[k]) !== JSON.stringify(start[k]));

/**
 * The PATCH body of an edit: the When part only when it changed (so the job keeps its zone, cadence and a pending Run
 * now), and the expiry only when it changed or the job has run out (so an expired job is renewed by saving it).
 */
export function editBody(f: JobForm, start: JobForm, job: Pick<Job, "status" | "expiresAt">, tz: string, now: number = Date.now()): Record<string, unknown> {
  const body = jobBody(f, tz, now);
  if (!whenChanged(f, start)) { delete body.type; delete body.schedule; delete body.loop; }
  const lapsed = job.status === "expired" || Date.parse(job.expiresAt) <= now;
  if (f.expiresDays === start.expiresDays && !lapsed) delete body.expiresAt;
  return body;
}

/** Routes the sheet's close requests (X, Esc, backdrop) to the open form, which may confirm first; with no form attached they close at once. */
export function closeRelay() {
  let handler: (() => void) | null = null;
  return {
    /** The open form's handler; returns the detach for its unmount. */
    attach(fn: () => void): () => void { handler = fn; return () => { if (handler === fn) handler = null; }; },
    request(fallback: () => void): void { (handler ?? fallback)(); },
  };
}
export type CloseRelay = ReturnType<typeof closeRelay>;

/** True when `f` differs from where the form started. */
export const isDirty = (f: JobForm, start: JobForm): boolean => JSON.stringify(f) !== JSON.stringify(start);

const DRAFT_KEY = "cm.jobs.draft";
const store = (): Storage | null => (typeof sessionStorage === "undefined" ? null : sessionStorage);
/** The unsent form kept for this tab, or null. */
export function loadDraft(): JobForm | null {
  try {
    const raw = store()?.getItem(DRAFT_KEY);
    return raw ? { ...EMPTY_FORM, ...(JSON.parse(raw) as Partial<JobForm>) } : null;
  } catch (err) {
    console.warn(`job form: dropping an unreadable draft (${(err as Error).message})`);
    store()?.removeItem(DRAFT_KEY);
    return null;
  }
}
/** Keeps the unsent form for this tab, without the check command: a shell command is not left in browser storage. */
export const saveDraft = (f: JobForm): void => store()?.setItem(DRAFT_KEY, JSON.stringify({ ...f, checkCmd: "" }));
export const clearDraft = (): void => store()?.removeItem(DRAFT_KEY);

/** Brief starters shown as chips. */
export const briefTemplates = (): { label: string; text: string }[] => {
  const t = SAY();
  return [{ label: t.news, text: t.newsText }, { label: t.yesterday, text: t.yesterdayText }, { label: t.price, text: t.priceText }, { label: t.week, text: t.weekText }];
};

/** Ready-made jobs for the empty state: each opens the form filled in. */
export const exampleJobs = (): { title: string; text: string; form: Partial<JobForm> }[] => {
  const t = SAY();
  return [
    { title: t.morning, text: t.morningText, form: { agent: "researcher", preset: "daily", at: "07:00", brief: t.newsText } },
    { title: t.hourly, text: t.hourlyText, form: { type: "telegram", preset: "hourly", hours: "1", brief: t.hourlyBrief } },
    { title: t.monday, text: t.mondayText, form: { agent: "researcher", preset: "weekly", days: [1], at: "08:00", brief: t.weekText } },
  ];
};
