import { basename } from "node:path";
import { CliError } from "../cli.error.ts";
import { titleText } from "../control/message.mark.ts";
import type { ManagerRecord } from "./manager.record.ts";
import { projectRootOf } from "./pins.ts";

// Short session names for the claude sessions claude-manager starts (`claude --name`, SessionStart `sessionTitle`):
// shown in Claude Code's prompt box, /resume picker and terminal title instead of a long auto-title. Pure, except `recordSessionName` (finds the project root).

/** Env var set on every chat and terminal child: the SessionStart hook names a still-unnamed session (a resume) with it. */
export const SESSION_NAME_ENV = "CLAUDE_MANAGER_SESSION_NAME";
/** Longest name claude-manager sets; longer ones end in "…". */
export const SESSION_NAME_MAX = 48;

const FORK_SUFFIX = " (fork)";
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;
const CONTROLS_RE = /[\u0000-\u001f\u007f-\u009f]/g;
const WORKTREE_RE = /[\\/]\.claude[\\/]worktrees[\\/]([^\\/]+)[\\/]*$/;

const oneLine = (s: string) => s.replace(CONTROLS_RE, " ").replace(/\s+/g, " ").trim();

function clamp(s: string, max: number): string {
  const chars = Array.from(s); // code points, so an emoji is never split in half
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : s;
}

/** The project part of a name: the root folder's name; a Claude Code worktree (`<repo>/.claude/worktrees/<name>`) is "<repo> <name>". */
export function projectLabel(root: string): string {
  const wt = WORKTREE_RE.exec(root);
  if (wt) return `${basename(root.slice(0, wt.index))} ${wt[1]}`;
  return basename(root.replace(/[\\/]+$/, "")) || root;
}

/**
 * "<role> <project>", plus ": <topic>" when one is known (cleaned like a dashboard title: a command's mark dropped, first
 * line only), plus " (fork)" for a fork; one line, at most SESSION_NAME_MAX characters, never starting with "-".
 */
export function sessionName(o: { role: string; project: string; topic?: string | null; fork?: boolean }): string {
  const head = oneLine(`${o.role} ${o.project}`).replace(/^[-\s]+/, "");
  const topic = o.topic ? oneLine(titleText(o.topic).trim().split("\n")[0] ?? "") : "";
  const base = topic ? `${head}: ${topic}` : head;
  return o.fork ? `${clamp(base, SESSION_NAME_MAX - FORK_SUFFIX.length)}${FORK_SUFFIX}` : clamp(base, SESSION_NAME_MAX);
}

/** Whether `v` is safe as a `--name` value or a hook `sessionTitle`: 1-48 characters, no control characters, no leading "-". */
export const validSessionName = (v: string): boolean =>
  v.trim().length > 0 && Array.from(v).length <= SESSION_NAME_MAX && !v.startsWith("-") && !CONTROL_RE.test(v);

/** Throws a CliError (400) unless `v` is a valid session name. */
export function checkSessionName(v: string): void {
  if (!validSessionName(v)) throw new CliError(`invalid session name ${JSON.stringify(v)}: 1-${SESSION_NAME_MAX} characters, no control characters, not starting with -`, 1, "invalid");
}

/** A host chat's or terminal's name: its agent as the role, its project root, and the owner's display name as the topic. */
export const recordSessionName = (rec: Pick<ManagerRecord, "agent" | "cwd" | "name">, fork = false): string =>
  sessionName({ role: rec.agent, project: projectLabel(projectRootOf(rec.cwd)), topic: rec.name, fork });

// A generated name starts with a host role (`claude`, `manager`, `<division>-manager`) and the project. The transcript keeps
// no marker of who set a title, so an owner's /rename of that same shape counts as generated (shown as Claude's title instead).
const GENERATED_RE = /^(claude|manager|[A-Za-z0-9_.]+-manager) [^\s:]+/;

/** Whether a transcript `custom-title` looks like one claude-manager generated, rather than the owner's /rename. */
export const isGeneratedSessionName = (title: string): boolean => GENERATED_RE.test(title);
