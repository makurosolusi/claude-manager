import { STILL_WRONG_UNSAID, TARGET_CLOSED } from "./tasks.inbox.ts";
import { configuredLanguage, listenLang } from "../telegram/telegram.lang.ts";
import { ownerLangOf } from "../voice/voice.lint.ts";
import { HostCallError } from "../host/host.client.ts";
import { toolError, toolOk, type McpTool, type ToolResult } from "../mcp/mcp.server.ts";
import type { ToolDeps } from "../mcp/mcp.tools.ts";
import { TURN_WORDS } from "../policy/carry.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { ASK_REASONS, type AskReason, type NeedsVerbs, type OwnerQuestion } from "../needs/needs.types.ts";
import { PICK_MARK, type PickLine } from "../needs/pick.types.ts";
import { QUESTION_MAX, RECOMMEND_MAX } from "./questions.detect.ts";
import { CLOSE_AS, CLOSE_EVIDENCE_MAX, CLOSE_IDS_MAX, CLOSE_REASON_MAX, CLOSE_RESULT_MAX, RESULT_HELP } from "./tasks.close.ts";
import { WHY_MAX, isOwnRequest, type InboxItem, type TaskDetail } from "./tasks.types.ts";
import { WISHES_MAX, type WishAnswer } from "./tasks.wishes.ts";
import type { HangRow } from "./tasks.hanging.ts";
import { onlyHardWords, placeWords } from "./tasks.place.ts";
import { isMinutes, MINUTES_HELP, MINUTES_MAX, sizeWords } from "./tasks.size.ts";
import { HANGING_LIMIT, HANGING_LIMIT_MAX, type TasksVerbs } from "./tasks.verbs.types.ts";

// request_file and requests_pending: how a manager turns the owner's messages (the task inbox the host fills) into board tasks.
// Both go through the host's tasks.file / tasks.inbox verbs, which hold the rules (title shape, duplicate check, one project).
// tasks_close: the manager closes its own project's finished tasks through the host's tasks.close verb.

const ACTIONS = ["task", "merge", "question"] as const;
type Action = (typeof ACTIONS)[number];
const FILE_MAX = 10;
const PENDING_MAX = 50;
const EXCERPT_MAX = 300;
const OPEN_TITLE_MAX = 80;
/** The T-n a 409 names; the host puts it only in the message text. */
const TASK_REF = /\bT-(\d+)\b/;

const isInts = (v: unknown): v is number[] => Array.isArray(v) && v.length >= 1 && v.length <= FILE_MAX && v.every((n) => Number.isInteger(n) && n > 0);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** One inbox row as a line: its number, channel, age and the owner's words (cut). */
const rowLine = (r: InboxItem, now: number): string =>
  `#${r.id} [${r.channel}, ${Math.max(0, Math.round((now - r.at) / 60_000))} min ago] ${r.text.replace(/\s+/g, " ").slice(0, EXCERPT_MAX)}`;

/** The unfiled messages as lines; says how many `limit` left out. The host gives at most PENDING_MAX. */
async function unfiledText(d: RequestDeps, limit: number): Promise<string> {
  const { items } = (await d.call({ verb: "tasks.inbox", args: { managerId: d.managerId, limit: PENDING_MAX } })) as { items: InboxItem[] };
  if (!items.length) return "No unfiled owner requests.";
  const lines = items.slice(0, limit).map((r) => rowLine(r, Date.now()));
  const full = items.length >= PENDING_MAX;
  if (items.length > limit) lines.push(`(${items.length - limit}${full ? " or more" : ""} more messages; ask with a higher limit)`);
  else if (full) lines.push("(there may be more messages; ask again after filing these)");
  return lines.join("\n");
}

const oneLine = (text: string) => redactSecrets(text.replace(/\s+/g, " ").trim());

