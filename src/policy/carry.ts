import { mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";
import { brainDir, BRAIN_DIR_MODE, BRAIN_FILE_MODE, ensureBrainDir } from "../brain/brain.paths.ts";
import { sanitizeText } from "../brain/brain.text.ts";
import { withoutBriefing } from "../control/message.mark.ts";
import { projectKeyOf } from "../host/pins.ts";
import { shortBlock } from "../tasks/matter.line.ts";
import type { HangCounts, Turn } from "../tasks/tasks.hanging.ts";
import { ORDERS_PER_KEY, readOpenSnapshot, type OpenQuestion, type OpenSnapshot, type OwnerOrder } from "../tasks/tasks.open.ts";
import { INBOX_TEXT_MAX, type TaskStatus } from "../tasks/tasks.types.ts";
import { listRecords } from "../verify/verify.store.ts";
import { normalizeCommand } from "../verify/verify.testout.ts";
import { beatKey, readBeats, validBeatId, workerHealth } from "./heartbeat.ts";
import { ownWords } from "./own.words.ts";
import type { HookInput } from "./policy.types.ts";
import { runningWorkers } from "./resume.capsule.ts";
import { commandSummary, redactSecrets } from "./secret.redact.ts";
import { decisionsOf, ownerMessages, transcriptTail, type LoggedDecision, type OwnerMessage } from "./state.checkpoint.ts";

// The carry-over: what a chat must still know right after it was condensed, from the app's own data and never from a summary
// (docs/plans/full-chat.md, design point 2). Inline within CARRY_MAX; whole in `_carry/<session id>.md`. No sqlite: it runs in a hook.

/** Most characters of the carry-over in the session context. */
export const CARRY_MAX = 6500;
/** Whole carry-overs kept per project; the oldest go when a new one is written. */
export const CARRY_FILES_MAX = 20;
const EXT = ".md";
const FILES_MAX = 20;
const COMMANDS_MAX = 6;
const COMMAND_CHARS = 200;
const MS_PER_MIN = 60_000;
/** The same words from the inbox and the transcript this close together are one message. */
const SAME_MS = 10 * MS_PER_MIN;
/** The longest a message may be inline, tried in turn until all fit; the newest gets NEWEST_FACTOR times that. */
const MESSAGE_CUTS: readonly number[] = [Infinity, 2000, 1200, 800, 500, 300, 200, 120, 60, 40];
const NEWEST_FACTOR = 3;
/** A command that checks or installs: a package manager, a build tool or a checker, with a word that says so. */
const TOOL = /^(?:bunx?|npx|npm|pnpm|yarn|deno|make|just|cargo|go|pip3?|uv|poetry|python3?|pytest|vitest|jest|tsc|eslint|brew|swift|xcodebuild|mvn|(?:\.\/)?gradlew?)\b/;
const CHECK_WORD = /\b(?:tsc|typecheck|type-check|lint|eslint|check|build|install|ci|test|pytest|vitest|jest)\b/;

/** `turn`: absent when the snapshot is from before it. */
export interface CarryRequest { id: number; title: string; status: TaskStatus; turn?: Turn }
export interface Carry {
  v: 1;
  session: string;
  at: string;
  /** Every open row of this chat that is no document or note, in the snapshot's order; `counts` also covers rows it left out. */
  work: { rows: { id: number; turn?: Turn }[]; counts?: HangCounts };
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

/** The whole carry-over of one chat; each chat has its own file, so none reads another's words. Throws unless `session` is a plain id. */
export function carryPath(projectKey: string, session: string): string {
  if (!validBeatId(session)) throw new Error(`invalid chat id "${String(session).slice(0, 100)}"`);
  return join(brainDir(projectKey), "_carry", `${session}${EXT}`);
}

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
    return text ? { ...o, text: shortBlock(text) } : [];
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

function boardOf(snap: OpenSnapshot | null, managerId: string): Pick<Carry, "work" | "requests" | "tasks"> {
  const all = (snap?.managers[managerId] ?? []).filter((t) => t.turn !== "material");
  const old = snap?.orders === undefined; // a file from before `req`: nothing says which are requests
  const pick = (request: boolean) => all.filter((t) => (old || t.req === true) === request).map(({ id, title, status, turn }) => ({ id, title: line(title), status, turn }));
  return { work: { rows: all.map(({ id, turn }) => ({ id, turn })), counts: snap?.counts?.managers[managerId] }, requests: pick(true), tasks: pick(false) };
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
    ...part("open work", { work: { rows: [] }, requests: [], tasks: [] }, () => boardOf(snap, s.managerId)),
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

const isEmpty = (c: Carry) => [c.work.rows, c.requests, c.unfiled, c.questions, c.helpers, c.orders, c.decisions, c.files, c.commands, c.tasks].every((l) => !l.length);

const HEAD = "# Carried over (claude-manager: from the app's own data, because this chat was just condensed)\nThis is what is still open. The owner's words are quoted as he wrote them.";
const ref = (r: { id: number }) => `T-${r.id}`;
const clip = (s: string, max: number) => (s.length <= max ? s : max > 1 ? `${s.slice(0, max - 1)}…` : "");
/** `2026-12-20 15:04` in local time (the Swedish form is the ISO one). */
const timeOf = (at: number) => (at ? new Date(at).toLocaleString("sv-SE").slice(0, 16) : "earlier");

/** As many lines as fit `room`, then `more` about the ones left out (from index `n` on); when not even that fits, only how many were left out, whatever the room. */
function fit(lines: string[], room: number, more?: (n: number) => string): string {
  const all = lines.join("\n");
  if (all.length <= room) return all;
  for (let n = lines.length - 1; n > 0; n--) {
    const text = [...lines.slice(0, n), more ? more(n) : `(${lines.length - n} more)`].join("\n");
    if (text.length <= room) return text;
  }
  const none = more?.(0);
  return none && none.length <= room ? none : `(${lines.length} left out)`;
}

export const TURN_WORDS: Record<Exclude<Turn, "material">, string> = { working: "working", manager: "yours", owner: "waits on the owner", until: "put off", undecided: "undecided" };
const COUNT_ORDER = ["working", "manager", "owner", "until", "undecided"] as const;
const LIST_ORDER = ["manager", "working", "owner", "until", "undecided"] as const;
export const OPEN_WORK_TITLE = "Open work: every item";

/** One line: the counts, then every T-number grouped by turn, as many as fit `room`; rows without a turn are listed bare. */
function openWork({ rows, counts }: Carry["work"], room: number): string {
  const total = counts?.open ?? rows.length;
  if (!total) return "";
  const summary = counts ? COUNT_ORDER.filter((t) => counts[t]).map((t) => `${counts[t]} ${TURN_WORDS[t]}`).join(", ") : "";
  const groups = [...LIST_ORDER, undefined].map((turn) => ({
    label: turn ? `${TURN_WORDS[turn][0]!.toUpperCase()}${TURN_WORDS[turn].slice(1)}: ` : "",
    ids: rows.filter((r) => r.turn === turn).map(ref),
  }));
  const text = (n: number) => {
    let left = n;
    const lists = groups.flatMap(({ label, ids }) => {
      const shown = ids.slice(0, left);
      left -= shown.length;
      return shown.length ? [`${label}${shown.join(", ")}`] : [];
    }).join(". ");
    return [`${total} open${summary ? `: ${summary}.` : ":"}`, lists].filter(Boolean).join(" ")
      + (counts?.material ? `; not counted: ${counts.material} documents and notes` : "")
      + (total > n ? ` (${total - n} more not listed)` : "");
  };
  for (let n = rows.length; n > 0; n--) if (text(n).length <= room) return text(n);
  return text(0);
}

/** Messages, newest first: word for word while they fit, else each cut alike, so that all of them stay. */
function fitMessages(list: { at: number; text: string }[], room: number): string {
  const newest = list.toReversed();
  let lines: string[] = [];
  for (const max of MESSAGE_CUTS) {
    // Indented, so no line of a quoted message reads as a row or a heading of ours (carriedRefs, host.condenser.ts).
    lines = newest.map((m, i) => `- ${timeOf(m.at)}: "${clip(m.text.replace(/\r\n?|\n|\p{Zl}|\p{Zp}/gu, "\n  "), i ? max : max * NEWEST_FACTOR)}"`);
    if (lines.join("\n").length <= room) break;
  }
  return fit(lines, room);
}

/** `share`: the part of the room a section may always take; what others leave goes to the sections in their order. */
interface Section { title: string; share: number; body: (room: number) => string }

function sectionsOf(c: Carry): Section[] {
  const list = (lines: string[]) => (room: number) => fit(lines, room);
  const word = (t: CarryRequest) => (t.turn && t.turn !== "material" ? `, ${TURN_WORDS[t.turn]}` : "");
  const board = (tasks: CarryRequest[]) => (room: number) => fit(tasks.map((t) => `- ${ref(t)} [${t.status}${word(t)}] ${t.title}`), room, (n) => `(also open: ${tasks.slice(n).map(ref).join(", ")})`);
  return [
    { title: OPEN_WORK_TITLE, share: 0.1, body: (room) => openWork(c.work, room) },
    { title: "Open requests of the owner", share: 0.2, body: board(c.requests) },
    { title: "Other open work", share: 0.15, body: board(c.tasks) },
    { title: "Asked by him, not on the board yet", share: 0.1, body: (room) => fitMessages(c.unfiled, room) },
    { title: "Questions that wait for his answer", share: 0.08, body: list(c.questions.map((q) => `- Q-${q.id} ${q.text}`)) },
    { title: "Running helpers", share: 0.1, body: list(c.helpers.map((h) => `- ${h.id} (${h.type}), idle ${h.idleMin} min${h.cwd ? `, folder ${h.cwd}` : ""}`)) },
    { title: "His last messages, newest first", share: 0.2, body: (room) => fitMessages(c.orders, room) },
    { title: "Decisions", share: 0.04, body: list(c.decisions.map((d) => `- ${d.what || d.id}${d.reason ? `. Why: ${d.reason}` : ""}`)) },
    { title: "Files", share: 0.01, body: list(c.files.map((f) => `- ${f}`)) },
    { title: "Check and install commands", share: 0.02, body: list(c.commands.map((x) => `- ${x}`)) },
  ];
}

/** The carry-over as text, at most `max` characters; `path` names the whole text (null: it could not be written), `lookIn` where the chat's past is found (null: nowhere). "" when there is nothing to carry. */
export function renderCarry(c: Carry, max: number, path: string | null, lookIn: string | null): string {
  if (isEmpty(c)) return "";
  const end = [path && `The whole text is in ${path}.`, lookIn && `Before you say you don't know something, or ask him again, look for it in ${lookIn}.`].filter(Boolean).map((l, i) => (i ? "\n" : "\n\n") + l).join("");
  const sections = sectionsOf(c).flatMap((s) => {
    const whole = s.body(Infinity);
    const head = `\n\n## ${s.title}\n`;
    const need = head.length + whole.length;
    // `min`: the title with its shortest text, kept for every section before any of them gets more.
    return whole ? [{ ...s, head, need, min: Math.min(need, head.length + s.body(0).length) }] : [];
  });
  const room = max - HEAD.length - end.length;
  let left = room - sections.reduce((n, s) => n + s.min, 0);
  const given = sections.map((s) => {
    const extra = Math.max(0, Math.min(Math.min(s.need, Math.floor(room * s.share)) - s.min, left));
    left -= extra;
    return s.min + extra;
  });
  const text = sections.map((s, i) => {
    const more = Math.max(0, Math.min(s.need - given[i]!, left));
    left -= more;
    return s.head + s.body(given[i]! + more - s.head.length);
  });
  return clip(HEAD + text.join("") + end, max);
}

/** Removes a project's oldest carry-over files beyond CARRY_FILES_MAX. */
function removeOldest(dir: string): void {
  const files = readdirSync(dir).filter((f) => f.endsWith(EXT)).map((f) => ({ path: join(dir, f), at: statSync(join(dir, f)).mtimeMs })).sort((a, b) => b.at - a.at);
  for (const f of files.slice(CARRY_FILES_MAX)) rmSync(f.path, { force: true });
}

/** Writes the whole carry-over (atomic, 0600) into its chat's own file and returns the path. */
function writeWhole(projectKey: string, c: Carry, lookIn: string | null): string {
  const path = carryPath(projectKey, c.session);
  assertTestWriteSafe(path);
  const tmp = `${path}.${process.pid}.tmp`;
  ensureBrainDir(projectKey);
  mkdirSync(dirname(path), { recursive: true, mode: BRAIN_DIR_MODE });
  try {
    writeFileSync(tmp, `Chat ${c.session}, condensed ${c.at}.\n\n${renderCarry(c, Number.MAX_SAFE_INTEGER, null, lookIn)}\n`, { mode: BRAIN_FILE_MODE });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write carry-over ${path}: ${(err as Error).message}`, { cause: err });
  }
  part("removing old files", undefined, () => removeOldest(dirname(path)));
  return path;
}

/** The carry-over for the session context after a condensing, at most `max` characters; the whole text goes to the chat's own file (`carryPath`). */
export function carryText(input: HookInput & { transcript_path?: unknown }, env: Record<string, string | undefined>, max: number, now = Date.now()): string {
  const session = typeof input.session_id === "string" ? input.session_id : "";
  const managerId = beatKey(input, env);
  const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : env.CLAUDE_PROJECT_DIR;
  if (!session || !managerId) return "";
  const transcript = typeof input.transcript_path === "string" && input.transcript_path ? input.transcript_path : null;
  const c = buildCarry({ session, managerId, transcript, now });
  if (isEmpty(c)) return "";
  const lookIn = env.CLAUDE_MANAGER_HOST_SESSION ? "this chat's past with chat_recall" : transcript && `this session's transcript, ${transcript}`; // a plain terminal session has no chat_recall
  return renderCarry(c, Math.min(max, CARRY_MAX), cwd ? part("the whole text", null, () => writeWhole(projectKeyOf(cwd), c, lookIn)) : null, lookIn);
}
