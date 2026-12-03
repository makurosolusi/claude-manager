import { withConnection } from "./connection.env.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ERROR_CHARS = 300;
const DEFAULT_TIMEOUT_MS = 120_000;
/** After a timeout kill, how long to wait for the child and its streams before giving up on them. */
export const STREAM_GRACE_MS = 1500;
/** Generic marker for any isolated one-shot run. */
export const ONESHOT_ENV = "CLAUDE_MANAGER_ONESHOT";
/** Legacy marker the hooks already gate on; keep it set next to `ONESHOT_ENV`. */
export const BRAIN_RUN_ENV = "CLAUDE_MANAGER_BRAIN_RUN";

/** A one-shot run failed; `cause` is a short text safe to show (capped, no env); `costUsd` is what the run still cost. */
export class OneshotError extends Error {
  constructor(override readonly cause: string, readonly costUsd = 0) {
    super(`oneshot failed: ${cause}`);
    this.name = "OneshotError";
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
export type OneshotRun = (argv: string[], opts: RunOptions) => Promise<RunResult>;

export interface OneshotInput {
  /** Sent on stdin. */
  prompt: string;
  systemPrompt: string;
  schema: object;
  model: string;
  budgetUsd: number;
  timeoutMs?: number;
  claudeBin: string;
  /** Replaces the process spawn; tests only. */
  run?: OneshotRun;
  /** Environment the child inherits and where the API key is looked up; defaults to `process.env`. */
  env?: Record<string, string | undefined>;
}

/**
 * The argv after the binary; every flag is verified against `claude --help` and PLAN/12 §1.
 * Isolation: `--tools ""` removes the built-in tools; `--strict-mcp-config` without `--mcp-config` loads no MCP server;
 * `--setting-sources ""` loads no user/project/local settings (so no permissions, plugins, hooks or ~/.claude/CLAUDE.md,
 * verified by asking the model). Still loaded: managed (policy) settings and the `claude` binary's own defaults. With
 * an API key `--bare` also skips hooks, auto-memory and keychain reads.
 */
export const oneshotArgs = (o: { model: string; systemPrompt: string; schema: object; budgetUsd: number; bare: boolean }): string[] => [
  "-p", "--model", o.model, "--output-format", "json", "--json-schema", JSON.stringify(o.schema),
  "--no-session-persistence", "--permission-prompts", "none", "--max-budget-usd", String(o.budgetUsd),
  "--system-prompt", o.systemPrompt, "--tools", "", "--strict-mcp-config", "--setting-sources", "",
  ...(o.bare ? ["--bare"] : []),
];

export const defaultRun: OneshotRun = async (argv, o) => {
  // detached: the child leads its own process group, so a timeout can kill grandchildren that hold the pipes.
  const child = Bun.spawn(argv, { cwd: o.cwd, env: o.env, stdin: new Blob([o.stdin]), stdout: "pipe", stderr: "pipe", detached: true });
  const outP = new Response(child.stdout).text();
  const errP = new Response(child.stderr).text();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => (timer = setTimeout(() => resolve("timeout"), o.timeoutMs)));
  const grace = <T>(p: Promise<T>, fallback: T) => Promise.race([p, Bun.sleep(STREAM_GRACE_MS).then(() => fallback)]);
  try {
    const first = await Promise.race([child.exited, timeout]);
    if (first === "timeout") {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL"); // the group is already gone or not ours; kill the child itself
      }
      await grace(child.exited, null);
      throw new OneshotError(`timed out after ${o.timeoutMs} ms`);
    }
    // A grandchild may still hold a pipe after the child exited: take what arrived within the grace period.
    const [stdout, stderr] = await grace(Promise.all([outP, errP]), ["", ""]);
    return { code: first, stdout, stderr };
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

/** One isolated `claude -p` call that returns the schema-shaped JSON value. Throws `OneshotError`. */
export async function oneshot(inp: OneshotInput): Promise<{ value: unknown; costUsd: number; model: string }> {
  const src = withConnection(inp.env ?? process.env);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(src)) if (v !== undefined) env[k] = v;
  env[ONESHOT_ENV] = "1";
  env[BRAIN_RUN_ENV] = "1";
  const dir = mkdtempSync(join(tmpdir(), "cm-oneshot-")); // no project CLAUDE.md, hooks or .mcp.json load from here
  try {
    const bare = Boolean(src.ANTHROPIC_API_KEY); // presence only; the value is never read out
    const argv = [inp.claudeBin, ...oneshotArgs({ model: inp.model, systemPrompt: inp.systemPrompt, schema: inp.schema, budgetUsd: inp.budgetUsd, bare })];
    let res: RunResult;
    try {
      res = await (inp.run ?? defaultRun)(argv, { cwd: dir, env, stdin: inp.prompt, timeoutMs: inp.timeoutMs ?? DEFAULT_TIMEOUT_MS });
    } catch (err) {
      if (err instanceof OneshotError) throw err;
      throw new OneshotError(`spawn ${inp.claudeBin}: ${(err as Error).message}`.slice(0, ERROR_CHARS));
    }
    let envelope: Record<string, any> | undefined;
    try {
      envelope = JSON.parse(res.stdout);
    } catch {
      envelope = undefined; // not an envelope; reported below with stderr
    }
    const costUsd = Number(envelope?.total_cost_usd) || 0;
    if (res.code !== 0 || !envelope || envelope.is_error) {
      const msg = typeof envelope?.result === "string" && envelope.result ? envelope.result : res.stderr || res.stdout || `exit ${res.code}`;
      throw new OneshotError(`exit ${res.code}: ${msg}`.slice(0, ERROR_CHARS), costUsd);
    }
    const value = envelope.structured_output ?? (typeof envelope.result === "string" ? jsonFromText(envelope.result) : undefined);
    if (value === undefined) throw new OneshotError("no JSON in the model output", costUsd);
    return { value, costUsd, model: inp.model };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