function openLine(r: HangRow): string {
  const title = oneLine(r.title);
  const kind = r.kind === "step" && r.parentId !== null ? `step of T-${r.parentId}` : r.kind;
  const turn = r.turn === "material" ? "" : `, ${TURN_WORDS[r.turn]}`;
  const size = r.kind === "request" && r.size ? sizeWords(r) : ""; // an older host says no size
  return `${r.pos}/${r.of} T-${r.id} [${kind}, ${r.status.replace("_", " ")}${turn}${size ? `; ${size}` : ""}] ${title.length > OPEN_TITLE_MAX ? `${title.slice(0, OPEN_TITLE_MAX)}…` : title}: ${oneLine(r.why)}`;
}

/** The manager's open work; a failure is a line of the answer, so the messages still arrive. */
async function openText(d: RequestDeps, limit: number): Promise<string> {
  try {
    const { rows, counts, more } = (await d.call({ verb: "tasks.hanging", args: { managerId: d.managerId, limit } })) as TasksVerbs["tasks.hanging"]["result"];
    if (!counts.open) return "No open work.";
    const turns = (Object.keys(TURN_WORDS) as (keyof typeof TURN_WORDS)[]).filter((t) => counts[t]).map((t) => `${counts[t]} ${TURN_WORDS[t]}`).join(", ");
    const material = counts.material ? ` Not counted: ${counts.material} documents and notes.` : "";
    const left = more ? [`(${more} more${limit < HANGING_LIMIT_MAX ? "; ask with a higher limit" : ""})`] : [];
    return [`Open work: ${counts.open} (${turns}).${material}`, ...rows.map(openLine), ...left].join("\n");
  } catch (err) {
    return `Open work could not be read: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/** A sentence about the open work after a filing or a close that is done already, with a space before it; a failed read only loses the sentence. */
async function afterwards(d: RequestDeps, tool: string, words: (rows: readonly HangRow[]) => string): Promise<string> {
  try {
    const { rows } = (await d.call({ verb: "tasks.hanging", args: { managerId: d.managerId, limit: HANGING_LIMIT_MAX } })) as Partial<TasksVerbs["tasks.hanging"]["result"]>;
    const said = rows?.[0]?.size ? words(rows) : ""; // an older host says no size
    return said && ` ${said}`;
  } catch (err) {
    console.error(`${tool}: the open work of ${d.managerId} was not read: ${err instanceof Error ? err.message : String(err)}`);
    return "";
  }
}

const LANGUAGE_NAMES = { id: "Indonesian", en: "English" } as const;

type RequestDeps = Pick<ToolDeps, "managerId" | "call"> & {
  /** The configured `ownerLanguage`; read from the config by default. */
  language?: () => string | null;
};

/**
 * The owner's language when `title` is clearly written in the other one, else null. The configured language first; with
 * none, the language of his own words in the inbox rows being filed (so call it before they are filed).
 */
async function otherThan(d: RequestDeps, title: string, ids: number[]): Promise<keyof typeof LANGUAGE_NAMES | null> {
  const written = ownerLangOf(title);
  if (!written) return null;
  const configured = d.language ? d.language() : configuredLanguage((line) => console.error(line));
  let owner: keyof typeof LANGUAGE_NAMES | "" | null = listenLang(configured);
  if (!configured) {
    try {
      const { items } = (await d.call({ verb: "tasks.inbox", args: { managerId: d.managerId, limit: PENDING_MAX } })) as { items: InboxItem[] };
      owner = ownerLangOf(items.filter((r) => ids.includes(r.id)).map((r) => r.text).join("\n"));
    } catch (err) {
      // Only the hint is lost: the filing still runs and reports a host that is down.
      console.error(`request_file: owner language not read from inbox rows ${ids.join(",")}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return owner && owner !== written ? owner : null;
}

/** The host's answer to a filing: a 409 about a duplicate says which task, so the manager can merge into it. */
function failure(err: unknown): ToolResult {
  if (!(err instanceof HostCallError)) return toolError(`claude-manager host is not reachable (${err instanceof Error ? err.message : String(err)}). Nothing was filed.`);
  const existing = TASK_REF.exec(err.message)?.[1];
  if (err.code === STILL_WRONG_UNSAID) return toolError(`${err.message} Nothing was filed.`);
  if (err.status === 409 && err.code === TARGET_CLOSED && existing) {
    return toolError(`T-${existing} is closed, so nothing can be merged into it. File it as a new task: action "task" with a title (add force: true if it looks like the closed one). Nothing was filed.`);
  }
  if (err.status === 409 && existing) {
    return toolError(`Already on the board as T-${existing}: ${err.message}. Retry with action "merge" and into: ${existing} if it is the same request, or force: true if it is a different one. Nothing was filed.`);
  }
  return toolError(`request_file failed: ${err.message}. Nothing was filed.`);
}

export function requestTools(d: RequestDeps): McpTool[] {
  const by = `manager:${d.managerId}`;
  return [
    {
      name: "requests_pending",
      description: "What is still open: the owner's messages not filed yet, and every open task of yours with whose turn it is. Look here before you end your work. File each message with request_file before you act on it.",
      inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: HANGING_LIMIT_MAX } } },
      async handler(a) {
        try {
          const limit = typeof a.limit === "number" && a.limit >= 1 ? Math.min(HANGING_LIMIT_MAX, Math.floor(a.limit)) : HANGING_LIMIT;
          const messages = await unfiledText(d, limit);
          return toolOk(`${messages}\n\n${await openText(d, limit)}`);
        } catch (err) {
          return toolError(`requests_pending failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      },
    },
    {
      name: "request_file",
      description:
        "File owner requests from the inbox (requests_pending, or the number a nudge gave): action task = a new task (a one-line standalone title in the owner's language, 12-120 characters, at least 3 words) with minutes, your estimate: light work (up to 30 min) goes before hard work, " +
        "merge = add them to an open task (into: its number), question = the owner only asked something (give answer; force only when his words ask for nothing). Several things asked: list them in wishes. A request that repeats an open task is refused with its T-n: merge into it. " +
        "The task number goes into your briefs as `task: T-n`. A request the app filed by itself may be renamed (action task with its inbox number) or merged.",
      inputSchema: {
        type: "object",
        properties: {
          ids: { type: "array", items: { type: "integer" }, minItems: 1, maxItems: FILE_MAX, description: "Inbox numbers; rows that say one thing go together." },
          action: { enum: [...ACTIONS] },
          title: { type: "string", maxLength: 120, description: "For task: what is wanted, in your words and the owner's language, standing alone." },
          label: { type: "string", description: "For task or merge: the request's short name, 2-3 words in the owner's language." },
          body: { type: "string", maxLength: 4000 },
          into: { type: "integer", description: "For merge: the task number (the n of T-n)." },
          priority: { type: "integer", minimum: 0, maximum: 3 },
          minutes: { type: "integer", minimum: 1, maximum: MINUTES_MAX, description: "Required for task: your estimate of the whole work in minutes. For merge: the new total, when the request grows." },
          force: { type: "boolean", description: "For task: file it even though it looks like an open one. For question: only when his words ask for nothing." },
          wishes: { type: "array", items: { type: "string", minLength: 3, maxLength: 160 }, minItems: 1, maxItems: WISHES_MAX, description: "For task or merge: each separate thing he asks for, in his language; give it when he asks for more than one." },
          answer: { type: "string", maxLength: 300, description: "For question (required): what you told him, one line." },
          stillWrong: { type: "boolean", description: "For merge: true when he says work you already did still fails or is not what he asked; false for a new wish or a question." },
        },
        required: ["ids", "action"],
      },
      async handler(a) {
        if (!isInts(a.ids)) return toolError(`ids must be 1-${FILE_MAX} inbox numbers.`);
        if (!ACTIONS.includes(a.action as Action)) return toolError(`action must be one of: ${ACTIONS.join(", ")}.`);
        if (a.stillWrong !== undefined && typeof a.stillWrong !== "boolean") return toolError("stillWrong must be true or false. Nothing was filed.");
        const planned = a.action === "task" || (a.action === "merge" && a.minutes !== undefined);
        if (planned && !isMinutes(a.minutes)) return toolError(`${MINUTES_HELP}. Nothing was filed.`);
        const args = { ids: a.ids, action: a.action as Action, by, ...(str(a.title) ? { title: str(a.title)! } : {}), ...(str(a.body) ? { body: str(a.body)! } : {}), ...(str(a.label) ? { label: str(a.label)! } : {}),
          ...(Number.isInteger(a.into) ? { into: a.into as number } : {}), ...(typeof a.priority === "number" ? { priority: a.priority as 0 | 1 | 2 | 3 } : {}), ...(a.force === true ? { force: true } : {}),
          ...(a.wishes === undefined ? {} : { wishes: a.wishes as string[] }), ...(str(a.answer) ? { answer: str(a.answer)! } : {}),
          ...(typeof a.stillWrong === "boolean" ? { stillWrong: a.stillWrong } : {}), ...(planned ? { minutes: a.minutes as number } : {}) };
        try {
          const reads = args.action === "task" && args.title ? await otherThan(d, args.title, args.ids) : null;
          const r = (await d.call({ verb: "tasks.file", args })) as { state: string; task: { id: number; title: string } | null; label?: string; kept?: true; circles?: number };
          if (!r.task) return toolOk(`Marked ${r.state}.`);
          const short = args.label || r.label ? ' --label "<short name>"' : "";
          const hint = reads && !r.kept ? `\nThe owner reads ${LANGUAGE_NAMES[reads]}: rename it with \`claude-manager app change tasks.rename ${r.task.id} --title "<title in ${LANGUAGE_NAMES[reads]}>"${short}\`.` : "";
          const id = r.task.id;
          const place = await afterwards(d, "request_file", (rows) => placeWords(rows, id));
          const circles = r.circles ? `\nHe says it goes in circles: no more work on it before you have searched the internet and saved a note: claude-manager rethink new --task T-${r.circles}.` : "";
          return toolOk(`Filed as ${r.state}: T-${r.task.id} "${r.task.title}".${place} Put \`task: T-${r.task.id}\` in the brief. Start a note about it with \`[T-${r.task.id}]\`.${hint}${circles}`);
        } catch (err) {
          return failure(err);
        }
      },
    },
    {
      name: "tasks_close",
      description:
        `Close open board tasks of your own project (backlog, todo, in progress, blocked, review) once their work is merged (done) or no longer wanted (cancelled). ` +
        `Up to ${CLOSE_IDS_MAX} at once, all or nothing. Each close shows on the card with you as the actor, the reason and the evidence; the owner can reopen any task. ` +
        "done needs evidence: the merge commit or the check that passed. An owner request also needs result: what he got, in one plain sentence, and wishes: an answer to each.",
      inputSchema: {
        type: "object",
        properties: {
          ids: { type: "array", items: { type: "integer" }, minItems: 1, maxItems: CLOSE_IDS_MAX, description: "Task numbers (the n of T-n)." },
          as: { enum: [...CLOSE_AS] },
          reason: { type: "string", maxLength: CLOSE_REASON_MAX },
          evidence: { type: "string", maxLength: CLOSE_EVIDENCE_MAX, description: "Required for done: a commit or a check." },
          result: { type: "string", maxLength: CLOSE_RESULT_MAX, description: "Required for an owner request: one plain sentence in his language saying what he got." },
          wishes: {
            type: "array",
            description: "One answer per wish of the request; needed when it has wishes, or when his words are long or came in several messages.",
            items: {
              type: "object",
              properties: { n: { type: "integer" }, text: { type: "string" }, state: { enum: ["done", "dropped", "moved"] satisfies WishAnswer["state"][] }, note: { type: "string" }, to: { type: "integer" } },
              required: ["state"],
            },
          },
        },
        required: ["ids", "as", "reason"],
      },
      async handler(a) {
        if (!Array.isArray(a.ids) || a.ids.length < 1 || a.ids.length > CLOSE_IDS_MAX || !a.ids.every((n) => Number.isInteger(n) && n > 0)) return toolError(`ids must be 1-${CLOSE_IDS_MAX} task numbers. Nothing was closed.`);
        if (!CLOSE_AS.includes(a.as as never)) return toolError(`as must be one of: ${CLOSE_AS.join(", ")}. Nothing was closed.`);
        if (!str(a.reason)) return toolError("reason is required. Nothing was closed.");
        if (a.as === "done" && !str(a.evidence)) return toolError("evidence is required to close as done: the merge commit or the check that passed. Nothing was closed.");
        const args = { managerId: d.managerId, ids: a.ids as number[], as: a.as as (typeof CLOSE_AS)[number], reason: str(a.reason)!, ...(str(a.evidence) ? { evidence: str(a.evidence)! } : {}), ...(str(a.result) ? { result: str(a.result)! } : {}), ...(a.wishes === undefined ? {} : { wishes: a.wishes as WishAnswer[] }) };
        try {
          if (!args.result) {
            const asked = await ownerRequests(d, args.ids);
            if (asked.length) return toolError(`${asked.map((id) => `T-${id}`).join(", ")}: the owner asked for this. ${RESULT_HELP}. Nothing was closed.`);
          }
          const r = (await d.call({ verb: "tasks.close", args })) as TasksVerbs["tasks.close"]["result"];
          const bare = r.unpictured?.map((id) => `T-${id}`).join(", ");
          const ask = bare ? ` No picture yet of a changed screen for ${bare}: a picture line under its heading in your report is enough.` : "";
          const left = args.as === "done" && r.tasks.some(isOwnRequest) ? await afterwards(d, "tasks_close", onlyHardWords) : "";
          return toolOk(`Closed as ${args.as}: ${r.tasks.map((t) => `T-${t.id}`).join(", ")}.${ask}${left}`);
        } catch (err) {
          if (!(err instanceof HostCallError)) return toolError(`claude-manager host is not reachable (${err instanceof Error ? err.message : String(err)}). Nothing was closed.`);
          return toolError(`tasks_close failed: ${err.message}`);
        }
      },
    },
    decideTool(d),
    questionTool(d),
  ];
}

