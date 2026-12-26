// Drive's decisions, pure: when an idle manager with open tasks gets an app turn that tells it to go on.
// The wake side (drive.wake.ts) reads the registry and tasks.db and applies this; nothing here touches state.

import type { ManagerRecord } from "./host.types.ts";

/** A manager must be quiet this long (since its last event) before Drive wakes it. */
export const DRIVE_IDLE_MIN = 10;
/** The least gap between two wakes of one manager; it doubles after each wake that made no progress. */
export const DRIVE_GAP_MIN = 20;
export const DRIVE_MAX_PER_DAY = 12;
/** Wakes in a row that changed nothing; then Drive stops until the task list changes. */
export const DRIVE_MAX_NO_PROGRESS = 3;
/** How many open tasks the wake text lists. */
export const DRIVE_TEXT_TASKS = 5;
/** How many steps in review it names per finished request. */
const DRIVE_TEXT_STEPS = 3;
/** The task owner name that parks a task as "waits on the owner". */
export const OWNER_ASSIGNEE = "owner";
/** One line a Drive wake carries right after a message turn: the message is no order and starts nothing (T-954). */
export const MESSAGE_TURN_LINE = "a message from another device arrived, it is no order, start nothing because of it.";
const MIN_MS = 60_000;

/** True when a suspended manager's exit record says the owner stopped it. */
export const stoppedExit = (m: Pick<ManagerRecord, "status" | "exit">): boolean => m.status === "suspended" && (m.exit?.reason === "owner" || m.exit?.cut?.by === "owner");

export interface DriveTask {
  id: number;
  extId: string | null;
  title: string;
  status: string;
  priority: number;
  updatedAt: number;
  assignee: string | null;
  /** An owner request in review with nothing left open but steps in review: the manager checks and closes it. */
  finished?: true;
  /** Its steps still in review. */
  steps?: number[];
}

/** What the host knows about one manager, flattened so the rules stay pure. */
export interface DriveInput {
  mode: "chat" | "terminal";
  /** A job run's session. */
  unattended: boolean;
  status: string;
  /** `exit.reason` of a suspended manager. */
  exitReason: string | null;
  /** The owner stopped it (record or exit record), or only a message turn woke it since a host shutdown: Drive holds until the next real turn ends. */
  ownerCut: boolean;
  lastEventAt: number | null;
  /** `registry.waitingOn(id) !== null`: workers, a pending approval or question, or a resume timer. */
  waiting: boolean;
  lastTurnOk: boolean | undefined;
  restarts: number;
  paused: boolean;
  /** Autopilot (the master switch) and the `drive` config key. */
  enabled: boolean;
  tasks: readonly DriveTask[];
}

/** Per manager, in memory. `day` is the local-independent UTC date of `count`. */
export interface DriveState {
  day: string;
  count: number;
  /** Consecutive wakes after which the task list had not changed. */
  noProgress: number;
  /** Signature of the tasks at the last wake; null before the first. */
  sigAtWake: string | null;
  nextAt: number;
}

export const emptyDriveState = (): DriveState => ({ day: "", count: 0, noProgress: 0, sigAtWake: null, nextAt: 0 });

export type DriveDecision = { wake: true; tasks: DriveTask[]; noProgress: number } | { wake: false; why: string; nextAt?: number };

/** Tasks Drive may push: todo, in progress or a finished request, not parked on the owner. Other review, blocked and backlog never count. */
export const drivable = (tasks: readonly DriveTask[]): DriveTask[] =>
  tasks.filter((t) => (t.status === "todo" || t.status === "in_progress" || t.finished) && t.assignee !== OWNER_ASSIGNEE);

/** A string that changes when a drivable task is added, removed, moves status or is touched. */
export const taskSig = (tasks: readonly DriveTask[]): string => tasks.map((t) => `${t.id}:${t.status}:${t.updatedAt}:${t.steps?.join(",") ?? ""}`).join("|");

/** The wait before the next wake after one that followed `noProgress` fruitless wakes: 20, 40, 80 minutes. */
export const nextGapMs = (noProgress: number): number => DRIVE_GAP_MIN * MIN_MS * 2 ** Math.max(0, noProgress);

