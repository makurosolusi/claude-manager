import type { Card } from "../../board/board.types.ts";
import type { Approval } from "../../host/approvals.ts";
import { words } from "../../lang/lang.ts";
import { fmtInt, plural } from "./format.ts";
import type { ChatMessage, ChatState, ToolCall } from "./managers.model.ts";
import type { ReplyEntry } from "./workspace.changes.ts";
import type { Mood } from "./workspace.turn.ts";

// What an answer brought, in a few words, from data the page already holds (the closing card, the change history, the turn's
// end). Nothing is read out of the answer's own text; what is not known is not said.

/** Answers at least this long (characters) open with their result. */
export const LONG_ANSWER = 1_200;

const SAY = words(
  {
    early: "Stopped before the end", error: "Ended with an error", done: "Done", team: (n: number) => `${plural(n, "task")} ${n === 1 ? "waits" : "wait"} for the team`,
    you: (n: number) => `${plural(n, "decision")} ${n === 1 ? "waits" : "wait"} for you`, checkFailed: "its last check failed", deleted: (n: number) => `it deleted ${plural(n, "file")}`,
    youStopped: "You stopped this answer.", stopped: "This answer was stopped.",
  },
  {
    early: "Dihentikan sebelum selesai", error: "Berakhir dengan error", done: "Selesai", team: (n) => `${fmtInt(n)} tugas menunggu tim`,
    you: (n) => `${fmtInt(n)} keputusan menunggu Anda`, checkFailed: "pemeriksaan terakhirnya gagal", deleted: (n) => `ada ${fmtInt(n)} file yang dihapus`,
    youStopped: "Anda menghentikan jawaban ini.", stopped: "Jawaban ini dihentikan.",
  },
);

/** "Done · 1 decision waits for you", above a long answer; null when the page does not know how it ended. */
export function resultLine(card: Card | null | undefined, mood: Mood | undefined): string | null {
  const t = SAY();
  if (mood === "stopped") return t.early;
  if (mood === "failed") return t.error;
  if (!card) return null;
  // Only `card.debt`: the rest of the debt is the manager's own (`internalDebt`, board.types.ts).
  const asks = card.debt.filter((d) => d.kind === "question").length;
  const team = card.openBy ? card.openBy.next.length + card.openBy.check.length + card.openBy.stuck.length : card.open;
  return [
    card.state !== "open" ? t.done : team ? t.team(team) : "",
    asks ? t.you(asks) : "",
  ].filter(Boolean).join(" · ") || null;
}

const CHECK_COMMAND = /\b(?:bun|npm|pnpm|yarn)(?: run)? test\b|\btsc\b/;
/** The answer's last test run (or type check) ended with an error code; one that was stopped or refused says nothing about the work. */
function checkFailed(calls: readonly ToolCall[]): boolean {
  const last = calls.findLast((c) => c.name === "Bash" && CHECK_COMMAND.test(String((c.input as { command?: unknown } | null)?.command ?? "")));
  return last?.status === "error" && /^Exit code [1-9]/.test(last.preview ?? "");
}

/** The one reason to look at a result: its last check failed, else it deleted files; null when nothing stands out. */
export function lookReason(calls: readonly ToolCall[], entry: ReplyEntry | undefined): string | null {
  if (checkFailed(calls)) return SAY().checkFailed;
  const gone = entry?.state === "done" ? entry.files.filter((f) => f.status === "deleted").length : 0;
  return gone ? SAY().deleted(gone) : null;
}

const WRITES = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
/** The answer changed files, or may have (its changes were not recorded, or it called a tool that writes). */
export const mayHaveChanged = (entry: ReplyEntry | undefined, calls: readonly ToolCall[]): boolean =>
  !!entry && (entry.files.length > 0 || entry.state === "untracked") || calls.some((c) => WRITES.has(c.name));

/** Claude Code's own row for an interrupted turn, whoever interrupted it. */
export const isStopMark = (text: string): boolean => /^\[Request interrupted by user/.test(text);
/** That row in plain words; `by` = who did it, as the host recorded it at the turn's end. */
export const stopWords = (by: string | undefined): string => (by === "owner" ? SAY().youStopped : SAY().stopped);

/** Who stopped the last turn, read from the chat, so it is still known after a reload: null when it was not stopped, "" when not known who. */
export function lastStop(messages: readonly ChatMessage[], footers: readonly { afterId: string | null; cutBy?: string }[]): string | null {
  const mark = messages.slice(messages.findLastIndex((m) => m.role === "user") + 1).findLast((m) => m.role === "notice" && isStopMark(m.text));
  return mark ? footers.find((f) => f.afterId === mark.id)?.cutBy ?? "" : null;
}

/** His Stop also ended the chat's process: only the record still knows, unless Claude Code wrote its own row as the last one. */
export function stoppedAsleep(m: { status: string; exit: { cut?: { by: string } } | null }, live: readonly { text: string }[], earlier: readonly { text: string }[]): boolean {
  const last = live.at(-1) ?? earlier.at(-1);
  return m.status === "suspended" && m.exit?.cut?.by === "owner" && !(last && isStopMark(last.text));
}

/** The call an approval was asked for: the same tool and input, the one opened closest to the question when several match. */
function callOf(a: Approval, calls: readonly ToolCall[], taken: ReadonlySet<string>): ToolCall | undefined {
  const input = JSON.stringify(a.input);
  const far = (t: ToolCall) => Math.abs((t.startedAt ?? 0) - Date.parse(a.createdAt));
  return calls.filter((t) => t.name === a.tool && !taken.has(t.id) && JSON.stringify(t.input) === input).sort((x, y) => far(x) - far(y))[0];
}

/**
 * Where each answered approval stands: the row of the step it was asked for, else (a helper's request, a question) the answer
 * that was being written then. `folded` rows are drawn inside the one before them. Those without a place are in `rest`.
 */
export function placeAnswered(approvals: readonly Approval[], chat: Pick<ChatState, "messages" | "tools">, folded: ReadonlySet<string>): { at: Map<string, Approval[]>; rest: Approval[] } {
  const at = new Map<string, Approval[]>();
  const rest: Approval[] = [];
  const taken = new Set<string>();
  const drawn = (m: ChatMessage) => m.role === "assistant" && !folded.has(m.id);
  for (const a of approvals) {
    const call = callOf(a, Object.values(chat.tools), taken);
    if (call) taken.add(call.id);
    const asked = Date.parse(a.createdAt);
    const step = call ? chat.messages.findIndex((m) => m.toolIds.includes(call.id)) : chat.messages.findLastIndex((m) => m.at !== undefined && m.at <= asked);
    const upTo = chat.messages.slice(0, step + 1);
    const turn = upTo.findLastIndex((m) => m.role === "user");
    const m = step < 0 ? undefined : upTo.slice(turn + 1).findLast(drawn) ?? chat.messages.slice(step + 1).find(drawn);
    if (m) at.set(m.id, [...(at.get(m.id) ?? []), a]);
    else rest.push(a);
  }
  return { at, rest };
}
