import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { beatDir, beatKey, validBeatId, writeBeatFile } from "./heartbeat.ts";
import type { HookInput, PolicyResult } from "./policy.types.ts";
import { baseName, type Call, shellCalls } from "./policy.shell.ts";

// A helper stops growing: every call reads its whole chat again. Past WARN_TOKENS it is told once to finish its point;
// past STOP_TOKENS only saving the work, a named test run and the report go through. Hook fast path: one read of its own
// transcript's tail.

type Env = Record<string, string | undefined>;

export const WARN_TOKENS = 150_000;
export const STOP_TOKENS = 250_000;
export const SIZE_NOTE = "Your chat is getting long. Finish the point you are on, test it and commit it, then report; list what is left as open. Start no new point.";
export const SIZE_REASON = "Commit what is done and report the rest as open";
export const SIZE_RULE = "worker:size";
/** How much of a transcript's end is read to find the newest usage; one large tool result must still fit. */
const TAIL_BYTES = 512 * 1024;
/** Tools that carry the report to the manager. */
const REPORT_TOOLS: ReadonlySet<unknown> = new Set(["SendMessage", "StructuredOutput"]);
/** `add` is how a new file gets into a commit. */
const GIT_SAVES: ReadonlySet<unknown> = new Set(["add", "commit", "status", "diff"]);
/** git options before the subcommand that take a separate value. */
const GIT_VALUE_OPTIONS: ReadonlySet<string> = new Set(["-C", "-c"]);
/** A test run that says what it runs: a file or filter, or only what changed. */
const TEST_RUN_RE = /^(?:(?:bun|npm|pnpm|yarn)(?: run)? test|claude-manager test|vitest run|jest|playwright test|pytest|go test|cargo test)((?: .*)?)$/;

function tailOf(path: string): string {
  const fd = openSync(path, "r");
  try {
    const { size } = fstatSync(fd);
    const buf = Buffer.alloc(Math.min(size, TAIL_BYTES));
    readSync(fd, buf, 0, buf.length, size - buf.length);
    return buf.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** Tokens in a helper's context, from the newest usage in `<session>/subagents/agent-<id>.jsonl`; null when not a helper or not known. */
export function helperTokens(input: HookInput & { transcript_path?: unknown }): number | null {
  const { agent_id: id, transcript_path: main } = input;
  if (!validBeatId(id) || typeof main !== "string" || !main.endsWith(".jsonl")) return null;
  const path = join(main.slice(0, -".jsonl".length), "subagents", `agent-${id}.jsonl`);
  if (!existsSync(path)) return null;
  const lines = tailOf(path).split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i]!.includes('"usage"')) continue;
    let j: { type?: unknown; message?: { usage?: Record<string, unknown> } };
    try {
      j = JSON.parse(lines[i]!);
    } catch {
      continue; // the cut first line of the tail, or a line still being written
    }
    const u = j.message?.usage;
    if (j.type !== "assistant" || !u) continue;
    return Number(u.input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0) + Number(u.cache_read_input_tokens ?? 0);
  }
  return null;
}

/** Saving the work or testing it, or a step that only moves there or trims the output. */
function saves(call: Call): boolean {
  const [first = "", ...args] = call.argv;
  const name = baseName(first);
  if (name === "cd") return true;
  if (name === "head" || name === "tail") return args.every((a) => /^(?:-\w+|\d+)$/.test(a));
  if (name === "cat") return args.length === 0; // the heredoc of a commit message
  if (name === "git") {
    let i = 0;
    while (args[i]?.startsWith("-")) i += GIT_VALUE_OPTIONS.has(args[i]!) ? 2 : 1;
    return GIT_SAVES.has(args[i]);
  }
  const rest = TEST_RUN_RE.exec([name, ...args].join(" "))?.[1];
  return rest !== undefined && rest.split(" ").some((a) => a === "--changed" || (a !== "" && !a.startsWith("-")));
}

function allowed(input: HookInput): boolean {
  if (REPORT_TOOLS.has(input.tool_name)) return true;
  const command = (input.tool_input as { command?: unknown } | null | undefined)?.command;
  if (input.tool_name !== "Bash" || typeof command !== "string") return false;
  const calls = shellCalls(command);
  return calls.length > 0 && calls.every(saves);
}

/** The refusal for a helper past the hard limit, or null. */
export function sizeResult(input: HookInput, tokens: number | null): PolicyResult | null {
  if (tokens === null || tokens <= STOP_TOKENS || allowed(input)) return null;
  return { decision: "deny", row: "unknown", cap: null, rule: SIZE_RULE, reason: SIZE_REASON };
}

/** The one-time word to a helper past the first limit; null before it, or when it was told. */
export function sizeNote(input: HookInput, env: Env, tokens: number | null): string | null {
  const key = beatKey(input, env);
  if (tokens === null || tokens <= WARN_TOKENS || !key || !validBeatId(input.agent_id)) return null;
  const told = `_size-${input.agent_id}`;
  if (existsSync(join(beatDir(key), told))) return null;
  writeBeatFile(key, told, "");
  return SIZE_NOTE;
}
