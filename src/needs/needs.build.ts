import type { WorkView } from "../board/work.state.ts";
import type { Approval } from "../host/approvals.ts";
import { cleanLine } from "../nodes/nodes.text.ts";
import type { PolicyRequest } from "../policy/policy.types.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import type { FinishAsk } from "../tasks/tasks.finish.ts";
import type { TaskStatus } from "../tasks/tasks.types.ts";
import { questionsOf, summarizeInput } from "../web/lib/approval.summary.ts";
import { crashWords } from "../web/lib/host.words.ts";
import type { NeedItem, NeedKind, NeedsView, OwnerQuestion } from "./needs.types.ts";

// The "Needs you" list, pure (docs/plans/improve-backbone.md §3): one item per thing that waits on the owner, in one order, equal
// approvals, paused chats and finished requests folded into one card each, and what he put off left out. Every text is one plain line
// with secrets masked. A friend's words never enter it, only who asks.

const TITLE_MAX = 300;
const LINE_MAX = 200;
/** A failed job: its agent and the start of its brief. */
const JOB_MAX = 120;
/** Titles named in the finished card; the rest are counted. */
const TITLES_MAX = 5;
/** `until` of a dismissed key: it never ends, and the key changes when the thing does. */
export const DISMISSED = Number.MAX_SAFE_INTEGER;

/** The answer settles the question only (`answerTurn`), which these questions could make him forget. */
const PUSHES = /\b(?:(?:di|nge|me|mem)-?)?(?:push|deploy|release|rilis|publish|publikasikan|terbitkan|merge|tag)\b/i;
export const NOT_A_PERMISSION = "Your answer does not allow a push or release by itself.";
/** Under the title of a finished request he has to look at. */
const TO_CHECK = "Finished. Check it, then accept it or send it back.";

/** What he may do with a kind besides acting on it: put it off for a time, or dismiss it until it changes. */
export const PUT_OFF: Record<NeedKind, { later: boolean; dismiss: boolean }> = {
  approval: { later: false, dismiss: false },
  browser: { later: false, dismiss: false },
  question: { later: true, dismiss: true },
  crash: { later: false, dismiss: true },
  budget: { later: true, dismiss: false },
  friend: { later: true, dismiss: false },
  job: { later: false, dismiss: true },
  finished: { later: true, dismiss: true },
};

const ORDER: readonly NeedKind[] = ["approval", "browser", "question", "crash", "budget", "friend", "job", "finished"];
/** Kinds that are something gone wrong. */
const DANGER: ReadonlySet<NeedKind> = new Set<NeedKind>(["crash", "job"]);

export interface NeedsSources {
  /** Pending ones. */
  approvals: readonly Pick<Approval, "id" | "managerId" | "tool" | "kind" | "input" | "createdAt" | "expiresAt">[];
  /** Pending ones. */
  requests: readonly Pick<PolicyRequest, "id" | "managerId" | "reasons" | "createdAt">[];
  browsers: readonly { id: string; managerId: string | null; name: string; why: string; at: number }[];
  /** Open ones. */
  questions: readonly OwnerQuestion[];
  /** Tasks parked on him without a question of their own. */
  parked: readonly { id: number; managerId: string | null; title: string; status: TaskStatus; why: string | null; at: number }[];
  /** `resumes`: it goes on by itself at a known time. */
  chats: readonly { id: string; view: WorkView; resumes: boolean }[];
  friends: readonly { id: string; name: string; at: number }[];
  /** Jobs whose last run failed. `subject`: what it does, whole; it is masked first and cut then. */
  jobs: readonly { id: string; runId: string; subject: string; timeout: boolean; managerId: string | null; at: number }[];
  finished: readonly FinishAsk[];
  closed: NeedsView["closed"];
  partial: readonly NeedKind[];
}

const line = (s: string, max = LINE_MAX): string => cleanLine(redactSecrets(cleanLine(s, Infinity)), max);
const epoch = (iso: string): number => Date.parse(iso) || 0;

type Fact = Omit<NeedItem, "keys" | "kind" | "tone" | "canSnooze">;
/** One thing before folding; items with the same `group` become one card. */
interface Entry { item: NeedItem; group: string | null }

function entry(kind: NeedKind, f: Fact, group: string | null = null): Entry {
  return { item: { ...f, keys: [f.key], kind, tone: DANGER.has(kind) ? "danger" : "warning", canSnooze: PUT_OFF[kind].later }, group };
}

function approvalEntry(a: NeedsSources["approvals"][number]): Entry {
  const base = { key: `approval:${a.id}`, at: epoch(a.createdAt), managerId: a.managerId, taskId: null, ...(a.expiresAt ? { expiresAt: epoch(a.expiresAt) } : {}) };
  if (a.kind === "terminal") return entry("approval", { ...base, title: "Waiting in terminal" });
  if (a.kind === "plan") return entry("approval", { ...base, title: "A plan waits for your yes" });
  if (a.kind === "question") return entry("approval", { ...base, title: line(questionsOf(a)[0]?.question ?? "", TITLE_MAX) || "A question waits for your answer" });
  const what = line(summarizeInput(a.input));
  return entry("approval", { ...base, title: `${line(a.tool)} wants your approval`, ...(what ? { detail: what } : {}) }, JSON.stringify([a.managerId, a.tool, a.input]));
}

