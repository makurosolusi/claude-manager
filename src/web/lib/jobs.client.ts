import { jobSubject, type JobRun, type JobType } from "../../jobs/job.types.ts";
import { startCap } from "./plain.names.ts";
import type { JobListResponse, JobRunsResponse, JobView, JobWriteResponse } from "../../server/jobs.types.ts";
import { whenLabel } from "../../commands/job.format.ts";
import { currentLang, words } from "../../lang/lang.ts";
import { getJson } from "./api.client.ts";
import { sendJson } from "./api.write.ts";
import { fmtDuration, fmtInt, fmtRelative, fmtTime } from "./format.ts";
import type { ToneKey } from "./color.tokens.ts";
import { stampOf, stampText } from "./stamp.ts";

export const JOBS_PATH = "/api/jobs";
export type { JobRun, JobView };
export { jobSubject };
/** A job's name on screen: its role starts with a capital; a telegram job's text stays as the owner typed it. */
export const jobTitle = (j: Pick<JobView, "type" | "agent" | "brief">): string => (j.type === "telegram" ? jobSubject(j) : startCap(jobSubject(j)));

const SAY = words(
  {
    more: (n: number) => `Show more (${n} left)`, schedule: "Schedule", loop: "Loop", telegram: "Telegram",
    waitingOk: "Waiting for your OK", owner: "paused", errors: "paused: errors", budget: "paused: budget", noManager: "paused: no manager",
    active: "Active", done: "Done", expired: "Expired", deleted: "Deleted",
    due: "due", in: (span: string) => `in ${span}`, spend: (spent: string, cap: number) => `$${spent} of $${cap}`, running: "running", underMinute: "<1m", mins: (n: number) => `${n}m`,
    ok: "OK", failed: "failed", timeout: "timed out", skipped: "skipped", workingNow: "Working now", lastRun: (word: string, when: string) => `Last run: ${word} · ${when}`,
    sentTg: "Sent to Telegram", working: "Running…", stillGoing: "Skipped: the last run was still going", noSummary: "No summary",
    sendNow: "Send now", runNow: "Run now", soon: (name: string, tg: boolean) => `${name} ${tg ? "sends within a minute" : "runs within a minute"}.`, noted: (name: string, note: string) => `${name} ${note}.`,
    could: (name: string, tg: boolean, why: string) => `${name} could not ${tg ? "send" : "start"}: ${why}`, sentJob: (name: string) => `Sent to Telegram: ${name}.`,
    started: (name: string) => `${name} started; its result shows in History.`, sending: "Sending…", starting: "Starting…",
  },
  {
    more: (n) => `Tampilkan lagi (${fmtInt(n)} tersisa)`, schedule: "Jadwal", loop: "Loop", telegram: "Telegram",
    waitingOk: "Menunggu persetujuan Anda", owner: "dijeda", errors: "dijeda: error", budget: "dijeda: anggaran", noManager: "dijeda: tidak ada manager",
    active: "Aktif", done: "Selesai", expired: "Kedaluwarsa", deleted: "Dihapus",
    due: "waktunya", in: (span) => `${span} lagi`, spend: (spent, cap) => `$${spent.replace(".", ",")} dari $${fmtInt(cap)}`, running: "berjalan", underMinute: "<1 mnt", mins: (n) => `${fmtInt(n)} mnt`,
    ok: "berhasil", failed: "gagal", timeout: "kehabisan waktu", skipped: "dilewati", workingNow: "Sedang berjalan", lastRun: (word, when) => `Terakhir: ${word} · ${when}`,
    sentTg: "Terkirim ke Telegram", working: "Berjalan…", stillGoing: "Dilewati: yang sebelumnya masih berjalan", noSummary: "Tidak ada ringkasan",
    sendNow: "Kirim sekarang", runNow: "Jalankan sekarang", soon: (name, tg) => `${name} ${tg ? "dikirim" : "dijalankan"} dalam semenit.`, noted: (name, note) => `${name} ${note}.`,
    could: (name, tg, why) => `${name} tidak bisa ${tg ? "dikirim" : "dimulai"}: ${why}`, sentJob: (name) => `Terkirim ke Telegram: ${name}.`,
    started: (name) => `${name} dimulai; hasilnya muncul di Riwayat.`, sending: "Mengirim…", starting: "Memulai…",
  },
);

export const fetchJobs = (before?: number) => getJson<JobListResponse>(JOBS_PATH, { before });
export const fetchJobRuns = (id: string, before?: number, limit?: number) => getJson<JobRunsResponse>(`${JOBS_PATH}/${id}/runs`, { before, limit });
/** Runs per page on the full Jobs pages; the panel shows HISTORY_SHOWN. */
export const RUNS_PAGE = 20;
const MIN_MS = 60_000;
/** "Show more (12 left)". */
export const moreLabel = (left: number): string => SAY().more(left);
/** One write to /api/jobs; the store has no etag, so If-Match is the wildcard the header check needs. */
export const writeJob = (method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown) => sendJson<JobWriteResponse>(method, path, body, "*");

export const TYPE_LABEL: Readonly<Record<JobType, string>> = { get schedule() { return SAY().schedule; }, get loop() { return SAY().loop; }, get telegram() { return SAY().telegram; } };

