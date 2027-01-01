import { words } from "../../lang/lang.ts";
import { summarizeInput } from "@/lib/approval.summary.ts";
import { fmtInt } from "@/lib/format.ts";
import type { ToolCall } from "@/lib/managers.model.ts";
import { stripTaskId } from "@/lib/task.title.ts";
import { knownTool, type Said } from "@/lib/tool.kinds.ts";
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

/** The words of a tool that has none of its own above; a subject from its input is added when it has one. */
function saidLine(said: Said, i: Record<string, unknown>, hidePaths: boolean | undefined): ToolLine {
  const say = SAY();
  const part = (v: unknown) => taskText(firstLine(str(v)), hidePaths);
  const subject = said === "taskAdded" ? part(i.subject) : said === "messageSent" ? part(i.summary) : "";
  const skill = said === "skillUsed" ? part(i.skill) : "";
  const key = said === "taskUpdated" && i.status === "completed" ? "taskFinished" : said;
  const text = skill ? say.skillNamed(skill) : say.said[key];
  return { text: subject ? `${text}: ${subject}` : text, mono: false };
}

/** A path by its last two segments ("lib/x.ts"); only the last one while privacy mode (hidePaths) is on. */
function shortPath(p: string, hidePaths?: boolean): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts.slice(hidePaths === true ? -1 : -2).join("/") || p;
}

const brainText = (i: Record<string, unknown>) => firstLine(str(i.text) || str(i.content) || str(i.note) || str(i.body) || str(i.title));

function mcpLine(t: ToolCall, i: Record<string, unknown>): ToolLine {
  const [, server = "", tool = t.name] = MCP.exec(t.name) ?? [];
  if (tool === "brain_add") return { text: SAY().savedBrain(brainText(i)), mono: false };
  if (/^brain_(search|list|get|read|show|recall)/.test(tool)) return { text: SAY().lookedBrain, mono: false };
  if (tool.startsWith("brain_")) return { text: SAY().editedBrain, mono: false };
  return { text: [`${tool} (${server})`, summarizeInput(i)].filter(Boolean).join(" "), mono: false };
}

/** The first words of the Indonesian labels below: each gets "Gagal" in front. */
const ID_VERB_RE = /^(Menyimpan|Mencari|Menemukan|Mengedit|Menulis|Membaca|Mengambil|Memperbarui|Menghentikan|Bertanya|Menunjukkan|Menambah|Menyelesaikan|Melihat|Mengirim|Memakai|Berbicara|Mengurus|Merapikan|Mencatat|Memeriksa|Mengubah|Meminta|Pindah|Menyerahkan)\b/;