function questionEntry(q: OwnerQuestion): Entry {
  return entry("question", {
    key: `question:${q.id}`, at: q.askedAt, managerId: q.managerId, taskId: q.taskId, title: line(q.text, TITLE_MAX), ...(PUSHES.test(q.text) ? { detail: NOT_A_PERMISSION } : {}),
    ...(q.options.length ? { options: q.options } : {}), ...(q.recommend ? { recommend: q.recommend } : {}),
  });
}

/** A chat that failed, or that only he can let go on; nothing for any other state. */
function chatEntry({ id, view, resumes }: NeedsSources["chats"][number]): Entry[] {
  const at = view.since ?? 0;
  const why = view.reason === "crash" ? crashWords(view.detail) : view.detail;
  const base = { at, managerId: id, taskId: null, ...(why ? { detail: line(why) } : {}) };
  if (view.state === "failed") return [entry("crash", { ...base, key: `crash:${id}:${at}`, title: view.reason === "turn-failed" ? "The last turn failed" : "Stopped by an error" })];
  if (view.state !== "paused" || resumes || (view.reason !== "budget" && view.reason !== "connection")) return [];
  return [entry("budget", { key: `budget:${id}:${at}`, at, managerId: id, taskId: null, title: view.reason === "budget" ? "Paused by budget" : "No usable connection" }, `budget:${view.reason}`)];
}

function finishedEntry(f: FinishAsk): Entry {
  return entry("finished", { key: f.key, at: f.moved, managerId: f.managerId, taskId: f.id, title: line(f.title), detail: f.why }, "finished");
}

/** One card for `items` of one group, oldest first; every key stays on it, so each is still answered or put off by itself. */
function fold(items: readonly NeedItem[]): NeedItem {
  const [first] = items;
  if (items.length === 1) return first!;
  const keys = items.flatMap((i) => i.keys);
  const same = <K extends "managerId" | "taskId">(k: K) => (items.every((i) => i[k] === first![k]) ? first![k] : null);
  const card = { ...first!, keys, managerId: same("managerId"), taskId: same("taskId") };
  if (first!.kind === "approval") {
    const ends = items.flatMap((i) => i.expiresAt ?? []);
    return { ...card, ...(ends.length ? { expiresAt: Math.min(...ends) } : {}) };
  }
  if (first!.kind === "budget") return { ...card, title: `${first!.title}: ${items.length} chats` };
  const more = items.length - TITLES_MAX;
  return { ...card, title: `${items.length} requests look finished`, detail: [...items.slice(0, TITLES_MAX).map((i) => i.title), ...(more > 0 ? [`+${more} more`] : [])].join("\n") };
}

/** Folds and orders: by kind, then oldest first. */
function cards(entries: readonly Entry[]): NeedItem[] {
  const groups = Map.groupBy([...entries].sort((a, b) => a.item.at - b.item.at), (e) => e.group ?? e.item.key);
  return [...groups.values()].map((g) => fold(g.map((e) => e.item))).sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.at - b.at);
}

/** The list at `now`. `snoozes`: key to when it comes back (`DISMISSED` = with the next change). */
export function buildNeeds(s: NeedsSources, snoozes: ReadonlyMap<string, number>, now: number): NeedsView {
  const all: Entry[] = [
    ...s.approvals.map(approvalEntry),
    ...s.requests.map((r) => entry("approval", { key: `policy:${r.id}`, at: epoch(r.createdAt), managerId: r.managerId ?? null, taskId: null, title: line(r.reasons.at(-1) ?? "", TITLE_MAX) || "Policy change requested" })),
    ...s.browsers.map((b) => entry("browser", { key: `browser:${b.id}:${b.at}`, at: b.at, managerId: b.managerId, taskId: null, title: `${line(b.name)} needs you`, detail: line(b.why) })),
    ...s.questions.map(questionEntry),
    ...s.parked.map((t) => entry("question", { key: `task:${t.id}`, at: t.at, managerId: t.managerId, taskId: t.id, title: line(t.title, TITLE_MAX), ...(t.why ? { detail: line(t.why) } : t.status === "review" ? { detail: TO_CHECK } : {}), ...(t.status === "review" ? { review: true as const } : {}) })),
    ...s.chats.flatMap(chatEntry),
    ...s.friends.map((f) => entry("friend", { key: `friend:${f.id}`, at: f.at, managerId: null, taskId: null, title: `${line(f.name)} asks for work` })),
    ...s.jobs.map((j) => entry("job", { key: `job:${j.id}:${j.runId}`, at: j.at, managerId: j.managerId, taskId: null, title: line(`${j.timeout ? "Job timed out" : "Job failed"}: ${j.subject}`, JOB_MAX) })),
    ...s.finished.map(finishedEntry),
  ];
  const until = (e: Entry) => snoozes.get(e.item.key) ?? 0;
  const items = cards(all.filter((e) => until(e) <= now));
  const laterItems = cards(all.filter((e) => until(e) > now && until(e) < DISMISSED))
    .map(({ keys, title }) => ({ keys, title, until: Math.min(...keys.map((k) => snoozes.get(k)!)) })).sort((a, b) => a.until - b.until);
  return {
    at: now, count: items.length, items, later: laterItems.length, laterItems,
    partial: ORDER.filter((k) => s.partial.includes(k)), closed: s.closed,
  };
}
