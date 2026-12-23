import { renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";
import { brainDir, BRAIN_FILE_MODE, ensureBrainDir } from "../brain/brain.paths.ts";
import { sanitizeText } from "../brain/brain.text.ts";
import { withoutBriefing } from "../control/message.mark.ts";
import { projectKeyOf } from "../host/pins.ts";
import { ORDERS_PER_KEY, readOpenSnapshot, type OpenQuestion, type OpenSnapshot, type OwnerOrder } from "../tasks/tasks.open.ts";
import { INBOX_TEXT_MAX, type TaskStatus } from "../tasks/tasks.types.ts";
import { listRecords } from "../verify/verify.store.ts";
import { normalizeCommand } from "../verify/verify.testout.ts";
import { beatKey, readBeats, workerHealth } from "./heartbeat.ts";
import { ownWords } from "./own.words.ts";
import type { HookInput } from "./policy.types.ts";
import { runningWorkers } from "./resume.capsule.ts";
import { commandSummary, redactSecrets } from "./secret.redact.ts";
import { decisionsOf, ownerMessages, transcriptTail, type LoggedDecision, type OwnerMessage } from "./state.checkpoint.ts";

// The carry-over: what a chat must still know right after it was condensed, from the app's own data and never from a summary
// (docs/plans/full-chat.md, design point 2). Inline within CARRY_MAX; whole in `_carry.md`. No sqlite: it runs in a hook.

/** Most characters of the carry-over in the session context. */
export const CARRY_MAX = 6500;
const FILES_MAX = 20;
const COMMANDS_MAX = 6;
const COMMAND_CHARS = 200;
const MS_PER_MIN = 60_000;
/** The same words from the inbox and the transcript this close together are one message. */
const SAME_MS = 10 * MS_PER_MIN;
/** The longest a message may be inline, tried in turn until all fit; the newest gets NEWEST_FACTOR times that. */
const MESSAGE_CUTS: readonly number[] = [Infinity, 2000, 1200, 800, 500, 300, 200, 120, 60];
const NEWEST_FACTOR = 3;
/** A command that checks or installs: a package manager, a build tool or a checker, with a word that says so. */
const TOOL = /^(?:bunx?|npx|npm|pnpm|yarn|deno|make|just|cargo|go|pip3?|uv|poetry|python3?|pytest|vitest|jest|tsc|eslint|brew|swift|xcodebuild|mvn|(?:\.\/)?gradlew?)\b/;
const CHECK_WORD = /\b(?:tsc|typecheck|type-check|lint|eslint|check|build|install|ci|test|pytest|vitest|jest)\b/;

export interface CarryRequest { id: number; title: string; status: TaskStatus }
export interface Carry {
  v: 1;
  session: string;
  at: string;
  /** Every open request of the owner in this chat. */
  requests: CarryRequest[];
  /** Messages of his that are no task yet and are older than `orders`. */
  unfiled: { at: number; text: string }[];
  questions: OpenQuestion[];
  helpers: { id: string; type: string; idleMin: number; cwd?: string }[];
  /** His last messages, oldest first. */
  orders: { at: number; text: string }[];
  decisions: { id: string; what: string; reason: string }[];
  files: string[];
  commands: string[];
  /** Open tasks that are no request: the chat's own steps. */
  tasks: CarryRequest[];
}
export interface CarrySource { session: string; managerId: string; transcript: string | null; now: number }

export const carryPath = (projectKey: string): string => join(brainDir(projectKey), "_carry.md");

/** `read()`, or `none` with one stderr line: a broken part never costs the rest. */
function part<T>(what: string, none: T, read: () => T): T {
  try {
    return read();
  } catch (err) {
    process.stderr.write(`claude-manager hook: ${what} left out of the carry-over (${(err as Error).message})\n`);
    return none;
  }
}

const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const line = (v: unknown) => (typeof v === "string" ? redactSecrets(sanitizeText(v)) : "");

/** What the inbox and the transcript hold of his messages, each once, oldest first. The inbox cuts a long one, so the longer text stays. */
export function unionOrders(inbox: readonly OwnerOrder[], transcript: readonly OwnerMessage[]): OwnerOrder[] {
  const out: OwnerOrder[] = inbox.flatMap((o) => {
    const text = ownWords(o.text);
    return text ? { ...o, text } : [];
  });
  const from = out.length;
  for (const m of transcript) {
    const words = flat(m.text);
    const known = out.slice(0, from);
    const same = known.find((o) => m.uuid && o.uuid === m.uuid)
      ?? known.find((o) => Math.abs(o.at - m.at) <= SAME_MS && (flat(o.text) === words || (o.text.length >= INBOX_TEXT_MAX && words.startsWith(flat(o.text)))));
    if (!same) out.push({ ...m });
    else if (m.text.length > same.text.length) same.text = m.text;
  }
  return out.sort((a, b) => a.at - b.at);
}

function boardOf(snap: OpenSnapshot | null, managerId: string): Pick<Carry, "requests" | "tasks"> {
  const all = snap?.managers[managerId] ?? [];
  const old = snap?.orders === undefined; // a file from before `req`: nothing says which are requests
  const pick = (request: boolean) => all.filter((t) => (old || t.req === true) === request).map(({ id, title, status }) => ({ id, title: line(title), status }));
  return { requests: pick(true), tasks: pick(false) };
}

const whatOf = (d: LoggedDecision) => [[d.decision, d.worker].map(line).filter(Boolean).join(" "), line(d.summary)].filter(Boolean).join(": ");

/** The carry-over of one chat, from the open-tasks snapshot, the heartbeats, the transcript, the decision log and its helpers' reports. */
export function buildCarry(s: CarrySource): Carry {
  const snap = part("the board", null, readOpenSnapshot);
  const fromTranscript = s.transcript ? part("his messages in the transcript", [], () => ownerMessages(s.transcript!, ORDERS_PER_KEY, withoutBriefing)) : [];
  const orders = part("his messages in the inbox", fromTranscript as OwnerOrder[], () => unionOrders(snap?.orders?.[s.managerId] ?? [], fromTranscript));
  const said = (o: OwnerOrder) => ({ at: o.at, text: o.text });
  const tail = s.transcript ? part("files and commands", null, () => transcriptTail(s.transcript!)) : null;
  const records = part("the helpers' reports", [], () => listRecords(s.managerId)).reverse(); // newest first
  const ran = part("commands", [], () => [...(tail?.commands ?? []), ...records.flatMap((r) => r.checks.flatMap((c) => (c.evidence?.exit === 0 ? [c.evidence.cmd] : [])))].map(normalizeCommand));
  return {
    v: 1, session: s.session, at: new Date(s.now).toISOString(),
    ...part("open requests", { requests: [], tasks: [] }, () => boardOf(snap, s.managerId)),
    unfiled: orders.slice(0, -ORDERS_PER_KEY).filter((o) => o.unfiled).map(said),
    questions: part("open questions", [], () => (snap?.questions?.[s.managerId] ?? []).map((q) => ({ id: q.id, text: line(q.text) }))),
    helpers: part("running helpers", [], () => runningWorkers(readBeats(s.managerId), s.now).sort(([, a], [, b]) => b.ts - a.ts)
      .map(([id, b]) => ({ id, type: sanitizeText(b.type), idleMin: Math.floor(workerHealth(b, s.now).idleMs / MS_PER_MIN), ...(b.cwd ? { cwd: sanitizeText(b.cwd) } : {}) }))),
    orders: orders.slice(-ORDERS_PER_KEY).map(said),
    decisions: part("decisions", [], () => decisionsOf(s.managerId).map((d) => ({ id: d.id, what: whatOf(d), reason: line(d.reason) }))),
    files: [...new Set([...(tail?.refs ?? []), ...part("files", [], () => records.flatMap((r) => r.files))])].slice(0, FILES_MAX),
    commands: [...new Set(ran.filter((c) => TOOL.test(c) && CHECK_WORD.test(c)).map((c) => commandSummary(c, COMMAND_CHARS)))].slice(0, COMMANDS_MAX),
  };
}

const isEmpty = (c: Carry) => [c.requests, c.unfiled, c.questions, c.helpers, c.orders, c.decisions, c.files, c.commands, c.tasks].every((l) => !l.length);

const HEAD = "# Carried over (claude-manager: from the app's own data, because this chat was just condensed)\nThis is what is still open. The owner's words are quoted as he wrote them.";
const CLOSING = "Before you say you don't know something, or ask him again, look for it with chat_recall.";
const ref = (r: { id: number }) => `T-${r.id}`;
const clip = (s: string, max: number) => (s.length <= max ? s : max > 1 ? `${s.slice(0, max - 1)}…` : "");
/** `2026-12-20 15:04` in local time (the Swedish form is the ISO one). */
const timeOf = (at: number) => (at ? new Date(at).toLocaleString("sv-SE").slice(0, 16) : "earlier");

/** As many lines as fit `room`, then `more` about the ones left out (from index `n` on). */
function fit(lines: string[], room: number, more: (n: number) => string = (n) => `(${lines.length - n} more)`): string {
  const all = lines.join("\n");
  if (all.length <= room) return all;
  for (let n = lines.length - 1; n > 0; n--) {
    const text = [...lines.slice(0, n), more(n)].join("\n");
    if (text.length <= room) return text;
  }
  return clip(more(0), room);
}

/** Messages, newest first: word for word while they fit, else each cut alike, so that all of them stay. */
function fitMessages(list: { at: number; text: string }[], room: number): string {
  const newest = list.toReversed();
  let lines: string[] = [];
  for (const max of MESSAGE_CUTS) {
    lines = newest.map((m, i) => `- ${timeOf(m.at)}: "${clip(m.text, i ? max : max * NEWEST_FACTOR)}"`);
    if (lines.join("\n").length <= room) break;
  }
  return fit(lines, room);
}

/** `share`: the part of the room a section may always take; what others leave goes to the sections in their order. */
interface Section { title: string; share: number; body: (room: number) => string }

function sectionsOf(c: Carry): Section[] {
  const list = (lines: string[]) => (room: number) => fit(lines, room);
  const board = (tasks: CarryRequest[]) => (room: number) => fit(tasks.map((t) => `- ${ref(t)} [${t.status}] ${t.title}`), room, (n) => `(also open: ${tasks.slice(n).map(ref).join(", ")})`);
  return [
    { title: "Open requests of the owner", share: 0.28, body: board(c.requests) },
    { title: "Asked by him, not on the board yet", share: 0.1, body: (room) => fitMessages(c.unfiled, room) },
    { title: "Questions that wait for his answer", share: 0.1, body: list(c.questions.map((q) => `- Q-${q.id} ${q.text}`)) },
    { title: "Running helpers", share: 0.12, body: list(c.helpers.map((h) => `- ${h.id} (${h.type}), idle ${h.idleMin} min${h.cwd ? `, folder ${h.cwd}` : ""}`)) },
    { title: "His last messages, newest first", share: 0.3, body: (room) => fitMessages(c.orders, room) },
    { title: "Decisions", share: 0.05, body: list(c.decisions.map((d) => `- ${d.what || d.id}${d.reason ? `. Why: ${d.reason}` : ""}`)) },
    { title: "Files", share: 0.02, body: list(c.files.map((f) => `- ${f}`)) },
    { title: "Check and install commands", share: 0.03, body: list(c.commands.map((x) => `- ${x}`)) },
    { title: "Other open tasks of this chat", share: 0, body: board(c.tasks) },
  ];
}

/** The carry-over as text, at most `max` characters; `path` names the whole text (null: it could not be written). "" when there is nothing to carry. */
export function renderCarry(c: Carry, max: number, path: string | null): string {
  if (isEmpty(c)) return "";
  const end = `\n\n${path ? `The whole text is in ${path} (chat ${c.session}; if its first lines name another chat, that one was condensed later).\n` : ""}${CLOSING}`;
  const sections = sectionsOf(c).flatMap((s) => {
    const whole = s.body(Infinity);
    const head = `\n\n## ${s.title}\n`;
    return whole ? [{ ...s, head, need: head.length + whole.length }] : [];
  });
  const room = max - HEAD.length - end.length;
  const given = sections.map((s) => Math.min(s.need, Math.floor(room * s.share)));
  let left = room - given.reduce((n, g) => n + g, 0);
  const text = sections.map((s, i) => {
    const more = Math.min(s.need - given[i]!, Math.max(0, left));
    left -= more;
    const body = s.body(given[i]! + more - s.head.length);
    return body ? s.head + body : "";
  });
  return HEAD + text.join("") + end;
}

/** Writes the whole carry-over (atomic, 0600) into the project's brain folder and returns its path. */
function writeWhole(projectKey: string, c: Carry): string {
  const path = join(ensureBrainDir(projectKey), "_carry.md");
  assertTestWriteSafe(path);
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `Chat ${c.session}, condensed ${c.at}.\n\n${renderCarry(c, Number.MAX_SAFE_INTEGER, null)}\n`, { mode: BRAIN_FILE_MODE });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write carry-over ${path}: ${(err as Error).message}`, { cause: err });
  }
  return path;
}

/** The carry-over for the session context after a condensing, at most `max` characters; the whole text goes to `_carry.md`. */
export function carryText(input: HookInput & { transcript_path?: unknown }, env: Record<string, string | undefined>, max: number, now = Date.now()): string {
  const session = typeof input.session_id === "string" ? input.session_id : "";
  const managerId = beatKey(input, env);
  const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : env.CLAUDE_PROJECT_DIR;
  if (!session || !managerId) return "";
  const transcript = typeof input.transcript_path === "string" && input.transcript_path ? input.transcript_path : null;
  const c = buildCarry({ session, managerId, transcript, now });
  if (isEmpty(c)) return "";
  return renderCarry(c, Math.min(max, CARRY_MAX), cwd ? part("the whole text", null, () => writeWhole(projectKeyOf(cwd), c)) : null);
}
