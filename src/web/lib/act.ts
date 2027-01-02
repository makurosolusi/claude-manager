import type { Approval } from "../../host/approvals.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import { words } from "../../lang/lang.ts";
import type { PoolAgent } from "../../server/divisions.types.ts";
import type { Presence } from "./bot.persona.ts";
import type { ToneKey } from "./color.tokens.ts";
import { fmtInt, plural } from "./format.ts";
import type { ToolCall } from "./managers.model.ts";
import type { Mark } from "./workspace.sidebar.words.ts";
import { delegationOf, taskText, type BotState } from "./workspace.team.ts";
import { roleName } from "./roles.words.ts";
import { plainTaskTitle } from "./worker.title.ts";
import { toolKind } from "./tool.kinds.ts";
import { activityOf, type Mood } from "./workspace.turn.ts";

// What a manager, helper or chat is doing: one name per activity, drawn the same everywhere (components/act.mark.tsx).
// docs/plans/activity-marks.md

export type Act = "think" | "write" | "run" | "read" | "look" | "web" | "plan" | "send" | "brain" | "speak" | "hear" | "save" | "tool" | "helpers" | "you" | "failed" | "done" | "paused" | "idle" | "asleep" | "offline";

export const ACT_TONE: Record<Act, ToneKey> = {
  think: "info", write: "info", run: "info", read: "info", look: "info", web: "info", plan: "info", send: "info", brain: "info", speak: "info", hear: "info", save: "info", tool: "info",helpers: "neutral", you: "warning",
  failed: "danger", done: "success", paused: "neutral", idle: "neutral", asleep: "neutral", offline: "neutral",
};

const SAY = words(
  {
    think: "Thinking", write: "Editing files", run: "Running a command", read: "Reading", look: "Searching", web: "On the web", helpers: "Waiting for helpers",
    plan: "Updating the tasks", send: "Sending a message", brain: "Checking its notes", speak: "Speaking", hear: "Writing down what was said", save: "Saving", tool: "Using a tool",
    you: "Waiting for you", failed: "Failed", done: "Done", paused: "Paused", idle: "Idle", asleep: "Asleep", offline: "Offline",
    helpersOf: (n: number) => `Waiting on ${plural(n, "helper")}`,
    permission: (what: string) => `permission: ${what}`, question: "an answer to its question", planOk: "your OK on its plan",
    terminal: "an answer in the terminal", next: "preparing the next step",
  },
  {
    think: "Berpikir", write: "Mengubah file", run: "Menjalankan perintah", read: "Membaca", look: "Mencari", web: "Membuka web", helpers: "Menunggu helper",
    plan: "Memperbarui tugas", send: "Mengirim pesan", brain: "Membuka catatan", speak: "Berbicara", hear: "Menuliskan ucapan", save: "Menyimpan", tool: "Memakai tool",
    you: "Menunggu Anda", failed: "Gagal", done: "Selesai", paused: "Dijeda", idle: "Menganggur", asleep: "Tidur", offline: "Offline",
    helpersOf: (n) => `Menunggu ${fmtInt(n)} helper`,
    permission: (what) => `izin: ${what}`, question: "jawaban atas pertanyaannya", planOk: "persetujuan atas rencananya",
    terminal: "jawaban di terminal", next: "menyiapkan langkah berikutnya",
  },
);

/** The act in words, in the language in use; `n` counts the helpers waited for. */
export const actWords = (act: Act, n?: number): string => (act === "helpers" && n ? SAY().helpersOf(n) : SAY()[act]);

/** The act of a running tool (tool.kinds.ts); no tool is the model thinking. */
export const actOfTool = (tool: string | null | undefined): Act => (tool ? toolKind(tool).act : "think");

/** A manager's mood; `step` is the tool it runs now. */
export function actOfMood(mood: Mood, step?: string | null): Act {
  if (mood === "done" || mood === "failed") return mood;
  if (mood === "stopped") return "paused";
  if (step) return actOfTool(step);
  return mood === "waiting" ? "helpers" : "think";
}

export const actOfMark = (mark: Mark): Act => (mark === "working" ? "think" : mark === "waiting" ? "you" : "failed");

/** A helper's state; `step` is its last tool. */
export function actOfBotState(state: BotState, step?: string | null): Act {
  if (state === "working") return actOfTool(step);
  return state === "stopped" ? "paused" : state;
}

export const actOfPresence = (presence: Presence): Act =>
  presence === "working" ? "think" : presence === "waiting" ? "you" : presence;

/** A helper being waited for, in the words its row shows; `task` is empty when none is known. */
export interface NowHelper { taskId: string; role: string; name: string; task: string; step: string; tool?: string | null; since: string }

/** What the now line says: `since` (ms) only when the data tells when it began, `helpers` the longest running first. */
export interface Now { act: Act; detail?: string; since?: number; count?: number; helpers?: NowHelper[] }

export interface TurnFacts {
  /** Answer text is streaming: the text is the sign. */
  writing: boolean;
  approvals?: readonly Approval[];
  /** The calls of the reply in progress. */
  calls: readonly ToolCall[];
  workers: readonly WorkerView[] | null;
  pool?: readonly PoolAgent[];
  /** The helpers' live steps as the page saw them; the worker list's own are as of its last refetch. */
  groups?: Parameters<typeof activityOf>[4];
  /** Privacy mode (undefined until known): task titles show paths by their last part only. */
  hidePaths?: boolean;
  /** The chat's memory is being tidied: its own scene says so and counts the time. */
  tidying?: boolean;
}

/** Ordered by start, so a row never moves when its step changes. */
function helpersOf({ workers, pool = [], groups, hidePaths }: TurnFacts): NowHelper[] {
  return activityOf(true, workers, [], pool, groups).bots
    .map((b) => ({ taskId: b.taskId, role: b.name, name: roleName(b.name, pool), task: b.task ? plainTaskTitle(taskText(b.task, hidePaths)) : "", step: b.step, tool: b.tool, since: b.since }))
    .sort((a, b) => Date.parse(a.since) - Date.parse(b.since) || a.taskId.localeCompare(b.taskId));
}

function asked(a: Approval): string {
  if (a.kind === "question") return SAY().question;
  if (a.kind === "plan") return SAY().planOk;
  return a.kind === "terminal" ? SAY().terminal : SAY().permission(actWords(actOfTool(a.tool)).toLowerCase());
}

/** A running step's own row says what it does; only a question or plan adds what is waited for. */
function stepNow(t: ToolCall): Now {
  const act = actOfTool(t.name);
  return { act, ...(act === "you" ? { detail: t.name === "ExitPlanMode" ? SAY().planOk : SAY().question } : {}), since: t.startedAt };
}

/** What a running turn is doing; first match wins: it waits for the owner, a step, the helpers, thinking (not while tidying). */
export function nowOf(facts: TurnFacts): Now | null {
  const { writing, approvals = [], calls } = facts;
  if (writing) return null;
  const open = approvals.find((a) => a.status === "pending");
  if (open) return { act: "you", detail: asked(open), since: Date.parse(open.createdAt) };
  const running = calls.filter((c) => c.status === "running");
  const step = running.findLast((c) => !delegationOf(c));
  if (step) return stepNow(step);
  const helpers = helpersOf(facts);
  if (helpers.length) return { act: "helpers", count: helpers.length, helpers, since: Date.parse(helpers[0]!.since) };
  // A hand-off whose worker the list does not hold yet.
  if (running.length) return { act: "helpers", since: running[0]!.startedAt };
  if (facts.tidying) return null;
  return { act: "think", ...(calls.length ? { detail: SAY().next } : {}) };
}
