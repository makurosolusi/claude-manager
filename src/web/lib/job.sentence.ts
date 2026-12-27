// How each scheduled job stands, in one sentence; the order of the list, the one button and the page's verdict. Pure.
import { nextDue } from "../../jobs/job.next.ts";
import { isEndless } from "../../jobs/job.types.ts";
import { words } from "../../lang/lang.ts";
import type { VerdictLevel } from "@/components/verdict.line.tsx";
import { fmtInt, plural } from "./format.ts";
import { draftOf, draftText, fmtNext, fmtRelative, jobTitle, runSummary, runWhen, type JobView } from "./jobs.client.ts";

const SAY = words(
  {
    waiting: "Waiting for your OK.", done: "Done. It will not run again.", expired: "Expired. Extend it to use it again.",
    paused: "Paused.", resumeNext: (when: string) => `Paused. Resume it and it runs next ${when}.`, resumeNow: "Paused. Resume it and it runs right away.",
    errors: (n: number) => `Paused after ${n} failures in a row.`, budget: "Paused: its spending limit was reached.", noManager: "Paused: no manager to run it.",
    running: (since: string) => `Working now, since ${since}.`, next: (when: string) => `Runs ${when}.`, due: "Due now.", noNext: "No next run set.",
    worked: (when: string) => `Last run worked, ${when}.`, skipped: (when: string) => `Last run was skipped, ${when}.`, never: "Has not run yet.",
    failed: (when: string, why: string) => `Last run failed ${when}${why && `: ${why}`}.`, timedOut: (when: string, why: string) => `Last run timed out ${when}${why && `: ${why}`}.`,
    vFailed: (n: number) => `${plural(n, "job")} failed last time`, vWaiting: (n: number) => `${plural(n, "job")} ${n === 1 ? "waits" : "wait"} for your OK`,
    vRunning: (n: number) => `${plural(n, "job")} working now`, vNext: (name: string, when: string) => `Next: ${name}, ${when}`, now: "now",
    count: (n: number) => plural(n, "job"), shown: (n: number) => `${plural(n, "job")} shown, more not loaded`,
    allPaused: (jobs: string, n: number) => `${jobs}, ${n === 1 ? "paused" : n === 2 ? "both paused" : "all paused"}`,
    idle: (jobs: string) => `${jobs}, none scheduled`, somePaused: (n: number) => `${n} paused`,
    vDraft: (n: number) => `${plural(n, "job")} waiting to turn on`, someHeld: (n: number) => `${n} waiting to turn on`,
    vUnsaved: (n: number) => `${plural(n, "job")} not saved yet`,
    off: "Waits: the background service is off.", vOff: (n: number) => `${plural(n, "job")} ${n === 1 ? "waits" : "wait"}: the background service is off`,
  },
  {
    waiting: "Menunggu persetujuan Anda.", done: "Selesai. Tidak akan jalan lagi.", expired: "Kedaluwarsa. Perpanjang untuk memakainya lagi.",
    paused: "Dijeda.", resumeNext: (when) => `Dijeda. Jika dilanjutkan, jalan berikutnya ${when}.`, resumeNow: "Dijeda. Jika dilanjutkan, langsung jalan.",
    errors: (n) => `Dijeda setelah ${fmtInt(n)} kali gagal berturut-turut.`, budget: "Dijeda: batas biayanya tercapai.", noManager: "Dijeda: tidak ada manager untuk menjalankannya.",
    running: (since) => `Sedang berjalan sejak ${since}.`, next: (when) => `Jalan ${when}.`, due: "Waktunya jalan sekarang.", noNext: "Jalan berikutnya belum ditentukan.",
    worked: (when) => `Terakhir berhasil, ${when}.`, skipped: (when) => `Terakhir dilewati, ${when}.`, never: "Belum pernah jalan.",
    failed: (when, why) => `Terakhir gagal ${when}${why && `: ${why}`}.`, timedOut: (when, why) => `Terakhir kehabisan waktu ${when}${why && `: ${why}`}.`,
    vFailed: (n) => `${fmtInt(n)} tugas terjadwal gagal saat terakhir jalan`, vWaiting: (n) => `${fmtInt(n)} tugas terjadwal menunggu persetujuan Anda`,
    vRunning: (n) => `${fmtInt(n)} tugas terjadwal sedang berjalan`, vNext: (name, when) => `Berikutnya: ${name}, ${when}`, now: "sekarang",
    count: (n) => `${fmtInt(n)} tugas terjadwal`, shown: (n) => `${fmtInt(n)} tugas terjadwal ditampilkan, sisanya belum dimuat`,
    allPaused: (jobs, n) => `${jobs}, ${n === 1 ? "dijeda" : n === 2 ? "keduanya dijeda" : "semuanya dijeda"}`,
    idle: (jobs) => `${jobs}, tidak ada yang terjadwal`, somePaused: (n) => `${fmtInt(n)} dijeda`,
    vDraft: (n) => `${fmtInt(n)} tugas terjadwal menunggu untuk menyala`, someHeld: (n) => `${fmtInt(n)} menunggu untuk menyala`,
    vUnsaved: (n) => `${fmtInt(n)} jadwal belum disimpan`,
    off: "Menunggu: layanan latar sedang mati.", vOff: (n) => `${fmtInt(n)} tugas terjadwal menunggu: layanan latar sedang mati`,
  },
);

