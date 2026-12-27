import type { ToolboxReach, ToolCase } from "./store.types.ts";

interface Leftover {
  /** How many of its processes could not be ended; absent when none, `true` when the caller may not learn the number. */
  survivors?: number | true;
}

export const OUTPUT_HIDDEN = "The output is hidden, because the tool uses the web and your role may not.";

/** A plain sentence saying why there is no result. Without `ran` nothing was started. */
export interface ToolRefusal extends Leftover {
  refused: string;
  ran?: true;
  /** It ran and was allowed to change the project. */
  mayChange?: true;
}

export interface ToolRunReply extends Leftover {
  runId: string;
  id: string;
  version: number;
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
  ms: number;
  /** Kept for a day. */
  workDir: string;
}

export interface ToolCaseReply {
  n: number;
  ok: boolean;
  timedOut: boolean;
  /** Absent in a hidden test, which has `exitExpected` instead: a tool can put what it read into the number. */
  exitCode?: number;
  exitExpected?: boolean;
  /** Only for the first failing cases, never in a hidden test. */
  stdout?: string;
  stderr?: string;
}

export interface ToolTestReply extends Leftover {
  runId: string;
  id: string;
  version: number;
  ok: boolean;
  cases: ToolCaseReply[];
  /** The tool uses the web and the caller's role may not: the caller learns only how each case ended. */
  hidden?: true;
}

export interface ToolProposeArgs {
  argv: string[];
  cwd: string;
  manifest: { id: string; reach: ToolboxReach } & Record<string, unknown>;
  files: Record<string, string>;
  cases: ToolCase[];
}

/** What the owner decides. An answer names the exact content he was shown: the sha256 covers the reach as well. */
export type ToolOwnerArgs =
  | { action: "archive" | "restore" | "withdraw"; id: string; by: string; key?: string }
  | { action: "approve" | "refuse" | "unanswer"; id: string; version: number; sha256: string; by: string; key?: string };

/** `argv` is the words after `tools`; its hash finds the permit, which alone says who asks. `cwd` is the CLI's folder. */
export interface ToolsVerbs {
  "tools.run": { args: { argv: string[]; cwd: string }; result: ToolRefusal | ToolRunReply };
  "tools.test": { args: { argv: string[]; cwd: string }; result: ToolRefusal | ToolTestReply };
  "tools.propose": { args: ToolProposeArgs; result: ToolRefusal | { id: string; version: number; sha256: string } };
  "tools.review": { args: { argv: string[]; cwd: string }; result: ToolRefusal | { id: string; version: number; ok: boolean } };
  /** `seen`: how many asked for nearly the same, other projects counting as one; `told`: the calling manager was told now. */
  "tools.need": { args: { argv: string[]; cwd: string }; result: ToolRefusal | { seen: number; told: boolean } };
  /** The dashboard's alone: `key` is this boot's dashboard key, `by` the owner's display name for the history. */
  "tools.owner": { args: ToolOwnerArgs; result: ToolRefusal | { ok: true } };
}
