import { spawnEnv } from "./connections.spawn.ts";
import { ownGroup, signalGroup } from "../machine/process.group.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AT_SIGNS } from "../nodes/nodes.text.ts";
import { appendWork, type WorkEvent } from "../work/work.log.ts";
import { classify } from "./connection.check.ts";
import { BRAIN_RUN_ENV } from "./run.env.ts";

const ERROR_CHARS = 300;
const DEFAULT_TIMEOUT_MS = 120_000;
/** After a timeout kill, how long to wait for the child and its streams before giving up on them. */
export const STREAM_GRACE_MS = 1500;
/** Generic marker for any isolated one-shot run. */
export const ONESHOT_ENV = "CLAUDE_MANAGER_ONESHOT";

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
  /** Aborting kills the run's process group (the host is stopping). */
  signal?: AbortSignal;
}
export type OneshotRun = (argv: string[], opts: RunOptions) => Promise<RunResult>;

/** What a background AI call is for; the Activity page words each one (work.row.tsx). */
export type AiPurpose =
  | "memory_update" | "memory_tidy" | "recording_summary" | "contact_reply" | "side_question" | "away_summary" | "voice_summary" | "connection_check" | "vision_check"
  | "scheduled_ask" | "schedule_read" | "voice_command" | "press_check" | "order_check" | "desktop_job" | "answer_at_once";
/** Why a call failed, as a category only: the error text can quote the prompt or the answer. */
export type AiWhy = "timeout" | "limit" | "signin" | "bad_answer" | "other";

export function whyOf(detail: string): AiWhy {
  const cls = classify(detail);
  if (cls === "auth") return "signin";
  if (cls === "rate_limit" || cls === "billing") return "limit";
  return cls === "timeout" ? "timeout" : "other";
}

/**
 * Puts one background AI call on the work log: a start line now, the end line when the returned function is called
 * (`why` null = it worked). A log that can't be written is reported and never fails the call.
 */
export function logAiCall(purpose: AiPurpose, model: string, timeoutMs: number): (end: { why: AiWhy | null; costUsd: number | null; model?: string }) => void {
  const id = crypto.randomUUID();
  const started = Date.now();
  const write = (event: Partial<Extract<WorkEvent, { kind?: "model" }>> & { until?: string }) => {
    try {
      appendWork({ id, kind: "model", at: new Date().toISOString(), ...event } as WorkEvent);
    } catch (err) {
      console.error((err as Error).message);
    }
  };
  write({ purpose, model, state: "running", costUsd: null, until: new Date(started + timeoutMs + 2 * STREAM_GRACE_MS).toISOString() });
  return ({ why, costUsd, model: used }) =>
    write({ state: why ? "failed" : "ok", ms: Date.now() - started, costUsd, ...(why ? { why } : {}), ...(used ? { model: used } : {}) });
}

export interface OneshotInput {
  purpose: AiPurpose;
  /** Sent on stdin, sealed (`sealPrompt`): outside text in it can attach no file and run no command. */
  prompt: string;
  systemPrompt: string;
  schema: object;
  model: string;
  budgetUsd: number;
  timeoutMs?: number;
  /** The only built-in tools of this run, allowed without asking. Unset: no tool at all. */
  tools?: readonly ("WebSearch" | "WebFetch")[];
  claudeBin: string;
  /** Replaces the process spawn; tests only. */
  run?: OneshotRun;
  /** Environment the child inherits and where the API key is looked up; defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  /** Aborted: no run starts, and a running one is killed with its process group. */
  signal?: AbortSignal;
}

/**
 * The argv after the binary; every flag is verified against `claude --help` and PLAN/12 §1.
 * Isolation: `--tools ""` removes the built-in tools (with `tools` only those exist, and `--allowedTools` lets them run,
 * since `--permission-prompts none` denies what would ask); `--strict-mcp-config` without `--mcp-config` loads no MCP server;
 * `--setting-sources ""` loads no user/project/local settings (so no permissions, plugins, hooks or ~/.claude/CLAUDE.md,
 * verified by asking the model). Still loaded: managed (policy) settings and the `claude` binary's own defaults. With
 * an API key `--bare` also skips hooks, auto-memory and keychain reads.
 */
export const oneshotArgs = (o: { model: string; systemPrompt: string; schema: object; budgetUsd: number; bare: boolean; tools?: OneshotInput["tools"] }): string[] => [
  "-p", "--model", o.model, "--output-format", "json", "--json-schema", JSON.stringify(o.schema),
  "--max-budget-usd", String(o.budgetUsd), ...isolationArgs(o),
];

/** The isolation flags described above, for every `claude -p` that must stay apart from the user's setup. */
export const isolationArgs = (o: { systemPrompt: string; bare: boolean; tools?: OneshotInput["tools"] }): string[] => {
  const tools = o.tools?.join(",") ?? "";
  return [
    "--no-session-persistence", "--permission-prompts", "none",
    "--system-prompt", o.systemPrompt, "--tools", tools, ...(tools ? ["--allowedTools", tools] : []),
    "--strict-mcp-config", "--setting-sources", "",
    ...(o.bare ? ["--bare"] : []),
  ];
};

export const CANCELLED_CAUSE = "cancelled: the host is stopping";