const SAY = words(
  {
    failed: (text: string): string => {
      // Leading past-tense verb of a label and its failure form, so a failed step never reads as a success.
      const verbs: readonly [RegExp, string][] = [
        [/^Saved /, "Couldn't save "], [/^Sent /, "Couldn't send "], [/^Added /, "Couldn't add "], [/^Created /, "Couldn't create "],
        [/^Opened /, "Couldn't open "], [/^Closed /, "Couldn't close "], [/^Granted /, "Couldn't grant "], [/^Edited /, "Couldn't edit "],
        [/^Wrote /, "Couldn't write "], [/^Read /, "Couldn't read "], [/^Fetched /, "Couldn't fetch "], [/^Searched /, "Couldn't search "],
        [/^Looked /, "Couldn't look "], [/^Finished /, "Couldn't finish "], [/^Used /, "Couldn't use "], [/^Talked /, "Couldn't talk "],
        [/^Handled /, "Couldn't handle "], [/^Sorted /, "Couldn't sort "], [/^Filed /, "Couldn't file "], [/^Spoke$/, "Couldn't speak"],
        [/^Showed /, "Couldn't show "], [/^Changed /, "Couldn't change "], [/^Found /, "Couldn't find "], [/^Updated /, "Couldn't update "], [/^Stopped /, "Couldn't stop "],
        [/^Asked /, "Couldn't ask "], [/^Switched /, "Couldn't switch "], [/^Handed /, "Couldn't hand "],
      ];
      for (const [re, to] of verbs) if (re.test(text)) return text.replace(re, to);
      return /^[A-Z][a-z]+ed\b/.test(text) ? `Failed: ${text}` : text;
    },
    savedBrain: (note: string) => (note ? `Saved a brain note: ${note}` : "Saved a brain note"),
    lookedBrain: "Looked up brain notes", editedBrain: "Edited a brain note",
    refused: "refused by the protection", timedOut: "timed out", stopped: "stopped", code: (n: string) => `ended with code ${n}`, notFound: "not found", unclean: "did not finish cleanly",
    shellRead: "Read shell output", shellStopped: "Stopped a shell",
    read: (path: string) => `Read ${path}`, edited: (path: string) => `Edited ${path}`, wrote: (path: string) => `Wrote ${path}`,
    lines: (from: number, to: number) => ` lines ${from}–${to}`, fromLine: (from: number) => ` from line ${from}`,
    searched: (pattern: string, tail: string) => `Searched for "${pattern}"${tail}`, inFiles: (n: string) => ` in ${n} ${n === "1" ? "file" : "files"}`, inPath: (where: string) => ` in ${where}`,
    found: (n: number, pattern: string) => `Found ${n ? `${n} ` : ""}files matching ${pattern}`,
    fetched: (host: string) => `Fetched ${host}`, searchedWeb: (query: string) => `Searched the web for "${query}"`,
    todos: (n: number) => `Updated the to-do list (${n} ${n === 1 ? "item" : "items"})`,
    steps: (n: number) => `${n} work ${n === 1 ? "step" : "steps"}`,
    asked: "Asked you a question", planned: "Showed you its plan",
    skillNamed: (skill: string) => `Used the skill ${skill}`,
    said: {
      taskAdded: "Added a task", taskUpdated: "Updated a task", taskFinished: "Finished a task", tasksSeen: "Looked at the tasks", helperStopped: "Stopped a helper",
      messageSent: "Sent a message", skillUsed: "Used a skill", toolSought: "Looked for a tool", recalled: "Looked back in the chat", telegramSent: "Sent to Telegram",
      peerTalked: "Talked with another manager", reportSent: "Sent a report", browserUsed: "Used the browser", terminalUsed: "Used a terminal",
      permission: "Handled a permission", requests: "Sorted the requests", question: "Filed a question for you", reminders: "Handled reminders",
      schedule: "Handled a schedule", spoke: "Spoke", pictureShown: "Showed you the result", helpersSeen: "Looked at the helpers", appSeen: "Looked in the app",
      settingChanged: "Changed a setting", linkSought: "Looked up a link", approvalAsked: "Asked for your OK", dashboardUsed: "Used the dashboard",
      divisionSwitched: "Switched division", workHanded: "Handed work over", projectsSeen: "Looked at all projects",
    } satisfies Record<Said | "taskFinished", string>,
  },
  {
    failed: (text) => (ID_VERB_RE.test(text) ? `Gagal ${text.charAt(0).toLowerCase()}${text.slice(1)}` : text),
    savedBrain: (note) => (note ? `Menyimpan catatan brain: ${note}` : "Menyimpan catatan brain"),
    lookedBrain: "Mencari catatan brain", editedBrain: "Mengedit catatan brain",
    refused: "ditolak oleh pelindung", timedOut: "waktu habis", stopped: "dihentikan", code: (n) => `selesai dengan kode ${n}`, notFound: "tidak ditemukan", unclean: "tidak selesai dengan baik",
    shellRead: "Membaca keluaran shell", shellStopped: "Menghentikan shell",
    read: (path) => `Membaca ${path}`, edited: (path) => `Mengedit ${path}`, wrote: (path) => `Menulis ${path}`,
    lines: (from, to) => ` baris ${from}–${to}`, fromLine: (from) => ` mulai baris ${from}`,
    searched: (pattern, tail) => `Mencari "${pattern}"${tail}`, inFiles: (n) => ` di ${n} file`, inPath: (where) => ` di ${where}`,
    found: (n, pattern) => `Menemukan ${n ? `${fmtInt(n)} ` : ""}file yang cocok dengan ${pattern}`,
    fetched: (host) => `Mengambil ${host}`, searchedWeb: (query) => `Mencari "${query}" di web`,
    todos: (n) => `Memperbarui list tugas (${fmtInt(n)} item)`,
    steps: (n) => `${fmtInt(n)} langkah kerja`,
    asked: "Bertanya kepada Anda", planned: "Menunjukkan rencananya",
    skillNamed: (skill) => `Memakai skill ${skill}`,
    said: {
      taskAdded: "Menambah tugas", taskUpdated: "Memperbarui tugas", taskFinished: "Menyelesaikan tugas", tasksSeen: "Melihat list tugas", helperStopped: "Menghentikan helper",
      messageSent: "Mengirim pesan", skillUsed: "Memakai skill", toolSought: "Mencari tool", recalled: "Mencari di obrolan lama", telegramSent: "Mengirim ke Telegram",
      peerTalked: "Berbicara dengan manager lain", reportSent: "Mengirim laporan", browserUsed: "Memakai browser", terminalUsed: "Memakai terminal",
      permission: "Mengurus izin", requests: "Merapikan permintaan", question: "Mencatat pertanyaan untuk Anda", reminders: "Mengurus pengingat",
      schedule: "Mengurus jadwal", spoke: "Berbicara", pictureShown: "Menunjukkan hasilnya", helpersSeen: "Memeriksa helper", appSeen: "Melihat data aplikasi",
      settingChanged: "Mengubah pengaturan", linkSought: "Mencari link", approvalAsked: "Meminta persetujuan", dashboardUsed: "Memakai dashboard",
      divisionSwitched: "Pindah divisi", workHanded: "Menyerahkan pekerjaan", projectsSeen: "Melihat semua proyek",
    },
  },
);

