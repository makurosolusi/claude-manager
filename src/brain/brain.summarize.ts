import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeOps } from "./brain.update.ts";
import { renderBrain } from "./brain.render.ts";
import { BRAIN_CAPS, BRAIN_SECTIONS, type Brain, type BrainOp } from "./brain.types.ts";

const ERROR_CHARS = 300;
const MAX_BUDGET_USD = "0.05";

/** The summarizer failed; `cause` is a short text safe to show (capped, no env). */
export class SummarizeError extends Error {
  constructor(override readonly cause: string) {
    super(`brain summarizer failed: ${cause}`);
    this.name = "SummarizeError";
  }
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}
export interface RunOptions {
  cwd: string;
  env: Record<string, string>;
  stdin: string;
  timeoutMs: number;
}
export type SummarizeRun = (argv: string[], opts: RunOptions) => Promise<RunResult>;

export interface SummarizeInput {
  brain: Brain;
  delta: string;
  model: string;
  claudeBin: string;
  timeoutMs?: number;
  /** Replaces the process spawn; tests only. */
  run?: SummarizeRun;
}

const RULES = [
  "You maintain a project brain: a short structured memory a new manager reads first.",
  "Reply with only the JSON ops that change the brain after the new activity; return an empty ops list if nothing durable changed.",
  `At most ${BRAIN_CAPS.opsPerCall} ops, each text at most ${BRAIN_CAPS.itemChars} characters. Use the smallest diff: prefer update or done over add, and do not repeat existing items.`,
  "Never change or remove pinned items. Decisions are add-only: never update, remove or done a decision.",
  "Keep only facts a new manager needs. Skip what CLAUDE.md or auto memory already say.",
  "Never write secrets, tokens, passwords or credentials.",
  "For update, remove and done use the item id shown in the brain (b7).",
].join("\n");

/** JSON schema for the ops object; a root must be an object, so the array sits under `ops`. */
export const OPS_SCHEMA = {
  type: "object",
  properties: {
    ops: {
      type: "array",
      maxItems: BRAIN_CAPS.opsPerCall,
      items: {
        type: "object",
        properties: {
          op: { enum: ["add", "update", "remove", "done"] },
          section: { enum: [...BRAIN_SECTIONS] },
          id: { type: "string" },
          text: { type: "string" },
          why: { type: "string" },
        },
        required: ["op"],
      },
    },
  },
  required: ["ops"],
};

/** The argv after the binary; every flag is verified in PLAN/12 §1. */
export const summarizeArgs = (model: string, bare: boolean): string[] => [
  "-p", "--model", model, "--output-format", "json", "--json-schema", JSON.stringify(OPS_SCHEMA),
  "--no-session-persistence", "--permission-prompts", "none", "--max-budget-usd", MAX_BUDGET_USD,
  "--system-prompt", RULES, "--tools", "",
  ...(bare ? ["--bare"] : []),
];

const defaultRun: SummarizeRun = async (argv, o) => {
  const child = Bun.spawn(argv, { cwd: o.cwd, env: o.env, stdin: new Blob([o.stdin]), stdout: "pipe", stderr: "pipe" });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, o.timeoutMs);
  try {
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (timedOut) throw new SummarizeError(`timed out after ${o.timeoutMs} ms`);
    return { code, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
};

/** First JSON value in free text: whole text, a fenced block, or the outermost braces/brackets. */
function jsonFromText(text: string): unknown {
  const t = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(t)?.[1];
  const a = t.search(/[[{]/);
  const closer = t[a] === "[" ? "]" : "}";
  const tries = [t, fenced, a >= 0 ? t.slice(a, t.lastIndexOf(closer) + 1) : undefined];
  for (const c of tries) {
    if (!c) continue;
    try {
      return JSON.parse(c);
    } catch {
      continue; // try the next candidate shape
    }
  }
  return undefined;
}

/** One basic-tier `claude -p` call that turns brain + new activity into ops. Throws `SummarizeError`. */
export async function summarize(inp: SummarizeInput): Promise<{ ops: BrainOp[]; costUsd: number; model: string }> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  env.CLAUDE_MANAGER_BRAIN_RUN = "1";
  const dir = mkdtempSync(join(tmpdir(), "cm-brain-")); // no project CLAUDE.md, hooks or .mcp.json load from here
  try {
    const argv = [inp.claudeBin, ...summarizeArgs(inp.model, Boolean(process.env.ANTHROPIC_API_KEY))];
    const stdin = `Current brain:\n${renderBrain(inp.brain)}\n\nNew activity:\n${inp.delta}\n`;
    let res: RunResult;
    try {
      res = await (inp.run ?? defaultRun)(argv, { cwd: dir, env, stdin, timeoutMs: inp.timeoutMs ?? 120_000 });
    } catch (err) {
      if (err instanceof SummarizeError) throw err;
      throw new SummarizeError(`spawn ${inp.claudeBin}: ${(err as Error).message}`.slice(0, ERROR_CHARS));
    }
    let env_: Record<string, any> | undefined;
    try {
      env_ = JSON.parse(res.stdout);
    } catch {
      env_ = undefined; // not an envelope; reported below with stderr
    }
    if (res.code !== 0 || !env_ || env_.is_error) {
      const msg = typeof env_?.result === "string" && env_.result ? env_.result : res.stderr || res.stdout || `exit ${res.code}`;
      throw new SummarizeError(`exit ${res.code}: ${msg}`.slice(0, ERROR_CHARS));
    }
    const raw = env_.structured_output ?? (typeof env_.result === "string" ? jsonFromText(env_.result) : undefined);
    const parsed = normalizeOps(raw);
    if (!parsed) throw new SummarizeError("no ops JSON in the summarizer output");
    return { ops: parsed.ops, costUsd: Number(env_.total_cost_usd) || 0, model: inp.model };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
