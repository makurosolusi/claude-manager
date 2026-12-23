import { summarizeInput } from "@/lib/approval.summary.ts";
import type { ToolCall } from "@/lib/managers.model.ts";
import { toolSentence } from "@/lib/workspace.model.ts";
import { taskText } from "@/lib/workspace.team.ts";

/** One call as a single line: what it did, whether to set it in monospace, and a change count for edits. */
export interface ToolLine { text: string; mono: boolean; title?: string; added?: number; removed?: number }

/** A group header: the sentence, how many calls failed or run, and the span in ms (null when a start time is missing). */
export interface GroupSummary { text: string; failed: number; running: number; ms: number | null }

const inputOf = (t: ToolCall): Record<string, unknown> => (t.input && typeof t.input === "object" ? (t.input as Record<string, unknown>) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const firstLine = (s: string): string => s.trim().split("\n")[0] ?? "";
const countLines = (s: string): number => (s ? s.split("\n").length : 0);
const MCP = /^mcp__(.+?)__(.+)$/;

/** A path by its last two segments ("lib/x.ts"); only the last one while privacy mode (hidePaths) is on. */
function shortPath(p: string, hidePaths?: boolean): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts.slice(hidePaths === true ? -1 : -2).join("/") || p;
}

const brainText = (i: Record<string, unknown>) => firstLine(str(i.text) || str(i.content) || str(i.note) || str(i.body) || str(i.title));

function mcpLine(t: ToolCall, i: Record<string, unknown>): ToolLine {
  const [, server = "", tool = t.name] = MCP.exec(t.name) ?? [];
  if (tool === "brain_add") return { text: `Saved a brain note: ${brainText(i)}`.replace(/: $/, ""), mono: false };
  if (/^brain_(search|list|get|read|show)/.test(tool)) return { text: "Looked up brain notes", mono: false };
  if (tool.startsWith("brain_")) return { text: "Edited a brain note", mono: false };
  return { text: [`${tool} (${server})`, summarizeInput(i)].filter(Boolean).join(" "), mono: false };
}

/** Leading past-tense verb of a label and its failure form, so a failed step never reads as a success. */
const FAILED_VERBS: readonly [RegExp, string][] = [
  [/^Saved /, "Couldn't save "], [/^Sent /, "Couldn't send "], [/^Added /, "Couldn't add "], [/^Created /, "Couldn't create "],
  [/^Opened /, "Couldn't open "], [/^Closed /, "Couldn't close "], [/^Granted /, "Couldn't grant "], [/^Edited /, "Couldn't edit "],
  [/^Wrote /, "Couldn't write "], [/^Read /, "Couldn't read "], [/^Fetched /, "Couldn't fetch "], [/^Searched /, "Couldn't search "],
  [/^Looked up /, "Couldn't look up "], [/^Found /, "Couldn't find "], [/^Updated /, "Couldn't update "], [/^Stopped /, "Couldn't stop "],
];

/** The failure title of a label ("Saved a note" becomes "Couldn't save a note"); any other past-tense label gets "Failed: <label>". */
export function failedText(text: string): string {
  for (const [re, to] of FAILED_VERBS) if (re.test(text)) return text.replace(re, to);
  return /^[A-Z][a-z]+ed\b/.test(text) ? `Failed: ${text}` : text;
}

