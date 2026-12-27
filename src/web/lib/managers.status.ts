import type { LucideIcon } from "lucide-react";
import type { WaitingOn } from "../../host/waiting.on.ts";
import type { ExitReason, ManagerRecord } from "../../host/host.types.ts";
import { GOES_ON, KEPT_WAITS, WENT_ON_ONCE } from "../../host/turn.error.classify.ts";
import { words } from "../../lang/lang.ts";
import type { Act } from "./act.ts";
import type { ToneKey } from "./color.tokens.ts";
import { fmtDuration, fmtInt, fmtTime, plural } from "./format.ts";
import { crashWords, RESTART_SAY } from "./host.words.ts";
import { clockAt } from "./workspace.dock.read.ts";

// One status vocabulary for a manager row (docs/ux.md): label, tone and the reason line. Pure: `now` is passed in.

export type StatusKey =
  | "starting" | "working" | "needs_you" | "idle" | "stuck" | "sleeping" | "stopped" | "paused"
  | "crashed" | "crash-loop" | "ended" | "folder-missing";

export interface RowStatus {
  key: StatusKey;
  label: string;
  tone: ToneKey;
  /** The line under the badge; undefined when the label says it all. */
  reason?: string;
  /** The activity picture when the key alone does not tell it. */
  act?: Act;
  /** A still picture instead of an activity: what is not a robot's (the owner's own browser, the engine), or a state not read. */
  icon?: LucideIcon;
  /** A health warning says more than this reason, so it is shown instead. */
  healthFirst?: true;
}

