// What a manager does now, gathered without asking the manager, so the waiting model can answer "what are you doing?"
// while it is busy. Reads only; nothing of a command's text or a file path goes into the answer.

import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ToolUse } from "../host/chat.events.ts";
import { personName } from "../host/manager.people.ts";
import type { ManagerStatusView } from "../host/manager.types.ts";
import { withTurnLinks } from "../host/turn.links.ts";
import { withTurnParts } from "../host/turn.parts.store.ts";
import type { WorkerView } from "../host/workers.types.ts";
import { findTranscript, MAX_PAGE_LIMIT, readPage, type UiMessage } from "../managers/transcript.read.ts";
import { ownWords } from "../policy/own.words.ts";
import { isDeliveredPrompt } from "../policy/policy.orders.detect.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { splitReply } from "../tasks/reply.line.ts";
import { tasksDir } from "../tasks/tasks.db.ts";
import { openWorkOf, type OpenWork } from "../tasks/tasks.handover.ts";
import { TELEGRAM_LABEL } from "../telegram/telegram.label.ts";
import type { QuickFacts } from "../voice/quick.words.ts";
import { hostCallAs } from "./managers.service.ts";

const ROWS = 60;
const BUSY_MAX = 200;
const ACTION_MAX = 70;
const HELPER_MAX = 30;
const HELPERS_NAMED = 3;
const UNANSWERED_MAX = 5;
const TASKS_MAX = 12;
/** A spoken answer does not wait long for a writer of tasks.db. */
const DB_WAIT_MS = 50;
const RUNNING: ReadonlySet<string> = new Set(["working", "needs_you", "stuck"]);
const TOOL_WORDS: Record<string, string> = {
  Bash: "running a command", Read: "reading a file", Edit: "editing a file", Write: "editing a file", NotebookEdit: "editing a file",
  Grep: "searching the files", Glob: "searching the files", WebFetch: "looking on the web", WebSearch: "looking on the web",
};

