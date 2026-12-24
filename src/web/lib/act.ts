import type { Approval } from "../../host/approvals.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import { words } from "../../lang/lang.ts";
import type { PoolAgent } from "../../server/divisions.types.ts";
import type { Presence } from "./bot.persona.ts";
import { toolLine } from "./chat.tool.line.ts";
import type { ToneKey } from "./color.tokens.ts";
import { fmtInt, plural } from "./format.ts";
import type { ToolCall } from "./managers.model.ts";
import type { Mark } from "./workspace.sidebar.words.ts";
import { delegationOf, workingNow, type BotState } from "./workspace.team.ts";
import { personaFor } from "./workspace.persona.ts";
import type { Mood } from "./workspace.turn.ts";

// What a manager, helper or chat is doing: one name per activity, drawn the same everywhere (components/act.mark.tsx).
// docs/plans/activity-marks.md

export type Act = "think" | "write" | "run" | "look" | "web" | "helpers" | "you" | "failed" | "done" | "paused" | "asleep";

export const ACT_TONE: Record<Act, ToneKey> = {
  think: "info", write: "info", run: "info", look: "info", web: "info", helpers: "neutral", you: "warning",
  failed: "danger", done: "success", paused: "neutral", asleep: "neutral",
};

const SAY = words(
  {
    think: "Thinking", write: "Editing files", run: "Running a command", look: "Reading", web: "On the web", helpers: "Waiting for helpers",
    you: "Waiting for you", failed: "Failed", done: "Done", paused: "Paused", asleep: "Idle",
    helpersOf: (n: number) => `Waiting for ${plural(n, "helper")}`,
    permission: (what: string) => `permission: ${what}`, question: "an answer to its question", plan: "your OK on its plan",
    terminal: "an answer in the terminal", next: "preparing the next step",
  },
  {
    think: "Berpikir", write: "Mengubah file", run: "Menjalankan perintah", look: "Membaca", web: "Membuka web", helpers: "Menunggu pembantu",
    you: "Menunggu Anda", failed: "Gagal", done: "Selesai", paused: "Dijeda", asleep: "Menganggur",
    helpersOf: (n) => `Menunggu ${fmtInt(n)} pembantu`,
    permission: (what) => `izin: ${what}`, question: "jawaban atas pertanyaannya", plan: "persetujuan atas rencananya",
    terminal: "jawaban di terminal", next: "menyiapkan langkah berikutnya",
  },
);

/** The act in words, in the language in use; `n` counts the helpers waited for. */
export const actWords = (act: Act, n?: number): string => (act === "helpers" && n ? SAY().helpersOf(n) : SAY()[act]);

const TOOL_ACT: Record<string, Act> = {
  Edit: "write", Write: "write", MultiEdit: "write", NotebookEdit: "write",
  Read: "look", Grep: "look", Glob: "look", LS: "look", NotebookRead: "look",
  WebSearch: "web", WebFetch: "web",
  Agent: "helpers", Task: "helpers",
  AskUserQuestion: "you", ExitPlanMode: "you",
};

/** The act of a running tool; no tool is the model thinking, an unknown one is a command. */
export function actOfTool(tool: string | null | undefined): Act {
  if (!tool) return "think";
  return TOOL_ACT[tool] ?? (tool.startsWith("mcp__") && /browser|chrome|playwright/i.test(tool) ? "web" : "run");
}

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
  return state === "idle" ? "asleep" : state === "stopped" ? "paused" : state;
}

export const actOfPresence = (presence: Presence): Act =>
  presence === "working" ? "think" : presence === "waiting" ? "you" : "asleep";

/** What the now line says: `since` (ms) only when the data tells when it began, `names` are the helpers'. */
export interface Now { act: Act; detail?: string; since?: number; count?: number; names?: string[] }

export interface TurnFacts {
  /** Answer text is streaming: the text is the sign. */
  writing: boolean;
  approvals?: readonly Approval[];
  /** The calls of the reply in progress. */
  calls: readonly ToolCall[];
  workers: readonly WorkerView[] | null;
  pool?: readonly PoolAgent[];
  hidePaths?: boolean;
}

function asked(a: Approval): string {
  if (a.kind === "question") return SAY().question;
  if (a.kind === "plan") return SAY().plan;
  return a.kind === "terminal" ? SAY().terminal : SAY().permission(actWords(actOfTool(a.tool)).toLowerCase());
}

function stepDetail(t: ToolCall, hidePaths?: boolean): string {
  if (actOfTool(t.name) === "you") return t.name === "ExitPlanMode" ? SAY().plan : SAY().question;
  const said = (t.input as { description?: unknown } | null)?.description;
  return typeof said === "string" && said ? said : toolLine(t, hidePaths).text;
}

/** What a running turn is doing; first match wins: it waits for the owner, a step, the helpers, thinking. */
export function nowOf({ writing, approvals = [], calls, workers, pool, hidePaths }: TurnFacts): Now | null {
  if (writing) return null;
  const open = approvals.find((a) => a.status === "pending");
  if (open) return { act: "you", detail: asked(open), since: Date.parse(open.createdAt) };
  const running = calls.filter((c) => c.status === "running");
  const step = running.findLast((c) => !delegationOf(c));
  if (step) return { act: actOfTool(step.name), detail: stepDetail(step, hidePaths), since: step.startedAt };
  const helpers = workingNow(workers);
  if (helpers.length) {
    return { act: "helpers", count: helpers.length, names: helpers.map((w) => personaFor(w.type, pool).nickname), since: Math.min(...helpers.map((w) => Date.parse(w.startedAt))) };
  }
  // A hand-off whose worker the list does not hold yet.
  if (running.length) return { act: "helpers", since: running[0]!.startedAt };
  return { act: "think", ...(calls.length ? { detail: SAY().next } : {}) };
}
