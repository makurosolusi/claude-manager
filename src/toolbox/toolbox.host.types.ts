import type { ToolboxReach, ToolCase } from "./store.types.ts";

interface Leftover {
  /** How many of its processes could not be ended; absent when none. */
  survivors?: number;
}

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
  exitCode: number;
  timedOut: boolean;
  /** Only for the first failing cases. */
  stdout?: string;
  stderr?: string;
}

export interface ToolTestReply extends Leftover { runId: string; id: string; version: number; ok: boolean; cases: ToolCaseReply[] }

export interface ToolProposeArgs {
  argv: string[];
  cwd: string;
  manifest: { id: string; reach: ToolboxReach } & Record<string, unknown>;
  files: Record<string, string>;
  cases: ToolCase[];
}

/** `argv` is the words after `tools`; its hash finds the permit, which alone says who asks. `cwd` is the CLI's folder. */
export interface ToolsVerbs {
  "tools.run": { args: { argv: string[]; cwd: string }; result: ToolRefusal | ToolRunReply };
  "tools.test": { args: { argv: string[]; cwd: string }; result: ToolRefusal | ToolTestReply };
  "tools.propose": { args: ToolProposeArgs; result: ToolRefusal | { id: string; version: number; sha256: string } };
  "tools.review": { args: { argv: string[]; cwd: string }; result: ToolRefusal | { id: string; version: number; ok: boolean } };
}
