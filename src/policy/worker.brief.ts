import { closeSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { claudeDir } from "../app.paths.ts";
import { careOf } from "../config/model.care.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import { isManagerAgent } from "../managers/manager.kind.ts";
import type { HookInput, PolicyResult } from "./policy.types.ts";

// PreToolUse on a manager's Agent|Task launch: a haiku or sonnet helper gets no chat and takes words literally, so a
// brief without the basics is refused with the missing lines named. Keeps no state and fails open. Hook fast path:
// every other call returns before the disk is touched.

export const BRIEF_RULE = "worker:brief";
/** A longer brief for one small-model helper is refused unless it says why it is one brief. */
export const BRIEF_WORDS_MAX = 900;
/** Only the head of an agent file is read: the frontmatter is at its top. */
export const AGENT_FILE_BYTES = 8 * 1024;
const AGENT_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** The steward's brief is the owner's order, passed on as it is. */
const UNCHECKED_AGENT = "steward";

/** Markdown that may stand before a label. */
const MARKS = "[ \\t#*>-]*";
/** What may open a label's line: marks, and a number as in "1." or "2)". */
const LEAD = `${MARKS}(?:\\d{1,3}[.)]${MARKS})?`;
/** A label at the start of a line: a colon within 200 characters ("Done when (must pass):"), or alone on its line (a heading). Group 1 is what follows. */
const label = (name: string) => new RegExp(`^${LEAD}(?:${name})(?!\\w)(?:[^:\\n]{0,200}:\\**|\\**[ \\t]*$)(.*)$`, "i");
/** The labels of the brief's shape: a line that is one of these is not the text of the label above it. Strict, so a sentence opening with such a word stays text. */
const ANY_LABEL_RE = new RegExp(`^${LEAD}(?:Task|Goal|Context|Own|Don't touch|Decided|Cases|Wrong if|User's part|Constraints|Done when|Report)\\**[ \\t]*(?::|$)`, "i");
const CASES_RE = label("Cases");
const ARROW_RE = /→|->|=>/g;
/** `<name>: <reason>` on a line of its own, with at least 15 characters of reason. */
const reasonLine = (name: string) => new RegExp(`^${MARKS}${name}\\**[ \\t]*:\\**[ \\t]*\\S.{13,}\\S`, "im");
const SMALL_JOB_RE = reasonLine("Small job");
const WHY_ONE_BRIEF_RE = reasonLine("Why one brief");

/** True when the label is there with something after it, on the same line or the next non-empty one. */
function filled(lines: string[], name: string): boolean {
  const re = label(name);
  return lines.some((line, i) => {
    const rest = re.exec(line)?.[1];
    if (rest === undefined) return false;
    if (rest.trim()) return true;
    // No slice: a brief of thousands of empty labels would copy itself once for each.
    let j = i + 1;
    while (j < lines.length && !lines[j]!.trim()) j++;
    return j < lines.length && !ANY_LABEL_RE.test(lines[j]!);
  });
}

/** True when a `Cases` label is followed, anywhere after it, by at least two arrows. */
function hasCases(lines: string[]): boolean {
  const at = lines.findIndex((l) => CASES_RE.test(l));
  return at >= 0 && (lines.slice(at).join("\n").match(ARROW_RE)?.length ?? 0) >= 2;
}

function missingLines(prompt: string): string[] {
  const lines = prompt.split(/\r?\n/);
  const has: [string, boolean][] = [["Goal", filled(lines, "Goal")], ["Own", filled(lines, "Own")], ["Cases", hasCases(lines)], ["Done when", filled(lines, "Done when")]];
  return has.filter(([, present]) => !present).map(([name]) => name);
}

/** The head of a file, or null when there is no such file. */
function head(path: string): string | null {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw err;
  }
  try {
    const buf = Buffer.alloc(AGENT_FILE_BYTES);
    return buf.toString("utf8", 0, readSync(fd, buf, 0, AGENT_FILE_BYTES, 0));
  } finally {
    closeSync(fd);
  }
}

/** The frontmatter of the agent file the launch will use (the project's wins over the user's), or null. */
function frontmatter(name: string, cwd: unknown): string | null {
  const dirs = [...(typeof cwd === "string" && cwd ? [join(cwd, ".claude")] : []), claudeDir()];
  for (const dir of dirs) {
    const text = head(join(dir, "agents", `${name}.md`));
    if (text !== null) return /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*\r?$/m.exec(text)?.[1] ?? null;
  }
  return null;
}

/** The value of a frontmatter key, with the items of a block list under it; undefined when the key is absent. */
function field(front: string, key: string): string | undefined {
  const m = new RegExp(`^${key}:(.*)((?:\\n[ \\t]*-.*)*)`, "m").exec(front);
  return m ? `${m[1]}${m[2]}`.trim() : undefined;
}

function editsFiles(front: string): boolean {
  const tools = field(front, "tools");
  if (tools !== undefined) return /\b(Edit|Write)\b/.test(tools);
  const denied = field(front, "disallowedTools") ?? "";
  return !(/\bEdit\b/.test(denied) && /\bWrite\b/.test(denied));
}

/** The denial for a manager's launch of a haiku or sonnet helper whose brief lacks the basics or is too long; else null. */
export function briefResult(input: HookInput, env: Record<string, string | undefined>): PolicyResult | null {
  if (input.tool_name !== "Agent" && input.tool_name !== "Task") return null;
  if (input.agent_id !== undefined && input.agent_id !== null) return null;
  if (!env[HOST_SESSION_ENV] && !isManagerAgent(typeof input.agent_type === "string" ? input.agent_type : null)) return null;
  const ti = (input.tool_input ?? {}) as { model?: unknown; subagent_type?: unknown; prompt?: unknown };
  const { subagent_type: name, prompt } = ti;
  if (typeof name !== "string" || !AGENT_NAME_RE.test(name) || name === UNCHECKED_AGENT || typeof prompt !== "string") return null;
  let front: string | null;
  try {
    front = frontmatter(name, input.cwd);
  } catch (err) {
    // Fail open: a file we cannot read must never block a launch.
    process.stderr.write(`claude-manager hook: brief check allowed the launch, agent file of ${name} unreadable (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})\n`);
    return null;
  }
  if (front === null || !editsFiles(front)) return null;
  const model = typeof ti.model === "string" && ti.model ? ti.model : field(front, "model") || "inherit";
  if (careOf(model) === "none" || SMALL_JOB_RE.test(prompt)) return null;
  const family = /\b(haiku|sonnet)\b/i.exec(model)?.[1]?.toLowerCase() ?? "smaller";
  const deny = (reason: string): PolicyResult => ({ decision: "deny", row: "unknown", cap: null, rule: BRIEF_RULE, reason });
  const missing = missingLines(prompt);
  if (missing.length) {
    return deny(`claude-manager: this brief is too thin for a ${family} helper. It takes words literally and sees nothing of this chat. Missing: ${missing.join(", ")}. Start each label on its own line; Cases needs at least two lines with "→" (situation → expected result). A one-line job: add "Small job: <why, 15 characters or more>".`);
  }
  const words = prompt.trim().split(/\s+/).length;
  if (words <= BRIEF_WORDS_MAX || WHY_ONE_BRIEF_RE.test(prompt)) return null;
  return deny(`claude-manager: ${words} words is too much for one ${family} helper; briefs this long came back wrong most of the time. Split it into one result per brief, move background to a file and name it, or add "Why one brief: <reason, 15 characters or more>".`);
}
