import type { VersionState } from "../toolbox/rules.state.ts";
import type { EventName, ToolboxReach } from "../toolbox/store.types.ts";

/** What a tool can do at most: look, change things here, send something out, or do what cannot be undone. */
export type Reach = "reads" | "changes" | "sends" | "permanent";

export const TOOL_GROUPS = ["chat", "tasks", "memory", "files", "commands", "web", "communication", "team", "schedule", "protection", "devices", "voice", "skills", "other"] as const;
export type ToolGroup = (typeof TOOL_GROUPS)[number];

export type ToolOrigin = "claude-code" | "cm" | "mcp" | "skill" | "toolbox";
export interface ToolWords { en: string; id: string }

/** One tool as the registry describes it; `name` is what the agent calls. */
export interface ToolEntry { name: string; origin: "claude-code" | "cm"; group: ToolGroup; does: ToolWords; reach: Reach[] }

/** One row of `GET /api/tools`. `does` and `reach` are null for a tool nobody described yet. */
export interface ToolRow {
  name: string;
  origin: ToolOrigin;
  /** The MCP server it comes from, for origin "mcp". */
  server?: string;
  group: ToolGroup;
  does: ToolWords | null;
  reach: Reach[] | null;
  roles: { name: string; access: "yes" | "ask" | "no" }[];
  /** The very text the agent is given about the tool, and the names of its inputs, when we know them. */
  told?: string;
  inputs?: string[];
  isNew: boolean;
  /** For origin "toolbox": a tool the agents made; `name` is its id. */
  toolbox?: ToolboxFacts;
}

/** What names one row. A toolbox id may equal another tool's name, so it is kept apart ("/" is in no tool name). */
export const toolKey = (row: Pick<ToolRow, "name" | "origin">): string => (row.origin === "toolbox" ? `toolbox/${row.name}` : row.name);

/** Why a toolbox tool will not run: changed outside the app, or it cannot be read. */
export type ToolboxProblem = "changed" | "unreadable";

export interface ToolboxFacts {
  /** Of the newest version; null when the tool has a problem. */
  state: VersionState | null;
  /** The newest version, and the one every project gets. */
  version: number | null;
  live: number | null;
  /** The agent that wrote the newest version and the project the tool was born in ("" when unknown or private). */
  madeBy: string;
  bornIn: string;
  /** What `reach` cannot say; null when the tool has a problem. */
  may: { project: ToolboxReach["project"]; hosts: string[]; secrets: string[] } | null;
  problem?: ToolboxProblem;
  /** The newest reviewed version that no yes of the owner covers; `answered`: he said no to it. Absent when there is nothing to decide. */
  share?: { version: number; sha256: string; may: ToolboxReach; purpose: ToolWords; answered: boolean };
  /** "yes" while one of his yeses stands, "no" when his last answer was a no. */
  sharing?: "yes" | "no";
}

export interface ToolboxFile { path: string; text: string; cut: boolean }
/** What another agent judged about exactly this content; `ok` false is "sent back", which stands. */
export interface ToolboxReview { ok: boolean; who: string; at: string; why: string }
export interface ToolboxVersion {
  version: number;
  at: string;
  madeBy: string;
  why: string;
  state: VersionState | null;
  /** Absent when nobody but its author judged it. */
  review?: ToolboxReview;
  problem?: ToolboxProblem;
  files: ToolboxFile[];
  /** Some files, or all of an old version's, are not in this reply. */
  more: boolean;
  cases: { args: string[]; stdin?: string; exit: number; stdout: string[] }[];
}
export interface ToolboxEvent { at: string; version: number; event: EventName; ok?: boolean; who: string; project: string; why: string }
export interface ToolboxRun {
  at: string;
  agent: string;
  project: string;
  version: number;
  test: boolean;
  /** Undefined when no end was recorded. */
  ok?: boolean;
  exitCode?: number;
  ms?: number;
  timedOut?: boolean;
  refused?: string;
  /** With `refused`: the tool had started and was then stopped. */
  ran?: true;
  /** The app stopped before the tool ended. */
  interrupted?: true;
  /** How many of its processes could not be ended; `true` for some, number not told. */
  survivors?: number | true;
}
/** `GET /api/tools/toolbox?id=`: everything about one tool the agents made; newest first. */
export interface ToolboxDetail { id: string; versions: ToolboxVersion[]; history: ToolboxEvent[]; runs: ToolboxRun[]; runsFailed: boolean }

export type ToolboxAction = "archive" | "restore";
/** Sharing with every project: `approve`, `refuse` and `unanswer` (his answer counts as never given) name the exact content he was shown. */
export type ShareAct = { action: "approve" | "refuse" | "unanswer"; id: string; version: number; sha256: string } | { action: "withdraw"; id: string };
/** The owner's own act on a tool, and its answer: done, or a sentence saying why not. */
export type ToolboxAct = { action: ToolboxAction; id: string } | ShareAct;
export type ToolboxActReply = { ok: true } | { refused: string };

/** One row of `GET /api/tools/use`: real use, from the recorded calls. `name` is the row's `toolKey`. */
export interface ToolUse {
  name: string;
  total: number;
  last30: number;
  lastAt: string;
  byAgent: { name: string; n: number }[];
  byProject: { name: string; n: number }[];
}
export interface ToolUseReply { since: string | null; tools: ToolUse[] }

/** `GET /api/tools/recent?name=`: the last calls of one tool, newest first (20 at most). */
export interface ToolCall { at: string; agent: string; project: string; session: string }