export interface FactsInput {
  status: Pick<ManagerStatusView, "manager" | "events" | "openCalls" | "workers">;
  /** Transcript rows, oldest first, with turn parts and turn links. */
  rows: UiMessage[];
  work: Pick<OpenWork, "requests" | "tasks">;
  now: number;
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** A description as it may be spoken; null when it could carry a path or a secret. */
export function speakable(value: unknown, max: number): string | null {
  const line = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return !line || /[/\\]/.test(line) || redactSecrets(line) !== line ? null : clip(line, max);
}

function action(calls: ToolUse[]): string {
  // Agent calls are the helpers, named on their own.
  const call = calls.findLast((c) => c.name !== "Agent" && c.name !== "Task");
  if (!call) return "thinking";
  const input = (call.input ?? {}) as { description?: unknown };
  return speakable(input.description, ACTION_MAX) ?? TOOL_WORDS[call.name] ?? "using a tool";
}

function busyLine(status: FactsInput["status"], running: boolean, helpers: WorkerView[]): string | null {
  const parts: string[] = [];
  if (running) parts.push(`${status.manager.status === "needs_you" ? "waiting for approval: " : ""}${action(status.openCalls)}`);
  if (helpers.length) {
    const more = helpers.length - HELPERS_NAMED;
    const names = helpers.slice(0, HELPERS_NAMED).map((h) => speakable(h.description, HELPER_MAX) ?? "a helper").join(", ");
    parts.push(`helpers: ${names}${more > 0 ? ` and ${more} more` : ""}`);
  }
  return parts.length ? clip(parts.join("; "), BUSY_MAX) : null;
}

/** His own words in a row; null for what the app, another agent or a forward wrote. */
function his(row: UiMessage): string | null {
  // Notes the app put ahead of a message are rows of their own (turn.parts.ts).
  if (row.role !== "user" || /:(note|auto\d+)$/.test(row.id)) return null;
  if (!row.own && !row.text.startsWith(TELEGRAM_LABEL) && isDeliveredPrompt(row.text)) return null;
  const words = row.own ? row.text : ownWords(row.text);
  return words === null ? null : splitReply(words).text.trim() || null;
}

const saysSomething = (row: UiMessage): boolean => row.role === "assistant" && !!row.text.trim();

/** `turnAt`: index of the row that began the running turn; `rows.length` when none runs. */
function unanswered(rows: UiMessage[], turnAt: number): string[] {
  const linked = new Set(rows.flatMap((r) => r.answers ?? []));
  return rows.flatMap((row, i) => {
    const words = his(row);
    if (words === null || linked.has(row.id)) return [];
    if (row.link) return row.link.state === "unanswered" ? [words] : [];
    // No link and its turn is over (a chat whose turns were not followed): a text of the manager since then is the answer.
    return rows.slice(i + 1, turnAt).some(saysSomething) ? [] : [words];
  }).slice(-UNANSWERED_MAX);
}

function lastReply(rows: UiMessage[]): string | null {
  const said = rows.filter((r) => r.role !== "notice");
  // A text with a tool call in or right after it is a note between steps.
  const answer = said.findLast((r, i) => saysSomething(r) && !r.tools.length && !(said[i + 1]?.role === "assistant" && said[i + 1]!.tools.length));
  return (answer ?? said.findLast(saysSomething))?.text.trim() ?? null;
}

export function quickFacts({ status, rows, work, now }: FactsInput): QuickFacts {
  const running = RUNNING.has(status.manager.status);
  const helpers = status.workers.filter((w) => w.status === "running");
  const busy = busyLine(status, running, helpers);
  // The ring starts at the running turn, so its first user event is the message that began it.
  const opener = running ? status.events.find((e) => e.type === "user") : undefined;
  let turnAt = opener?.type === "user" ? rows.findIndex((r) => r.id === opener.uuid) : -1;
  const turnStart = turnAt >= 0 ? Date.parse(rows[turnAt]!.ts ?? "") : NaN;
  if (turnAt < 0) turnAt = running ? Math.max(0, rows.findLastIndex((r) => r.role === "user")) : rows.length;
  const helperStarts = helpers.map((h) => Date.parse(h.resumedAt ?? h.startedAt)).filter(Number.isFinite);
  const start = Number.isFinite(turnStart) ? turnStart : helperStarts.length ? Math.min(...helperStarts) : null;
  return {
    name: personName(status.manager.callName?.trim() ?? "") || null,
    busy,
    sinceMs: busy === null || start === null ? null : Math.max(0, now - start),
    unanswered: unanswered(rows, turnAt),
    lastReply: lastReply(rows),
    tasks: [...work.requests, ...work.tasks].slice(0, TASKS_MAX).map((t) => t.title),
  };
}

/** The last `ROWS` rows of a transcript file as the chat reads them; one page holds fewer, so it may take two. */
export function transcriptRows(path: string, sessionId: string): UiMessage[] {
  const page = readPage(path, { limit: MAX_PAGE_LIMIT, showUserText: true });
  const older = page.before === null ? [] : readPage(path, { before: page.before, limit: ROWS - MAX_PAGE_LIMIT, showUserText: true }).items;
  return withTurnLinks(withTurnParts({ ...page, items: [...older, ...page.items] }, sessionId), sessionId).items;
}

/** The chat's open work, read without writing: the host is the only writer of tasks.db. */
export function readOpenWork(managerId: string, path = join(tasksDir(), "tasks.db")): FactsInput["work"] {
  if (!existsSync(path)) return { requests: [], tasks: [] };
  const db = new Database(path, { readonly: true, strict: true });
  try {
    db.run(`PRAGMA busy_timeout = ${DB_WAIT_MS}`);
    return openWorkOf(db, managerId);
  } finally {
    db.close();
  }
}

export interface FactsDeps {
  status(managerId: string): Promise<FactsInput["status"]>;
  rows(sessionId: string): UiMessage[];
  openWork(managerId: string): FactsInput["work"];
  now(): number;
  log(line: string): void;
}

export function createFacts(deps: FactsDeps): (managerId: string) => Promise<QuickFacts | null> {
  return async (managerId) => {
    const read = <T>(what: string, from: () => T, empty: T): T => {
      try {
        return from();
      } catch (err) {
        deps.log(`quick facts of ${managerId}: reading ${what} failed: ${(err as Error).message}`);
        return empty;
      }
    };
    let status: FactsInput["status"];
    try {
      status = await deps.status(managerId);
    } catch (err) {
      deps.log(`quick facts of ${managerId}: reading the status failed: ${(err as Error).message}`);
      return null;
    }
    const rows = read("the transcript", () => deps.rows(status.manager.sessionId ?? managerId), []);
    const work = read("the open work", () => deps.openWork(managerId), { requests: [], tasks: [] });
    return quickFacts({ status, rows, work, now: deps.now() });
  };
}

const DESKTOP_COMMAND = /\bclaude-manager\b[^\n;&|]*\sdesktop\b/;
const HIS_TURN_MS = 5 * 60_000;

/**
 * Whether the manager itself uses the Mac for him now. A worker's steps come under the same id, so what counts is a call of the
 * manager's own (a worker's calls are not in `openCalls`), in a turn that his own words began a moment ago.
 */
export function createOwnUse(deps: Pick<FactsDeps, "status" | "rows" | "now">): (managerId: string) => Promise<boolean> {
  return async (managerId) => {
    const status = await deps.status(managerId);
    const byItself = status.openCalls.some(({ input }) => {
      const command = (input as { command?: unknown } | null)?.command;
      return typeof command === "string" && DESKTOP_COMMAND.test(command);
    });
    const opener = status.events.find((e) => e.type === "user");
    if (!byItself || opener?.type !== "user") return false;
    const row = deps.rows(status.manager.sessionId ?? managerId).find((r) => r.id === opener.uuid);
    return !!row && his(row) !== null && deps.now() - Date.parse(row.ts ?? "") < HIS_TURN_MS;
  };
}

const readStatus: FactsDeps["status"] = (managerId) => hostCallAs<ManagerStatusView>({ verb: "status", args: { managerId } });
const readRows: FactsDeps["rows"] = (sessionId) => {
  const path = findTranscript(sessionId);
  return path ? transcriptRows(path, sessionId) : [];
};

export const usesMacItself = createOwnUse({ status: readStatus, rows: readRows, now: Date.now });

export const gatherFacts = createFacts({
  status: readStatus,
  rows: readRows,
  openWork: (managerId) => readOpenWork(managerId),
  now: Date.now,
  log: (line) => console.error(line),
});
