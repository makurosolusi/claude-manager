// Where a task stands, in one sentence, and the buttons that move it on: the Tasks drawer and the "For the team" rows both
// say it from here. Pure: `now` is passed in.
import { stuck } from "../../board/work.state.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { STUCK_WHY, type Task, type TaskDetail, type TaskHistory, type TaskRun } from "../../tasks/tasks.types.ts";
import type { VerdictLevel } from "@/components/verdict.line.tsx";
import { fmtInt } from "./format.ts";
import { taskWhy } from "./host.words.ts";
import { callNameOf } from "./manager.callname.ts";
import { managerStatus } from "./managers.status.ts";
import { REQUEST_WORDS } from "./requests.words.ts";
import { TASK_WORDS } from "./tasks.smart.words.ts";
import { taskText } from "./workspace.team.ts";
import { currentLang, words } from "../../lang/lang.ts";

const SAY = words(
  {
    done: (on: string) => `Done on ${on}`, cancelled: (on: string) => `Cancelled on ${on}`,
    blocked: (on: string, why: string) => `Blocked since ${on}: ${why}`, blockedNote: (on: string, note: string) => `Blocked since ${on}. Last note: ${note}`,
    blockedNoReason: (on: string) => `Blocked since ${on}, no reason was written`, halted: (who: string) => `${who} has stopped`,
    review: "Ready for your check", nobody: "Nobody was told about this yet", gone: "Its manager no longer exists",
    stuck: (span: string) => `No progress for ${span}`, hours: (n: number) => `${n} ${n === 1 ? "hour" : "hours"}`, days: (n: number) => `${n} ${n === 1 ? "day" : "days"}`,
    working: (who: string) => `${who} is working on it`, notStarted: (who: string) => `${who} has it, not started yet`, backlog: "Not planned yet",
    unblock: "Unblock", give: (who: string) => `Give to ${who}`, start: "Start a manager",
    askAgain: (who: string) => `Ask ${who} again`, chat: "Open chat", askStart: (who: string) => `Ask ${who} to start`, move: "Move to To do",
    itsManager: "Its manager",
  },
  {
    done: (on) => `Selesai ${on}`, cancelled: (on) => `Dibatalkan ${on}`,
    blocked: (on, why) => `Diblokir sejak ${on}: ${why}`, blockedNote: (on, note) => `Diblokir sejak ${on}. Catatan terakhir: ${note}`,
    blockedNoReason: (on) => `Diblokir sejak ${on}, alasannya tidak ditulis`, halted: (who) => `${who} berhenti`,
    review: "Siap Anda periksa", nobody: "Belum ada yang diberi tahu", gone: "Manajernya sudah tidak ada",
    stuck: (span) => `Tidak ada kemajuan ${span}`, hours: (n) => `${fmtInt(n)} jam`, days: (n) => `${fmtInt(n)} hari`,
    working: (who) => `${who} sedang mengerjakannya`, notStarted: (who) => `Sudah di ${who}, belum dimulai`, backlog: "Belum direncanakan",
    unblock: "Buka blokir", give: (who) => `Serahkan ke ${who}`, start: "Mulai manager",
    askAgain: (who) => `Tanya ${who} lagi`, chat: "Buka chat", askStart: (who) => `Minta ${who} mulai`, move: "Pindahkan ke To do",
    itsManager: "Manajernya",
  },
);

export type TaskAct = "unblock" | "accept" | "sendBack" | "give" | "start" | "askAgain" | "chat" | "askStart" | "move";
export interface VerdictButton { act: TaskAct; label: string; /** Whom `give`, `askAgain`, `askStart` and `chat` reach. */ managerId?: string }
export interface TaskVerdict { level: VerdictLevel; title: string; buttons: VerdictButton[]; /** No button is the main one: nothing is asked of the reader. */ quiet?: true }

type Managers = readonly ManagerRow[];

/** Who does a task, as a name. */
export const ownerName = (owner?: string | null): string | undefined => (owner ? owner[0]!.toUpperCase() + owner.slice(1) : undefined);

/** An owner request, as requests.host.ts reads one (OWNER_REQUEST): in review it is its manager's to check, his once that is gone. */
export const isOwnRequest = (t: Pick<Task, "source" | "parentId" | "kind">): boolean => t.source === "owner" && t.parentId === null && (!t.kind || t.kind === "request");

/** What a row and its details say of work the owner checks. */
export const yourCheckText = (): string => SAY().review;

/** Finished work that is not the owner's to check, in the words its row and its details both use. */
export function checkingText(owner: string | undefined, why: string | null | undefined): string {
  const t = TASK_WORDS();
  const finished = t.finished(ownerName(owner));
  // The ticker's flag on a Review task that did not close for hours (merge not detected, unverified, …).
  return why?.startsWith(`${STUCK_WHY}:`) ? `${finished}. ${taskWhy(why)}.` : t.checks(finished);
}