/** Claude Code's and the host's own wording for why a call ended; read only at the start of a line, so a command's output is not mistaken for it. */
const NOTE_REASONS: readonly [RegExp, string][] = [
  [/^(Error: )?PreToolUse:\S+ hook error/, "refused by the protection"],
  [/^(Command timed out|MCP error -32001)/m, "timed out"],
  [/^(\[Request interrupted by user|Command was (aborted|interrupted|stopped))/m, "stopped"],
];

/** Why a call that did not stop the work ended in an error, from what is known; it never says the problem was dealt with. */
export function noteReason(t: Pick<ToolCall, "name" | "preview">): string {
  const out = t.preview ?? "";
  const known = NOTE_REASONS.find(([re]) => re.test(out))?.[1];
  if (known) return known;
  const code = /^Exit code (\d+)/.exec(out)?.[1];
  if (code) return `ended with code ${code}`;
  return t.name === "Read" && /does not exist|ENOENT|no such file/i.test(out) ? "not found" : "did not finish cleanly";
}

/** The one-line description of a call:the command itself, or a human summary ("Read src/x.ts", "Edited a.ts +12 −3"); a failed call gets a failure title. */
export function toolLine(t: ToolCall, hidePaths?: boolean): ToolLine {
  const line = successLine(t, hidePaths);
  return t.status === "error" && !line.mono ? { ...line, text: failedText(line.text) } : line;
}

function successLine(t: ToolCall, hidePaths?: boolean): ToolLine {
  const i = inputOf(t);
  const file = str(i.file_path) || str(i.path) || str(i.notebook_path);
  const at = (verb: string) => ({ text: `${verb} ${shortPath(file, hidePaths)}`, ...(hidePaths === true ? {} : { title: file }) });
  switch (t.name) {
    case "Bash": {
      const command = firstLine(str(i.command));
      const description = str(i.description);
      return { text: hidePaths === true ? taskText(command, true) : command, mono: true, ...(description ? { title: description } : {}) };
    }
    case "BashOutput": return { text: "Read shell output", mono: false };
    case "KillShell": return { text: "Stopped a shell", mono: false };
    case "Read": {
      const from = typeof i.offset === "number" ? i.offset : null;
      const lines = typeof i.limit === "number" ? i.limit : null;
      const range = from !== null && lines !== null ? ` lines ${from}–${from + lines - 1}` : from !== null ? ` from line ${from}` : "";
      const l = at("Read");
      return { ...l, text: `${l.text}${range}`, mono: false };
    }
    case "Grep": {
      const where = str(i.path) || str(i.glob);
      const n = t.status === "done" ? /^Found (\d+) files?/.exec(t.preview ?? "")?.[1] : undefined;
      const tail = n ? ` in ${n} ${n === "1" ? "file" : "files"}` : where ? ` in ${shortPath(where, hidePaths)}` : "";
      return { text: `Searched for "${str(i.pattern)}"${tail}`, mono: false };
    }
    case "Glob": {
      const n = t.status === "done" && t.preview ? t.preview.trim().split("\n").length : 0;
      return { text: `Found ${n ? `${n} ` : ""}files matching ${str(i.pattern)}`, mono: false };
    }
    case "Edit": return { ...at("Edited"), mono: false, added: countLines(str(i.new_string)), removed: countLines(str(i.old_string)) };
    case "MultiEdit": {
      const edits = (Array.isArray(i.edits) ? i.edits : []) as Record<string, unknown>[];
      const sum = (k: string) => edits.reduce((n, e) => n + countLines(str(e[k])), 0);
      return { ...at("Edited"), mono: false, added: sum("new_string"), removed: sum("old_string") };
    }
    case "Write": return { ...at("Wrote"), mono: false, added: countLines(str(i.content)) };
    case "WebFetch": {
      const url = str(i.url);
      return { text: `Fetched ${URL.canParse(url) ? new URL(url).host : url}`, mono: false, title: url };
    }
    case "WebSearch": return { text: `Searched the web for "${str(i.query)}"`, mono: false };
    case "TodoWrite": {
      const n = Array.isArray(i.todos) ? i.todos.length : 0;
      return { text: `Updated the to-do list (${n} ${n === 1 ? "item" : "items"})`, mono: false };
    }
    default: {
      if (MCP.test(t.name)) return mcpLine(t, i);
      return { text: [t.name, summarizeInput(i)].filter(Boolean).join(" "), mono: false };
    }
  }
}

/** The header of a group: "Ran 4 commands, used brain_add", the failed and running counts, and the time from first start to last end. */
export function groupSummary(tools: readonly ToolCall[], now: number = Date.now()): GroupSummary {
  const starts = tools.flatMap((t) => (t.startedAt === undefined ? [] : [t.startedAt]));
  const ms = tools.length > 0 && starts.length === tools.length ? Math.max(...tools.map((t) => t.endedAt ?? now)) - Math.min(...starts) : null;
  return {
    text: toolSentence(tools),
    failed: tools.filter((t) => t.status === "error").length,
    running: tools.filter((t) => t.status === "running").length,
    ms,
  };
}

/** The quiet line of a folded group: "1 work step", "3 work steps". */
export const workStepsLabel = (n: number): string => `${n} work ${n === 1 ? "step" : "steps"}`;

/** How long one call took, in ms; null while it runs or when the host sent no times. */
export const toolMs = (t: ToolCall): number | null => (t.startedAt !== undefined && t.endedAt !== undefined ? Math.max(0, t.endedAt - t.startedAt) : null);

/** The changed text of an Edit, MultiEdit or Write as diff lines ("-old", "+new"); null for other tools. */
export function diffOf(t: ToolCall): string | null {
  const i = inputOf(t);
  const side = (prefix: string, s: string) => (s ? s.split("\n").map((l) => `${prefix}${l}`) : []);
  if (t.name === "Edit") return [...side("-", str(i.old_string)), ...side("+", str(i.new_string))].join("\n");
  if (t.name === "MultiEdit") return ((Array.isArray(i.edits) ? i.edits : []) as Record<string, unknown>[]).flatMap((e) => [...side("-", str(e.old_string)), ...side("+", str(e.new_string))]).join("\n");
  if (t.name === "Write") return side("+", str(i.content)).join("\n");
  return null;
}

/** What a row's Copy puts on the clipboard: the whole Bash command, the diff of an edit, else the JSON input; never shortened or masked. */
export function copyOf(t: ToolCall): string {
  const i = inputOf(t);
  if (t.name === "Bash" && typeof i.command === "string") return i.command;
  return diffOf(t) ?? JSON.stringify(t.input, null, 2) ?? "";
}