const SAY = words(
  {
    byYou: "Stopped by you", afterIdle: "Stopped after being idle", background: "Moved to a background session", budget: "Daily budget reached",
    resuming: (span: string) => `resuming in ${span}`, since: (at: string) => `since ${at}`,
    interrupted: "Interrupted", suspendedMidWork: "Suspended mid-work; no person rejected it",
    sleeping: "Sleeping", budgetOver: "The budget pause is over. A message wakes it.", paused: "Paused",
    stoppedIdle: (min: number | null) => `Stopped after ${min === null ? "being" : `${min} min`} idle. A message wakes it.`,
    asleep: "Asleep", wakes: "A message wakes it.", stopped: "Stopped",
    transcript: "Transcript missing", crashLoop: "Crash loop", crashed: "Crashed", ended: "Ended",
    retrying: (at: string) => `retrying (sent again at ${at})`, retried: (at: string, outcome: string) => `retried at ${at}, ${outcome}`,
    ok: "ok", unknown: "result unknown", retryFailed: "retry failed", signInFailed: "Sign-in failed", errorOf: (kind: string) => `Error (${kind})`, goesOn: GOES_ON, wentOnOnce: WENT_ON_ONCE, keptWaits: KEPT_WAITS,
    folder: "Folder missing", folderGone: "Its folder no longer exists. Forget it.", terminal: "Running in a terminal", terminalReply: "Reply in that terminal",
    noConnection: "Waiting — no usable connection", addConnection: "Add or fix a connection under Settings › Claude › Connections",
    switching: "Switching connection…", switchingWhy: "The connection failed; the host is moving to the next one and will run the turn again.",
    inLine: (n: number) => `Waits for a free place (${n} before it)`,
    turnFailed: "Turn failed", starting: "Starting", working: "Working", needsYou: "Needs you", answer: "Waiting for an answer",
    forHelpers: (n: number) => `Waiting for ${plural(n, "helper")}`, canMessage: "You can message it now", waiting: "Waiting",
    idle: "Idle", ready: "Ready for your next message", stuck: "Stuck", noProgress: (min: number | null) => (min === null ? "No progress" : `No progress for ${min} min`),
    running: (n: number) => `${n} running`, stalled: (n: number) => `${n} stalled`, none: "None running",
    // The sentences of `waitingText` (src/host/waiting.on.ts), drawn from the same fields in the page's language.
    onAnswer: (tool: string, span: string) => `Waiting for your answer (${tool}, ${span})`, onApproval: (tool: string, span: string) => `Waiting for your approval (${tool}, ${span})`,
    onTimer: (what: string, span: string) => `Waiting for ${what} in ${span}`, onHelpers: (n: number, list: string) => `Waiting on ${plural(n, "helper")}: ${list}`,
    timers: { "automatic resume": "automatic resume", "Drive's next nudge": "Drive's next nudge" },
  },
  {
    byYou: "Dihentikan oleh Anda", afterIdle: "Dihentikan setelah menganggur", background: "Dipindahkan ke sesi latar belakang", budget: "Anggaran harian tercapai",
    resuming: (span) => `dilanjutkan dalam ${span}`, since: (at) => `sejak ${at}`,
    interrupted: "Terputus", suspendedMidWork: "Ditangguhkan di tengah pekerjaan; bukan ditolak oleh orang",
    sleeping: "Tidur", budgetOver: "Jeda anggaran sudah selesai. Pesan akan membangunkannya.", paused: "Dijeda",
    stoppedIdle: (min) => `Dihentikan setelah ${min === null ? "" : `${fmtInt(min)} mnt `}menganggur. Pesan akan membangunkannya.`,
    asleep: "Tidur", wakes: "Pesan akan membangunkannya.", stopped: "Dihentikan",
    transcript: "Transkrip hilang", crashLoop: "Error berulang", crashed: "Berhenti karena error", ended: "Berakhir",
    retrying: (at) => `mencoba lagi (dikirim ulang pukul ${at})`, retried: (at, outcome) => `dicoba lagi pukul ${at}, ${outcome}`,
    ok: "berhasil", unknown: "hasil belum diketahui", retryFailed: "gagal lagi", signInFailed: "Gagal masuk", errorOf: (kind) => `Error (${kind})`, goesOn: "Sebagian pekerjaan sudah jalan; aplikasi memeriksanya lalu lanjut sendiri, Anda tidak perlu apa-apa", wentOnOnce: "Aplikasi sudah mencoba lanjut sendiri tetapi terputus lagi; periksa hasilnya, lalu kirim ulang", keptWaits: "Belum ada koneksi Claude yang bisa dipakai. Pesan Anda disimpan dan terkirim sendiri begitu ada yang jalan lagi",
    folder: "Folder hilang", folderGone: "Foldernya sudah tidak ada. Lupakan saja.", terminal: "Berjalan di terminal", terminalReply: "Balas di terminal itu",
    noConnection: "Menunggu — tidak ada koneksi yang bisa dipakai", addConnection: "Tambah atau perbaiki koneksi di Settings › Claude › Connections",
    switching: "Mengganti koneksi…", switchingWhy: "Koneksinya gagal; host pindah ke koneksi berikutnya dan menjalankan giliran itu lagi.",
    inLine: (n) => `Menunggu giliran (${fmtInt(n)} di depannya)`,
    turnFailed: "Giliran gagal", starting: "Memulai", working: "Bekerja", needsYou: "Menunggu Anda", answer: "Menunggu jawaban",
    forHelpers: (n) => `Menunggu ${fmtInt(n)} helper`, canMessage: "Anda bisa mengirim pesan sekarang", waiting: "Menunggu",
    idle: "Menganggur", ready: "Siap untuk pesan berikutnya", stuck: "Macet", noProgress: (min) => (min === null ? "Tidak ada kemajuan" : `Tidak ada kemajuan selama ${fmtInt(min)} mnt`),
    running: (n) => `${fmtInt(n)} berjalan`, stalled: (n) => `${fmtInt(n)} macet`, none: "Tidak ada yang berjalan",
    onAnswer: (tool, span) => `Menunggu jawaban Anda (${tool}, ${span})`, onApproval: (tool, span) => `Menunggu persetujuan Anda (${tool}, ${span})`,
    onTimer: (what, span) => `Menunggu ${what} dalam ${span}`, onHelpers: (n, list) => `Menunggu ${fmtInt(n)} helper: ${list}`,
    timers: { "automatic resume": "dilanjutkan otomatis", "Drive's next nudge": "dorongan Drive berikutnya" },
  },
);

/** How many helpers a waiting line names, as in `waitingText`. */
const HELPERS_NAMED = 3;

/** His message kept until a place is free: how many start before it. */
export const inLineWords = (before: number): string => SAY().inLine(before);

/** `waitingText` in the page's language; a timer the page does not know keeps its own name. */
export function waitingWords(w: WaitingOn | null | undefined, now: number): string | null {
  if (!w) return null;
  const t = SAY();
  const since = (iso: string) => fmtDuration(now - (Date.parse(iso) || now));
  if (w.kind === "owner") return (w.what === "question" ? t.onAnswer : t.onApproval)(w.tool, since(w.since));
  if (w.kind === "timer") {
    const known: Record<string, string> = t.timers;
    return t.onTimer(Object.hasOwn(known, w.label) ? known[w.label]! : w.label, fmtDuration(Date.parse(w.due) - now));
  }
  const more = w.workers.length - HELPERS_NAMED;
  const list = w.workers.slice(0, HELPERS_NAMED).map((x) => `${x.name} (${since(x.startedAt)})`).join(", ");
  return t.onHelpers(w.workers.length, `${list}${more > 0 ? ` +${more}` : ""}`);
}