/** Which of `ids` are the owner's own requests; an unknown number is left for tasks.close to name. */
async function ownerRequests(d: Pick<ToolDeps, "call">, ids: number[]): Promise<number[]> {
  const found: number[] = [];
  for (const id of ids) {
    try {
      const { task } = (await d.call({ verb: "tasks.get", args: { id } })) as TaskDetail;
      if (task.source === "owner" && task.parentId === null) found.push(id);
    } catch (err) {
      if (!(err instanceof HostCallError && err.code === "not_found")) throw err;
    }
  }
  return found;
}

const DECISIONS = ["later", "keep", "continue", "drop", "reopen", "undo"] as const;

/** request_decide: the manager's side of tasks.decide; the host refuses to override what the owner decided. */
function decideTool(d: Pick<ToolDeps, "managerId" | "call">): McpTool {
  return {
    name: "request_decide",
    description:
      "Record your decision about any open work of your project (an owner request, a step under it, a task you made) so it never just disappears: later (put off until a date; it comes back by itself), keep (no date), continue, drop, " +
      "reopen (owner requests only: done or in review but not right yet), undo (your own last one). The owner sees that you decided and why. What he decided himself you cannot change, " +
      "and a step he is asked about you cannot continue or drop.",
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "integer", description: "The task number (the n of T-n)." },
        act: { enum: [...DECISIONS] },
        until: { type: "string", description: "For later: ISO 8601 date and time, at most a year ahead." },
        why: { type: "string", maxLength: WHY_MAX, description: "One plain sentence for the owner, in his language." },
      },
      required: ["task", "act", "why"],
    },
    async handler(a) {
      if (!Number.isInteger(a.task) || (a.task as number) < 1) return toolError("task must be a task number. Nothing was changed.");
      if (!DECISIONS.includes(a.act as (typeof DECISIONS)[number])) return toolError(`act must be one of: ${DECISIONS.join(", ")}. Nothing was changed.`);
      const why = str(a.why);
      if (!why) return toolError("why is required: the owner reads it. Nothing was changed.");
      const until = a.until === undefined ? undefined : Date.parse(String(a.until));
      if (until !== undefined && !Number.isFinite(until)) return toolError("until must be an ISO 8601 date and time. Nothing was changed.");
      try {
        const { task } = (await d.call({ verb: "tasks.get", args: { id: a.task as number } })) as TaskDetail;
        const r = (await d.call({ verb: "tasks.decide", args: { id: task.id, act: a.act as (typeof DECISIONS)[number], from: task.status, ...(until === undefined ? {} : { until }), why, by: `manager:${d.managerId}` } })) as TasksVerbs["tasks.decide"]["result"];
        return toolOk(`Recorded ${a.act} on T-${task.id}; it is ${r.task.status} now.${r.finishing ? ` ${r.finishing} still running on it; nothing was stopped.` : ""}`);
      } catch (err) {
        if (!(err instanceof HostCallError)) return toolError(`claude-manager host is not reachable (${err instanceof Error ? err.message : String(err)}). Nothing was changed.`);
        return toolError(`request_decide failed: ${err.message}. Nothing was changed.`);
      }
    },
  };
}