const lastFailed = (j: JobView) => j.lastRun?.status === "failed" || j.lastRun?.status === "timeout";
/** Something went wrong that the owner should open: paused after errors, or an active job whose last run failed. */
export const jobFailed = (j: JobView): boolean => (j.status === "paused" ? j.pauseReason === "errors" : j.status === "active" && lastFailed(j));
const running = (j: JobView) => j.status === "active" && j.lastRun?.status === "running";

/** "Last run failed 13:20: <reason>." from the newest run; empty when it did not fail. */
function failure(j: JobView, now: number): string {
  const r = j.lastRun;
  if (!r || !lastFailed(j)) return "";
  const why = r.summary ? runSummary(j, r).replace(/[.\s]+$/, "") : "";
  return (r.status === "timeout" ? SAY().timedOut : SAY().failed)(runWhen(r.startedAt, now), why);
}

/** When a paused job would run if resumed now, by the host's own rule: a loop at once, a schedule at its next slot. */
function ifResumed(j: JobView, now: number): string {
  if (j.schedule) return SAY().resumeNext(fmtNext(nextDue(j.schedule, new Date(now)).toISOString(), now));
  return j.loop ? SAY().resumeNow : SAY().paused;
}

export interface JobSentence { level: "good" | "warn" | "bad"; text: string }

/** `off`: the background service is not running, so no time may be promised. */
export function jobSentence(j: JobView, now: number, off = false): JobSentence {
  const t = SAY();
  const draft = draftOf(j);
  if (draft) {
    if (draft.saved) return { level: "warn", text: draftText(draft) };
    const failed = failure(j, now);
    return { level: failed ? "bad" : "good", text: [failed, draftText(draft)].filter(Boolean).join(" ") };
  }
  if (j.waitingForOk) return { level: "warn", text: t.waiting };
  if (j.status === "done" || (isEndless(j) && j.status === "expired")) return { level: "good", text: t.done };
  if (j.status !== "active" && j.status !== "paused") return { level: "warn", text: t.expired };
  if (j.status === "paused") {
    if (j.pauseReason === "errors") return { level: "bad", text: [t.errors(j.failStreak), failure(j, now)].filter(Boolean).join(" ") };
    if (j.pauseReason === "budget") return { level: "warn", text: t.budget };
    if (j.pauseReason === "manager-missing") return { level: "warn", text: t.noManager };
    return { level: "good", text: off ? t.paused : ifResumed(j, now) };
  }
  const r = j.lastRun;
  if (r?.status === "running") return { level: "good", text: t.running(runWhen(r.startedAt, now)) };
  const waits = off && !!j.nextDueAt;
  const next = !j.nextDueAt ? t.noNext : waits ? t.off : Date.parse(j.nextDueAt) <= now ? t.due : t.next(fmtNext(j.nextDueAt, now));
  const failed = failure(j, now);
  if (failed) return { level: "bad", text: `${failed} ${next}` };
  const last = !r ? t.never : (r.status === "skipped" ? t.skipped : t.worked)(fmtRelative(r.startedAt, now));
  return { level: waits ? "warn" : "good", text: `${next} ${last}` };
}

export type JobButtonKind = "resume" | "run" | "again" | "telegram" | "signin" | "open" | "save";

/**
 * The one button of a job: Save for a tried draft; for a waiting draft the one thing it misses, when the owner can fix it at
 * once (link Telegram, sign in to Claude); Try again after a failed run; else Resume or Run now. Open for the rest: other or
 * more things missing, paused after errors, a run in progress, a finished job, a reader.
 */
export function jobButton(j: JobView, canWrite: boolean): JobButtonKind {
  if (!canWrite) return "open";
  const draft = draftOf(j);
  if (draft) {
    if (!draft.saved) return "save";
    const only = draft.missing.length === 1 ? draft.missing[0] : undefined;
    return only === "telegram" ? "telegram" : only === "claude" ? "signin" : "open";
  }
  if (running(j)) return "open";
  if (jobFailed(j)) return j.status === "active" ? "again" : "open";
  return j.status === "paused" ? "resume" : j.status === "active" ? "run" : "open";
}