type Source = Pick<ManagerRecord, "status" | "exit" | "lastEventAt" | "createdAt"> & Partial<Pick<ManagerRecord, "lastTurnOk" | "lastError" | "conn" | "waitsBefore">> & { resumeAt?: string; waitingOn?: WaitingOn | null; cwdMissing?: true; /** Another process (a terminal) holds its session. */ outside?: unknown };

const MS_PER_MIN = 60_000;
const minutesSince = (iso: string | null | undefined, now: number): number | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? Math.max(1, Math.round((now - t) / MS_PER_MIN)) : null;
};

const CRASHES: readonly ExitReason[] = ["crash", "crash-loop", "crash-unsafe", "startup-failed", "missing-transcript"];

/** A chat cut off by a restart, in the words of the strip. */
const cutOff = (): string => RESTART_SAY().stopped;

const endedReason = (why: ExitReason): string | undefined => {
  const t = SAY();
  const ended: Partial<Record<ExitReason, string>> = { owner: t.byYou, reaped: t.afterIdle, "bg-session": t.background, "host-restart": cutOff(), budget: t.budget };
  return ended[why];
};

/** "resuming in 45s" while an automatic crash resume is pending. */
const countdown = (resumeAt: string | undefined, now: number): string | null => {
  const t = resumeAt ? Date.parse(resumeAt) : NaN;
  return Number.isFinite(t) && t > now ? SAY().resuming(fmtDuration(t - now)) : null;
};

const row = (key: StatusKey, label: string, tone: ToneKey, reason?: string): RowStatus => ({ key, label, tone, ...(reason ? { reason } : {}) });

/** A manager that stopped on an error, the same before and after a restart; `tail` adds what follows the reason. */
function crashRow(m: Source, why: ExitReason, tail: (base: string) => string): RowStatus {
  const t = SAY();
  const loop = why === "crash-loop";
  const base = why === "missing-transcript" ? t.transcript : crashWords(m.exit?.detail);
  return row(loop ? "crash-loop" : "crashed", loop ? t.crashLoop : t.crashed, "danger", tail(base));
}

function suspended(m: Source, now: number): RowStatus {
  const t = SAY();
  const why = m.exit?.reason;
  // "since 10:42": how long it has been suspended shows on every suspended row.
  const since = (text: string | undefined) => [text, m.exit ? t.since(whenAt(Date.parse(m.exit.at), now)) : null].filter(Boolean).join(" · ");
  if (m.exit?.problem === "interrupted") {
    return row("stopped", t.interrupted, "danger", since([m.lastError?.message, countdown(m.resumeAt, now)].filter(Boolean).join(" · ") || t.suspendedMidWork));
  }
  if (why === "budget" && m.exit?.lifted) return row("sleeping", t.sleeping, "neutral", since(t.budgetOver));
  if (why === "budget") return row("paused", t.paused, "warning", since(t.budget));
  if (why === "reaped") {
    const n = minutesSince(m.lastEventAt, m.exit ? Date.parse(m.exit.at) : now);
    return row("sleeping", t.sleeping, "neutral", since(t.stoppedIdle(n)));
  }
  if (why === "host-stop") return row("sleeping", t.asleep, "neutral", t.wakes); // it was quiet when the engine went down: nobody stopped it
  if (why && CRASHES.includes(why)) return { ...crashRow(m, why, since), healthFirst: true };
  return row("stopped", t.stopped, "neutral", since(why === "host-restart" ? cutOff() : why === "owner" ? t.byYou : undefined));
}

function exited(m: Source, now: number): RowStatus {
  const t = SAY();
  const why = m.exit?.reason;
  if (why && CRASHES.includes(why)) return crashRow(m, why, (base) => [base, countdown(m.resumeAt, now)].filter(Boolean).join(" · "));
  return row("ended", t.ended, "neutral", why ? endedReason(why) ?? m.exit?.detail : undefined);
}

/** Workers a manager waits for (a paused one does not work). */
export const runningOf = (list: readonly { status: string }[] | null | undefined): number => (list ?? []).filter((w) => w.status === "running" || w.status === "stopping").length;

/** The time alone would read as today's, so an earlier day is said too. */
export const whenAt = (ms: number, now: number): string => (new Date(ms).toDateString() === new Date(now).toDateString() ? clockAt(ms) : fmtTime(new Date(ms).toISOString(), now));

/** "10:42" local clock of an ISO time. */
const clockOf = (iso: string): string => clockAt(Date.parse(iso));