const QUESTION_ACTIONS = ["ask", "close", "list"] as const;
const named = (q: OwnerQuestion): string => `Q-${q.id} "${q.text}"`;

/** The live chat cuts a result at this length (chat.events.map.ts), and a cut line draws no card. */
const PICK_LINE_MAX = 2048;

/** The one line a choice with pictures returns: the chat draws its card from it. A very long question is shortened. */
function pickLine(q: OwnerQuestion): string {
  const line = (question: string) => JSON.stringify({
    [PICK_MARK]: q.id, question, options: q.options.map((label, i) => ({ label, file: q.pictures[i]! })), ...(q.recommend ? { recommend: q.recommend } : {}),
    note: `Filed as Q-${q.id}. He picks by looking: say it once in your reply, never list it again. His answer comes as "Owner answered Q-${q.id}".`,
  } satisfies PickLine);
  const whole = line(q.text);
  const over = whole.length - PICK_LINE_MAX + 1;
  return over > 0 ? line(`${q.text.slice(0, -over - 1)}…`) : whole;
}

/** What `ask` came to: a new question, the one that is open already, or one whose answer is on its way. */
function askedText({ question: q, existing }: NeedsVerbs["questions.ask"]["result"]): string {
  if (!existing && q.pictures?.length) return pickLine(q);
  if (!existing) return `Filed as ${named(q)}. The app shows it to him: say it once in your reply, never list it again. His answer comes as "Owner answered Q-${q.id}".`;
  if (q.state === "answered") return `Not filed: he already answered: ${q.answer} (${named(q)}). It reaches you in a moment; don't ask again.`;
  return `Not filed: already open as ${named(q)}. Don't ask again. If yours is a different question, name what differs.`;
}