/** The failure title of a label ("Saved a note" becomes "Couldn't save a note"); any other past-tense label gets "Failed: <label>". */
export const failedText = (text: string): string => SAY().failed(text);

type Reason = "refused" | "timedOut" | "stopped";
/** Claude Code's and the host's own wording for why a call ended; read only at the start of a line, so a command's output is not mistaken for it. */
const NOTE_REASONS: readonly [RegExp, Reason][] = [
  [/^(Error: )?PreToolUse:\S+ hook error/, "refused"],
  [/^(Command timed out|MCP error -32001)/m, "timedOut"],
  [/^(\[Request interrupted by user|Command was (aborted|interrupted|stopped))/m, "stopped"],
];

/** Why a call that did not stop the work ended in an error, from what is known; it never says the problem was dealt with. */
export function noteReason(t: Pick<ToolCall, "name" | "preview">): string {
  const out = t.preview ?? "";
  const known = NOTE_REASONS.find(([re]) => re.test(out))?.[1];
  if (known) return SAY()[known];
  const code = /^Exit code (\d+)/.exec(out)?.[1];
  if (code) return SAY().code(code);
  return t.name === "Read" && /does not exist|ENOENT|no such file/i.test(out) ? SAY().notFound : SAY().unclean;
}

/** The one-line description of a call:the command itself, or a human summary ("Read src/x.ts", "Edited a.ts +12 −3"); a failed call gets a failure title. */
export function toolLine(t: ToolCall, hidePaths?: boolean): ToolLine {
  const line = successLine(t, hidePaths);
  return t.status === "error" && !line.mono ? { ...line, text: failedText(line.text) } : line;
}

function successLine(t: ToolCall, hidePaths?: boolean): ToolLine {
  const i = inputOf(t);
  const file = str(i.file_path) || str(i.path) || str(i.notebook_path);
  const say = SAY();
  const at = (label: (path: string) => string) => ({ text: label(shortPath(file, hidePaths)), ...(hidePaths === true ? {} : { title: file }) });
  switch (t.name) {
    case "Bash": {
      const command = firstLine(str(i.command));
      const description = str(i.description);
      return { text: hidePaths === true ? taskText(command, true) : command, mono: true, ...(description ? { title: stripTaskId(description) } : {}) };
    }
    case "AskUserQuestion": return { text: say.asked, mono: false };
    case "ExitPlanMode": return { text: say.planned, mono: false };
    case "BashOutput": return { text: say.shellRead, mono: false };
    case "KillShell": return { text: say.shellStopped, mono: false };
    case "NotebookRead": case "LS": case "Read": {
      const from = typeof i.offset === "number" ? i.offset : null;
      const lines = typeof i.limit === "number" ? i.limit : null;
      const range = from !== null && lines !== null ? say.lines(from, from + lines - 1) : from !== null ? say.fromLine(from) : "";
      const l = at(say.read);
      return { ...l, text: `${l.text}${range}`, mono: false };
    }
    case "Grep": {
      const where = str(i.path) || str(i.glob);
      const n = t.status === "done" ? /^Found (\d+) files?/.exec(t.preview ?? "")?.[1] : undefined;
      const tail = n ? say.inFiles(n) : where ? say.inPath(shortPath(where, hidePaths)) : "";
      return { text: say.searched(str(i.pattern), tail), mono: false };
    }
    case "Glob": {
      const n = t.status === "done" && t.preview ? t.preview.trim().split("\n").length : 0;
      return { text: say.found(n, str(i.pattern)), mono: false };
    }
    case "Edit": return { ...at(say.edited), mono: false, added: countLines(str(i.new_string)), removed: countLines(str(i.old_string)) };
    case "MultiEdit": {
      const edits = (Array.isArray(i.edits) ? i.edits : []) as Record<string, unknown>[];
      const sum = (k: string) => edits.reduce((n, e) => n + countLines(str(e[k])), 0);
      return { ...at(say.edited), mono: false, added: sum("new_string"), removed: sum("old_string") };
    }
    case "Write": return { ...at(say.wrote), mono: false, added: countLines(str(i.content)) };
    case "WebFetch": {
      const url = str(i.url);
      return { text: say.fetched(URL.canParse(url) ? new URL(url).host : url), mono: false, title: url };
    }
    case "WebSearch": return { text: say.searchedWeb(str(i.query)), mono: false };
    case "TodoWrite": {
      const n = Array.isArray(i.todos) ? i.todos.length : 0;
      return { text: say.todos(n), mono: false };
    }
    default: {
      const said = knownTool(t.name)?.say;
      if (said) return saidLine(said, i, hidePaths);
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
export const workStepsLabel = (n: number): string => SAY().steps(n);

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