export type JobPageButtonKind = Exclude<JobButtonKind, "open"> | "edit" | "extend";

/** The same button on the job's own page, where Open leads nowhere: the likeliest next step instead. Null for a finished job and a reader. */
export function jobPageButton(j: JobView, canWrite: boolean): JobPageButtonKind | null {
  const kind = jobButton(j, canWrite);
  if (kind !== "open") return kind;
  if (!canWrite || j.status === "done") return null;
  if (j.status === "paused" && !draftOf(j)) return "resume";
  return j.status === "expired" && !isEndless(j) ? "extend" : "edit";
}

const rank = (j: JobView): number => {
  const draft = draftOf(j);
  if (draft) return draft.saved ? 1 : 1.5;
  return jobFailed(j) ? 0 : j.waitingForOk ? 1 : running(j) ? 2 : j.status === "active" ? 3 : j.status === "paused" ? 4 : 5;
};
const due = (j: JobView): number => (j.status === "active" && j.nextDueAt ? Date.parse(j.nextDueAt) : Number.MAX_SAFE_INTEGER);

/** Failed, waiting for the owner, running, next due, paused, done; otherwise as served. */
export const jobOrder = (jobs: readonly JobView[]): JobView[] => [...jobs].sort((a, b) => rank(a) - rank(b) || due(a) - due(b));

/** The page header's verdict; `more` says that older jobs are not loaded, so no claim is made about them. */
export function jobsVerdict(jobs: readonly JobView[], more: boolean, now: number, off = false): { level: VerdictLevel; title: string; line: string } {
  const t = SAY();
  // A trial nobody saved is not a scheduled job: the others decide the verdict.
  const kept = jobs.filter((j) => draftOf(j)?.saved !== false);
  if (jobs.length && !kept.length) return { level: "unknown", title: t.vUnsaved(jobs.length), line: "" };
  const count = (more ? t.shown : t.count)(kept.length);
  const coming = kept.filter((j) => j.status === "active" && !running(j) && j.nextDueAt).sort((a, b) => due(a) - due(b));
  const upcoming = coming[0];
  const next = !upcoming ? "" : off ? t.vOff(coming.length) : t.vNext(jobTitle(upcoming), due(upcoming) <= now ? t.now : runWhen(upcoming.nextDueAt!, now));
  const failed = kept.filter(jobFailed).length;
  const waiting = kept.filter((j) => j.waitingForOk).length;
  const busy = kept.filter(running).length;
  const held = kept.filter((j) => draftOf(j)?.saved).length;
  // Waiting drafts are named beside any other news: they need him, and nothing else on the line says so.
  const line = (...parts: string[]) => [...parts, held ? t.someHeld(held) : ""].filter(Boolean).join(" · ");
  const level = held ? "warn" : "good";
  if (failed) return { level: "bad", title: t.vFailed(failed), line: line(next || count) };
  if (waiting) return { level: "warn", title: t.vWaiting(waiting), line: line(next || count) };
  if (busy) return { level, title: t.vRunning(busy), line: line(next || count) };
  if (held && !next) return { level: "warn", title: t.vDraft(held), line: count };
  const paused = kept.filter((j) => j.status === "paused" && !draftOf(j));
  if (next) return { level: off ? "warn" : level, title: next, line: line(count, paused.length ? t.somePaused(paused.length) : "") };
  if (paused.length === kept.length) {
    const blocked = paused.some((j) => j.pauseReason === "budget" || j.pauseReason === "manager-missing");
    return { level: blocked ? "warn" : "unknown", title: t.allPaused(count, paused.length), line: "" };
  }
  return { level: "unknown", title: t.idle(count), line: paused.length ? t.somePaused(paused.length) : "" };
}

/**
 * True when the opposite action puts the job back as it was. Resume resets the error count and counts the next run from
 * now, so a Pause is undone only for a clock-time schedule that is not yet due; a Resume only of the owner's own pause.
 */
export function undoRestores(action: "pause" | "resume", before: JobView, now: number): boolean {
  if (before.failStreak !== 0) return false;
  if (action === "resume") return (before.pauseReason ?? "owner") === "owner" && !before.waitingForOk && !before.needsOk;
  return !!before.schedule?.at && !before.retryOf && !before.runNowAt && !!before.nextDueAt && Date.parse(before.nextDueAt) > now;
}