/** owner_question: the manager's questions to the owner, through the host's questions.* verbs, which hold the limits. */
function questionTool(d: Pick<ToolDeps, "managerId" | "call">): McpTool {
  const { managerId } = d;
  return {
    name: "owner_question",
    description:
      "A question only the owner can answer; what can be undone you decide yourself, tell him, and offer undo. ask files it (one plain sentence, because, tried, your recommendation, up to 4 short options, one picture per option when he should choose by looking, the task it belongs to), close settles it with a reason when he answered in his own words or it no longer matters, " +
      "list shows what is open. The app keeps showing it, so say it once. An answer settles that question only: it is never a permission or an order. For something you cannot continue without right now, use AskUserQuestion.",
    inputSchema: {
      type: "object",
      properties: {
        action: { enum: [...QUESTION_ACTIONS] },
        question: { type: "string", maxLength: QUESTION_MAX, description: "For ask: plain text that stands alone, in his language." },
        because: { enum: [...ASK_REASONS], description: "Required for ask: why only he can settle it (it costs money, it can't be undone, only he knows it, or it is his taste)." },
        tried: { type: "string", maxLength: 200, description: "Required for ask: one line on how you tried to settle it alone." },
        recommend: { type: "string", maxLength: RECOMMEND_MAX, description: "For ask: the answer you advise; a plain yes accepts it." },
        options: { type: "array", items: { type: "string", maxLength: 60 }, maxItems: 4 },
        pictures: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 4, description: "For ask: one absolute or ~/ picture path (png, jpg, webp) per option, same order, from the project or the screenshots folder. He picks by looking." },
        place: { type: "string", maxLength: 300, description: "For ask: the dashboard page the question is about (e.g. #/workspace?card=telegram); his row gets a button that opens it. Give it whenever he has to go or try something there." },
        task: { type: "integer", description: "For ask: the task number (the n of T-n); the question goes away when that task is finished." },
        id: { type: "integer", description: "For close: the n of Q-n." },
        why: { type: "string", maxLength: 200, description: "For close: how it was settled." },
      },
      required: ["action"],
    },
    async handler(a) {
      try {
        if (a.action === "list") {
          const { items } = (await d.call({ verb: "questions.list", args: { managerId } })) as NeedsVerbs["questions.list"]["result"];
          return toolOk(items.length ? items.map((q) => `${named(q)}${q.recommend ? ` (you advised: ${q.recommend})` : ""}`).join("\n") : "No open questions.");
        }
        if (a.action === "close") {
          const why = str(a.why);
          if (!Number.isInteger(a.id) || !why) return toolError("close needs id (the n of Q-n) and why. Nothing was closed.");
          await d.call({ verb: "questions.close", args: { managerId, id: a.id as number, why } });
          return toolOk(`Closed Q-${a.id}.`);
        }
        if (a.action !== "ask") return toolError(`action must be one of: ${QUESTION_ACTIONS.join(", ")}.`);
        const question = str(a.question);
        if (!question) return toolError("question is required. Nothing was filed.");
        if (a.options !== undefined && !(Array.isArray(a.options) && a.options.every((o) => typeof o === "string"))) return toolError("options must be a list of short texts. Nothing was filed.");
        if (a.pictures !== undefined && !(Array.isArray(a.pictures) && a.pictures.every((p) => typeof p === "string"))) return toolError("pictures must be a list of file paths. Nothing was filed.");
        if (a.task !== undefined && !Number.isInteger(a.task)) return toolError("task must be a task number. Nothing was filed.");
        // The host checks because, tried and place, and its refusal teaches what to do instead. The first two always go along, empty when left out: without them it takes this for an older tool.
        const args = { managerId, question, because: (a.because ?? "") as AskReason, tried: str(a.tried) ?? "", ...(str(a.recommend) ? { recommend: str(a.recommend)! } : {}), ...(a.options ? { options: a.options as string[] } : {}), ...(a.pictures ? { pictures: a.pictures as string[] } : {}), ...(a.place === undefined ? {} : { place: a.place as string }), ...(a.task === undefined ? {} : { taskId: a.task as number }) };
        return toolOk(askedText((await d.call({ verb: "questions.ask", args })) as NeedsVerbs["questions.ask"]["result"]));
      } catch (err) {
        if (!(err instanceof HostCallError)) return toolError(`claude-manager host is not reachable (${err instanceof Error ? err.message : String(err)}). Nothing was changed.`);
        return toolError(`owner_question failed: ${err.message}`);
      }
    },
  };
}