/** The job's state in words and a tone; a manager's new job says it waits for the owner. */
export function statusOf(j: JobView): { text: string; tone: ToneKey } {
  const t = SAY();
  if (j.waitingForOk) return { text: t.waitingOk, tone: "warning" };
  if (j.status === "paused") {
    const why = { owner: t.owner, errors: t.errors, budget: t.budget, "manager-missing": t.noManager }[j.pauseReason ?? "owner"];
    return { text: why, tone: j.pauseReason === "owner" || !j.pauseReason ? "neutral" : "danger" };
  }
  if (j.status === "active") return { text: t.active, tone: "success" };
  return { text: j.status === "done" ? t.done : j.status === "expired" ? t.expired : t.deleted, tone: "neutral" };
}

/** "in 5m", "in 3h", "in 2d"; "due" when the time has passed; "—" when there is none. */
export function fmtNext(iso: string | undefined, now: number): string {
  if (!iso) return "—";
  const ahead = Date.parse(iso) - now;
  if (ahead <= 0) return SAY().due;
  return SAY().in(fmtDuration(Math.max(MIN_MS, ahead)));
}
export { fmtRelative, fmtTime };

/** "$0.40 of $1" spend today against the cap. */
export const spendText = (j: Pick<JobView, "spentToday" | "caps">): string => SAY().spend(j.spentToday.toFixed(2), j.caps.usdPerDay);

/** How a run took, "3m" or "—" while it runs. */
export function runTook(r: JobRun): string {
  if (!r.endedAt) return r.status === "running" ? SAY().running : "—";
  const min = Math.round((Date.parse(r.endedAt) - Date.parse(r.startedAt)) / MIN_MS);
  return min < 1 ? SAY().underMinute : SAY().mins(min);
}

/** A run's result in plain words. */
export const RUN_WORD: Readonly<Record<JobRun["status"], string>> = {
  get running() { return SAY().running; }, get ok() { return SAY().ok; }, get failed() { return SAY().failed; }, get timeout() { return SAY().timeout; }, get skipped() { return SAY().skipped; },
};
const CLOCKS = { en: new Intl.DateTimeFormat("en-US", { timeStyle: "short" }), id: new Intl.DateTimeFormat("en-GB", { timeStyle: "short" }) };

/** When a run started, local time: "12:50 PM" today, else "Dec 18, 12:50 PM". */
export function runWhen(iso: string, now: number): string {
  const d = new Date(iso);
  return d.toDateString() === new Date(now).toDateString() ? CLOCKS[currentLang()].format(d) : fmtTime(iso, now);
}

/** When a run started and how long ago: "12:50 PM · 5m ago"; no age once the date says it all. */
export const runWhenAge = (iso: string, now: number): string => stampText({ when: runWhen(iso, now), age: stampOf(iso, now)?.age ?? null });

/** The collapsed row's line: "Last run: OK · 12:50 PM · 5m ago", or "Working now". */
export const lastRunText = (r: JobRun, now: number): string => (r.status === "running" ? SAY().workingNow : SAY().lastRun(RUN_WORD[r.status], runWhenAge(r.startedAt, now)));

/** What a run did: a telegram job's "Sent to Telegram" or why it failed; an agent job's report. */
export function runSummary(j: Pick<JobView, "type">, r: JobRun): string {
  const t = SAY();
  if (j.type === "telegram" && r.status === "ok") return t.sentTg;
  if (r.summary) return r.summary.replace(/^./, (c) => c.toUpperCase());
  return r.status === "running" ? t.working : r.status === "skipped" ? t.stillGoing : t.noSummary;
}

/** The run button's words: a telegram job sends, an agent job runs. */
export const runNowLabel = (j: Pick<JobView, "type">): string => (j.type === "telegram" ? SAY().sendNow : SAY().runNow);
/** What the owner is told after Run now or Send now: the host's tick starts it. */
export function runNowDone(r: JobWriteResponse): string {
  const t = SAY();
  const tg = r.job.type === "telegram";
  const name = jobTitle(r.job);
  if (!r.ran) return r.note ? t.noted(name, r.note) : t.soon(name, tg);
  const last = r.job.lastRun;
  if (last?.status === "failed") return t.could(name, tg, runSummary(r.job, last));
  return tg ? t.sentJob(name) : t.started(name);
}
/** The run button's words while the request is out. */
export const runNowBusy = (j: Pick<JobView, "type">): string => (j.type === "telegram" ? SAY().sending : SAY().starting);

const EXTEND_DAYS = 7;
/** Runs a row action against the API. */
export const jobAction = (a: "pause" | "resume" | "extend" | "run" | "delete", id: string) =>
  a === "delete" ? writeJob("DELETE", `${JOBS_PATH}/${id}`) : writeJob("POST", `${JOBS_PATH}/${id}/${a}`, a === "extend" ? { days: EXTEND_DAYS } : {});

/** "Schedule: Mon-Fri 09:00" or "Loop until `bun test` passes, gap 5m". */
export const kindLabel = (j: Pick<JobView, "type" | "schedule" | "loop">): string => (j.type === "loop" ? whenLabel(j).replace(/^./, (c) => c.toUpperCase()) : `${TYPE_LABEL[j.type]}: ${whenLabel(j)}`);
