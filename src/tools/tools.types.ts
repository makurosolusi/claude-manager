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
}

export interface ToolboxFile { path: string; text: string; cut: boolean }
export interface ToolboxVersion {
  version: number;
  at: string;
  madeBy: string;
  why: string;
  state: VersionState | null;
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
  /** How many of its processes could not be ended. */
  survivors?: number;
}
/** `GET /api/tools/toolbox?id=`: everything about one tool the agents made; newest first. */
export interface ToolboxDetail { id: string; versions: ToolboxVersion[]; history: ToolboxEvent[]; runs: ToolboxRun[]; runsFailed: boolean }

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