/** The newest live manager of the task's project, the one a task is given to; null when there is none. */
export function managerFor(task: Pick<Task, "project">, managers: Managers): ManagerRow | null {
  const live = managers.filter((m) => m.projectKey === task.project && m.status !== "exited" && !m.closing && !m.outside);
  return live.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))[0] ?? null;
}

/** "24 Dec", with the year when it is not this one. */
function day(at: number, now: number): string {
  const year = new Date(at).getFullYear() === new Date(now).getFullYear() ? undefined : "numeric";
  return new Intl.DateTimeFormat(currentLang() === "id" ? "id-ID" : "en-GB", { day: "numeric", month: "short", year }).format(at);
}

/** The blocked sentence: the written reason, else the newest comment as a note, else that none was written. */
function blockedWords(t: Task, history: readonly TaskHistory[], on: string, hidePaths: boolean | undefined): string {
  if (t.why) return SAY().blocked(on, taskText(taskWhy(t.why), hidePaths));
  const note = history.filter((h) => h.kind === "comment" && h.new).sort((a, b) => b.at - a.at || b.id - a.id)[0];
  return note ? SAY().blockedNote(on, taskText(note.new!, hidePaths)) : SAY().blockedNoReason(on);
}

/** The manager's chat is stopped, in error or exited: nothing works on the task. */
function halted(m: ManagerRow, now: number): boolean {
  const s = managerStatus(m, now);
  return s.tone === "danger" || s.key === "stopped" || s.key === "ended";
}

/** How long an in-progress task has had no progress, or null while it moves. */
function stalled(t: Task, runs: readonly TaskRun[], now: number): string | null {
  const last = [...runs].sort((a, b) => b.startedAt - a.startedAt)[0];
  const s = stuck({ runs: runs.length, updatedAt: t.updatedAt, lastRun: last ? { ...last, endedAt: last.endedAt ?? null } : null }, now);
  if (!s) return null;
  const hours = Math.max(1, Math.floor(s.idleMin / 60));
  return hours < 24 ? SAY().hours(hours) : SAY().days(Math.floor(hours / 24));
}

/**
 * The first rule that fits. `managers` undefined means the list was not read: no manager is then called gone, and nothing is
 * offered that needs one. `hidePaths`: privacy mode, unknown counts as on. `his`: a task in review is the owner's to check
 * (it is in "Needs you"); his own request in review also is once its manager is gone. Otherwise the manager checks it.
 */
export function taskVerdict(detail: Pick<TaskDetail, "task" | "history" | "runs">, managers: Managers | undefined, now: number, hidePaths?: boolean, his = true): TaskVerdict {
  const { task: t, history, runs } = detail;
  const say = SAY();
  const of = (level: VerdictLevel, title: string, ...buttons: VerdictButton[]): TaskVerdict => ({ level, title, buttons });
  if (t.status === "done") return of("good", say.done(day(t.doneAt ?? t.updatedAt, now)));
  if (t.status === "cancelled") return of("unknown", say.cancelled(day(t.updatedAt, now)));
  if (t.status === "blocked") {
    const moved = history.filter((h) => h.kind === "status" && h.new === "blocked").sort((a, b) => b.at - a.at)[0];
    return of("bad", blockedWords(t, history, day(moved?.at ?? t.updatedAt, now), hidePaths), { act: "unblock", label: say.unblock });
  }
  if (t.status === "review") {
    // The same decision as on a request, so the same words.
    const { act } = REQUEST_WORDS();
    const buttons: VerdictButton[] = [{ act: "accept", label: act.accept }, { act: "sendBack", label: act.reopen }];
    const left = isOwnRequest(t) && (!t.managerId || (!!managers && !managers.some((m) => m.id === t.managerId)));
    return his || left ? of("warn", yourCheckText(), ...buttons) : { ...of("info", checkingText(t.assigneeName ?? t.assigneeRole ?? undefined, t.why), ...buttons), quiet: true };
  }
  // Before the manager rules: a backlog card without a manager is normal, not a warning.
  if (t.status === "backlog") return of("unknown", say.backlog, { act: "move", label: say.move });

  const next = managers ? managerFor(t, managers) : null;
  const give: VerdictButton[] = !managers ? [] : next ? [{ act: "give", label: say.give(callNameOf(next)), managerId: next.id }] : [{ act: "start", label: say.start }];
  if (!t.managerId) return of("warn", say.nobody, ...give);
  const mine = managers?.find((m) => m.id === t.managerId);
  if (t.why === "manager removed" || (managers && !mine)) return of("warn", say.gone, ...give);
  const who = mine ? callNameOf(mine) : say.itsManager;
  const to = (act: TaskAct, label: string): VerdictButton => ({ act, label, managerId: t.managerId! });
  if (t.status === "todo") return of("unknown", say.notStarted(who), to("askStart", say.askStart(who)));
  const idle = stalled(t, runs, now);
  if (idle) return of("bad", say.stuck(idle), to("askAgain", say.askAgain(who)));
  if (mine && halted(mine, now)) return of("warn", say.halted(who), to("chat", say.chat));
  return of("good", say.working(who), to("chat", say.chat));
}