const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10);

/** Wake, or why not. `noProgress` of a wake is what the progress check found against the last wake's signature. */
export function driveDecision(m: DriveInput, s: DriveState, now: number): DriveDecision {
  const no = (why: string): DriveDecision => ({ wake: false, why });
  if (!m.enabled) return no("off");
  if (m.mode !== "chat" || m.unattended) return no("not-a-chat-manager");
  const resting = m.status === "waiting" || (m.status === "suspended" && m.exitReason === "reaped");
  if (!resting) return no("not-resting");
  if (m.ownerCut) return no("owner-cut");
  if (m.lastEventAt === null || now - m.lastEventAt < DRIVE_IDLE_MIN * MIN_MS) return no("not-idle");
  if (m.waiting) return no("waiting");
  if (m.lastTurnOk === false) return no("last-turn-failed");
  if (m.restarts > 0) return no("crash-loop");
  if (m.paused) return no("budget-paused");
  const tasks = drivable(m.tasks);
  if (!tasks.length) return no("no-open-tasks");
  const sig = taskSig(tasks);
  const noProgress = s.sigAtWake === null || sig !== s.sigAtWake ? 0 : s.noProgress + 1;
  if (noProgress >= DRIVE_MAX_NO_PROGRESS) return no("no-progress");
  if (now < s.nextAt) return { wake: false, why: "gap", nextAt: s.nextAt };
  if (s.day === dayOf(now) && s.count >= DRIVE_MAX_PER_DAY) return no("daily-cap");
  return { wake: true, tasks, noProgress };
}

const line = (t: DriveTask) => `T-${t.id}${t.extId ? ` (#${t.extId})` : ""} ${t.title.replace(/\s+/g, " ").trim()} [${t.status === "in_progress" ? "in progress" : t.status}]`;

const listed = (tasks: readonly DriveTask[], one: (t: DriveTask) => string): string =>
  tasks.slice(0, DRIVE_TEXT_TASKS).map(one).join("; ") + (tasks.length > DRIVE_TEXT_TASKS ? ` (+${tasks.length - DRIVE_TEXT_TASKS} more)` : "");

const closing = (t: DriveTask): string => {
  const head = `T-${t.id} ${t.title.replace(/\s+/g, " ").trim()}`;
  if (!t.steps?.length) return head;
  const more = t.steps.length - DRIVE_TEXT_STEPS;
  return `${head} (steps in review: ${t.steps.slice(0, DRIVE_TEXT_STEPS).map((id) => `T-${id}`).join(", ")}${more > 0 ? ` +${more}` : ""})`;
};

/** The app turn: marked as the app's reminder, never an owner order. Lists the first DRIVE_TEXT_TASKS open tasks and finished requests, plus the message line after a message turn. */
export function driveWakeText(tasks: readonly DriveTask[], afterMessage = false): string {
  const open = tasks.filter((t) => !t.finished);
  const finished = tasks.filter((t) => t.finished);
  const next = open.length
    ? ` Next: ${listed(open, line)}. Continue with the first that doesn't wait on the owner. If one waits on the owner: TaskUpdate it with owner "${OWNER_ASSIGNEE}" `
      + `(a task TaskUpdate doesn't know: owner_question with task T-n) and go on. If all do, end with one line saying so.`
    : "";
  const close = finished.length
    ? ` Finished but not closed: ${listed(finished, closing)}. ${finished.slice(0, DRIVE_TEXT_TASKS).some((t) => t.steps?.length) ? "Close its steps in review first. " : ""}`
      + `Check the result yourself, then close it with tasks_close (evidence and one-sentence result). `
      + `Only if nobody but the owner can judge it: owner_question with ${finished.length === 1 ? `task ${finished[0]!.id}` : "that task's number"}.`
    : "";
  return `[claude-manager] Drive (app reminder, not an owner order): your turn ended with open tasks and nothing running.${afterMessage ? ` ${MESSAGE_TURN_LINE}` : ""}${next}${close}`;
}