export const defaultRun: OneshotRun = async (argv, o) => {
  if (o.signal?.aborted) throw new OneshotError(CANCELLED_CAUSE);
  // Its own process group, so a timeout or a cancel can kill grandchildren that hold the pipes.
  const child = Bun.spawn(argv, { cwd: o.cwd, env: o.env, stdin: new Blob([o.stdin]), stdout: "pipe", stderr: "pipe", ...ownGroup() });
  const outP = new Response(child.stdout).text();
  const errP = new Response(child.stderr).text();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => (timer = setTimeout(() => resolve("timeout"), o.timeoutMs)));
  let onAbort = () => {};
  const cancelled = new Promise<"cancelled">((resolve) => (onAbort = () => resolve("cancelled")));
  o.signal?.addEventListener("abort", onAbort, { once: true });
  const grace = <T>(p: Promise<T>, fallback: T) => Promise.race([p, Bun.sleep(STREAM_GRACE_MS).then(() => fallback)]);
  try {
    const first = await Promise.race([child.exited, timeout, cancelled]);
    if (first === "timeout" || first === "cancelled") {
      signalGroup(child.pid, "SIGKILL"); // falls back to the child itself when the group is gone
      await grace(child.exited, null);
      throw new OneshotError(first === "timeout" ? `timed out after ${o.timeoutMs} ms` : CANCELLED_CAUSE);
    }
    // A grandchild may still hold a pipe after the child exited: take what arrived within the grace period.
    const [stdout, stderr] = await grace(Promise.all([outP, errP]), ["", ""]);
    return { code: first, stdout, stderr };
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener("abort", onAbort);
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

/** Claude Code's own switch: no `@` mention in a prompt is turned into a file's content. */
const NO_ATTACHMENTS_ENV = "CLAUDE_CODE_DISABLE_ATTACHMENTS";
/** The JSON escape codes of the signs in `AT_SIGNS`. */
const AT_CODES = "0040|ff20|fe6b";
/** Stands for the backslash of such an escape that the text already held (code, say), so `readable` leaves it one. */
const OWN_BACKSLASH = "⧵";
const OWN_ESCAPE = new RegExp(`\\\\(?=u(?:${AT_CODES}))`, "g");
const SENT_ESCAPE = new RegExp(`\\\\u(${AT_CODES})|${OWN_BACKSLASH}(?=u(?:${AT_CODES}))`, "g");
const escapeOf = (sign: string): string => `\\u${sign.charCodeAt(0).toString(16).padStart(4, "0")}`;

/**
 * The prompt as it is sent. Callers put outside text in it, and `claude -p` acts on some of it even with `--tools ""` (2.1.345): it
 * attaches the file or folder an `@/path` names and runs a leading `/command`. So no at sign is sent (each goes as its JSON escape,
 * which `readable` undoes in the answer), and the first line is never a command.
 */
export function sealPrompt(prompt: string): string {
  const text = prompt.replace(OWN_ESCAPE, OWN_BACKSLASH).replace(AT_SIGNS, escapeOf);
  return /^[\s\p{Cf}]*[/!#]/u.test(text) ? `Input:\n${text}` : text;
}

/** The answer with what a model copied from the prompt turned back. */
function readable(v: unknown): unknown {
  if (typeof v === "string") return v.replace(SENT_ESCAPE, (_m, code?: string) => (code ? String.fromCharCode(parseInt(code, 16)) : "\\"));
  if (Array.isArray(v)) return v.map(readable);
  return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, readable(x)])) : v;
}

/** One isolated `claude -p` call that returns the schema-shaped JSON value. Throws `OneshotError`. */
export async function oneshot(inp: OneshotInput): Promise<{ value: unknown; costUsd: number; model: string }> {
  const src = spawnEnv(inp.env ?? process.env);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(src)) if (v !== undefined) env[k] = v;
  env[ONESHOT_ENV] = "1";
  env[BRAIN_RUN_ENV] = "1";
  env[NO_ATTACHMENTS_ENV] = "1"; // a second lock: `sealPrompt` alone already leaves nothing to attach
  const dir = mkdtempSync(join(tmpdir(), "cm-oneshot-")); // no project CLAUDE.md, hooks or .mcp.json load from here
  const timeoutMs = inp.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const ended = logAiCall(inp.purpose, inp.model, timeoutMs);
  let why: AiWhy | null = "other";
  let spent: number | null = null; // unknown until the run reports it
  try {
    const bare = Boolean(src.ANTHROPIC_API_KEY); // presence only; the value is never read out
    const argv = [inp.claudeBin, ...oneshotArgs({ model: inp.model, systemPrompt: inp.systemPrompt, schema: inp.schema, budgetUsd: inp.budgetUsd, bare, tools: inp.tools })];
    let res: RunResult;
    try {
      res = await (inp.run ?? defaultRun)(argv, { cwd: dir, env, stdin: sealPrompt(inp.prompt), timeoutMs, signal: inp.signal });
    } catch (err) {
      why = whyOf(err instanceof OneshotError ? err.cause : (err as Error).message);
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
    if (typeof envelope?.total_cost_usd === "number") spent = envelope.total_cost_usd;
    if (res.code !== 0 || !envelope || envelope.is_error) {
      const msg = typeof envelope?.result === "string" && envelope.result ? envelope.result : res.stderr || res.stdout || `exit ${res.code}`;
      why = res.code === 0 && !envelope ? "bad_answer" : whyOf(msg);
      throw new OneshotError(`exit ${res.code}: ${msg}`.slice(0, ERROR_CHARS), costUsd);
    }
    const value = envelope.structured_output ?? (typeof envelope.result === "string" ? jsonFromText(envelope.result) : undefined);
    if (value === undefined) {
      why = "bad_answer";
      throw new OneshotError("no JSON in the model output", costUsd);
    }
    why = null;
    return { value: readable(value), costUsd, model: inp.model };
  } finally {
    ended({ why, costUsd: spent });
    rmSync(dir, { recursive: true, force: true });
  }
}