type TurnError = NonNullable<ManagerRecord["lastError"]>;

/** How the one automatic resend went: "retried at 12:01, ok", "… retry failed", or still running; "" when none ran. */
const retryWords = (r: TurnError["retry"]): string => {
  if (!r) return "";
  const t = SAY();
  if (r.outcome === "running") return ` · ${t.retrying(clockOf(r.at))}`;
  return ` · ${t.retried(clockOf(r.at), r.outcome === "ok" ? t.ok : r.outcome === "unknown" ? t.unknown : t.retryFailed)}`;
};

/** The line for a failed last turn: when it failed (first, so it never reads as when to send again), class, message (cause and next step) and the retry's outcome. Never carries a token. */
export const errorLine = (e: TurnError): string =>
  e.message === KEPT_WAITS
    ? `${clockOf(e.at)} · ${SAY().keptWaits}` // a wait, not an error
    : `${clockOf(e.at)} · ${e.class === "auth" ? SAY().signInFailed : SAY().errorOf(e.class)}: ${e.message.replace(GOES_ON, () => SAY().goesOn).replace(WENT_ON_ONCE, () => SAY().wentOnOnce)}${retryWords(e.retry)}`;

/** A failure nothing has to be done about: ignorable, or its automatic retry is running or went through. */
export const calmError = (e: TurnError): boolean => e.next === "ignore" || e.retry?.outcome === "ok" || e.retry?.outcome === "running";

/**
 * The chat was started again after that failure, or a turn runs now, so no page says it any more; the history keeps the
 * restart row and the crash note. A resume alone leaves `lastError` on the record; `conn.at` says when the child started.
 * A live chat whose last turn broke off keeps its line, and so does a resend or switch.
 */
export function errorPassed(m: Pick<ManagerRecord, "lastError" | "exit" | "status" | "conn">): boolean {
  const e = m.lastError;
  if (!e || m.exit || e.retrying || e.retry?.outcome === "running") return false;
  return m.status === "working" || m.status === "starting" || (!!m.conn && Date.parse(m.conn.at) > Date.parse(e.at));
}

/** "Proxy A …7890·1a2b3c4d" for the connection a manager runs on, or null (no stamp, or it runs on the login). */
export const connLabel = (c: ManagerRecord["conn"]): string | null => (c?.name ? `${c.name}${c.fp ? ` ${c.fp}` : ""}` : null);

/** Label, tone and reason of one manager row; a missing folder wins over every other state. `workers` = how many run for it. */
export function managerStatus(m: Source, now: number, workers = 0): RowStatus {
  const t = SAY();
  if (m.cwdMissing) return row("folder-missing", t.folder, "danger", t.folderGone);
  if (m.outside) return row("working", t.terminal, "info", t.terminalReply);
  if (m.waitsBefore !== undefined) return row("paused", t.inLine(m.waitsBefore), "info");
  if (m.exit?.reason === "connection" && (m.status === "exited" || m.status === "suspended")) {
    return row("paused", t.noConnection, "warning", countdown(m.resumeAt, now) ?? t.addConnection);
  }
  if (m.lastError?.retrying) return row("working", t.switching, "info", t.switchingWhy);
  if (m.lastError && m.lastTurnOk === false && m.status === "waiting" && !calmError(m.lastError) && !errorPassed(m)) return row("stuck", m.lastError.class === "auth" ? t.signInFailed : t.turnFailed, "danger", errorLine(m.lastError));
  switch (m.status) {
    case "starting": return row("starting", t.starting, "info");
    case "working": return row("working", t.working, "info");
    case "needs_you": return row("needs_you", t.needsYou, "warning", waitingWords(m.waitingOn, now) ?? t.answer);
    case "waiting": {
      const why = waitingWords(m.waitingOn, now);
      if (workers > 0) return row("idle", t.forHelpers(workers), "info", why ?? t.canMessage);
      return why ? row("idle", t.waiting, "info", why) : row("idle", t.idle, "success", t.ready);
    }
    case "stuck": return row("stuck", t.stuck, "warning", t.noProgress(minutesSince(m.lastEventAt ?? m.createdAt, now)));
    case "suspended": return suspended(m, now);
    case "exited": return exited(m, now);
  }
}

/** "3 running · 1 stalled", "None running", or "—" while unknown. */
export function workersLine(running: number | undefined, stalled = 0): string {
  if (running === undefined) return "—";
  const t = SAY();
  const parts = [running > 0 ? t.running(running) : "", stalled > 0 ? t.stalled(stalled) : ""].filter(Boolean);
  return parts.length ? parts.join(" · ") : t.none;
}
