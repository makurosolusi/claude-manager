import type { WorkView } from "../board/work.state.ts";
import { isPermissionName } from "../browser/browser.permissions.text.ts";
import { leadTitle } from "../desktop/desktop.titles.ts";
import type { Act, DesktopNote } from "../desktop/desktop.types.ts";
import type { Approval } from "../host/approvals.ts";
import { cleanLine } from "../nodes/nodes.text.ts";
import type { PolicyRequest } from "../policy/policy.types.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import type { FinishAsk } from "../tasks/tasks.finish.ts";
import type { TaskStatus } from "../tasks/tasks.types.ts";
import type { ToolAsk } from "../toolbox/toolbox.asks.ts";
import { questionsOf, summarizeInput } from "../web/lib/approval.summary.ts";
import { askSay } from "../web/lib/browser.ask.words.ts";
import { gateQuestion } from "../web/lib/browser.hands.ts";
import { crashWords } from "../web/lib/host.words.ts";
import type { NeedAsk, NeedItem, NeedKind,NeedsView, OwnerQuestion, SayFacts } from "./needs.types.ts";
import { DESKTOP_NAME } from "../desktop/desktop.name.ts";

// The "Needs you" list, pure (docs/plans/improve-backbone.md §3): one item per thing that waits on the owner, in one order, equal
// approvals and paused chats folded into one card each, finished requests into one per manager, and what he put off left out. Every text is one plain line
// with secrets masked. A friend's words never enter it, only who asks. A text of the host itself also gets a code with its facts (`say`):
// the page has the same words for each code in its own language (src/web/lib/host.say.ts; test/host.say.test.ts holds the two together).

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
const TO_CHECK = "Finished, waits for your check.";

/** What he may do with a kind besides acting on it: put it off for a time, or dismiss it until it changes. */
export const PUT_OFF: Record<NeedKind, { later: boolean; dismiss: boolean }> = {
  approval: { later: false, dismiss: false },
  browser: { later: false, dismiss: false },
  desktop: { later: false, dismiss: false },
  question: { later: true, dismiss: true },
  crash: { later: false, dismiss: true },
  budget: { later: true, dismiss: false },
  friend: { later: true, dismiss: false },
  tool: { later: true, dismiss: false },
  job: { later: false, dismiss: true },
  finished: { later: true, dismiss: true },
};

const ORDER: readonly NeedKind[] = ["approval", "browser", "desktop", "question", "crash", "budget", "friend", "tool", "job", "finished"];
/** Kinds that are something gone wrong. */
const DANGER: ReadonlySet<NeedKind> = new Set<NeedKind>(["crash", "job"]);

export interface NeedsSources {
  /** Pending ones. */
  approvals: readonly Pick<Approval, "id" | "managerId" | "tool" | "kind" | "input" | "createdAt" | "expiresAt">[];
  /** Pending ones. */
  requests: readonly Pick<PolicyRequest, "id" | "managerId" | "reasons" | "createdAt">[];
  /** `agent`: whose browser it is, as `name` says it; null for the owner's own. `click`: the name of a held click; `asked`: a site's question. */
  browsers: readonly { id: string; managerId: string | null; name: string; agent: string | null; why: string; at: number; click?: string; asked?: { origin: string; wants: readonly string[] } }[];
  /** The open question or lost permission of Desktop (desktop.note.ts). */
  desktop?: (DesktopNote & { managerId: string | null }) | null;
  /** Open ones. */
  questions: readonly OwnerQuestion[];
  /** Tasks parked on him without a question of their own. */
  parked: readonly { id: number; managerId: string | null; title: string; status: TaskStatus; why: string | null; at: number }[];
  /** `resumes`: it goes on by itself at a known time. */
  chats: readonly { id: string; view: WorkView; resumes: boolean }[];
  /** `name` null: a linked device without one. */
  friends: readonly { id: string; name: string | null; at: number }[];
  /** Versions of agent-made tools that wait for his yes to reach every project. */
  tools: readonly (ToolAsk & { madeIn?: string })[];
  /** Jobs whose last run failed. `subject`: what it does, whole; it is masked first and cut then. */
  jobs: readonly { id: string; runId: string; subject: string; timeout: boolean; managerId: string | null; at: number }[];
  finished: readonly FinishAsk[];
  closed: NeedsView["closed"];
  partial: readonly NeedKind[];
  /** His questions about items, oldest first. */
  asks?: readonly NeedAsk[];
  picks?: NeedsView["picks"];
}

/** Questions of his shown with an item. */
const ASKS_SHOWN = 5;

const line = (s: string, max = LINE_MAX): string => cleanLine(redactSecrets(cleanLine(s, Infinity)), max);
const epoch = (iso: string): number => Date.parse(iso) || 0;
/** The code of a text of the host, with facts that went through `line` like the text itself. */
const say = (code: string, facts: SayFacts = {}): Pick<NeedItem, "say"> => ({ say: { code, facts } });

type Fact = Omit<NeedItem, "keys" | "kind" | "tone" | "canSnooze">;
/** One thing before folding; items with the same `group` become one card. */
interface Entry { item: NeedItem; group: string | null }

function entry(kind: NeedKind, f: Fact, group: string | null = null): Entry {
  return { item: { ...f, keys: [f.key], kind, tone: DANGER.has(kind) ? "danger" : "warning", canSnooze: PUT_OFF[kind].later }, group };
}

function approvalEntry(a: NeedsSources["approvals"][number]): Entry {
  const base = { key: `approval:${a.id}`, at: epoch(a.createdAt), managerId: a.managerId, taskId: null, ...(a.expiresAt ? { expiresAt: epoch(a.expiresAt) } : {}) };
  if (a.kind === "terminal") return entry("approval", { ...base, title: "Waiting in terminal", ...say("terminal-waits") });
  if (a.kind === "plan") return entry("approval", { ...base, title: "A plan waits for your yes", ...say("plan-waits") });
  if (a.kind === "question") {
    const asked = line(questionsOf(a)[0]?.question ?? "", TITLE_MAX);
    return entry("approval", { ...base, ...(asked ? { title: asked } : { title: "A question waits for your answer", ...say("question-waits") }) });
  }
  const what = line(summarizeInput(a.input));
  const tool = line(a.tool);
  return entry("approval", { ...base, title: `${tool} wants your approval`, ...say("tool-waits", { tool }), ...(what ? { detail: what } : {}) }, JSON.stringify([a.managerId, a.tool, a.input]));
}

function questionEntry(q: OwnerQuestion): Entry {
  return entry("question", {
    key: `question:${q.id}`, at: q.askedAt, managerId: q.managerId, taskId: q.taskId, title: line(q.text, TITLE_MAX), ...(PUSHES.test(q.text) ? { detail: NOT_A_PERMISSION, ...say("question-no-permission") } : {}),
    ...(q.options.length ? { options: q.options } : {}), ...(q.pictures.length ? { pictures: q.pictures } : {}), ...(q.place ? { place: q.place } : {}), ...(q.recommend ? { recommend: q.recommend } : {}),
  });
}

/** A chat that failed, or that only he can let go on; nothing for any other state. */
function chatEntry({ id, view, resumes }: NeedsSources["chats"][number]): Entry[] {
  const at = view.since ?? 0;
  const why = view.reason === "crash" ? crashWords(view.detail) : view.detail;
  const base = { at, managerId: id, taskId: null, ...(why ? { detail: line(why) } : {}) };
  if (view.state === "failed") {
    const said = view.reason === "turn-failed" ? { title: "The last turn failed", ...say("turn-failed") }
      : { title: "Stopped by an error", ...say("chat-stopped", { exit: view.reason === "crash" && view.detail ? line(view.detail) : null }) };
    return [entry("crash", { ...base, key: `crash:${id}:${at}`, ...said })];
  }
  if (view.state !== "paused" || resumes || (view.reason !== "budget" && view.reason !== "connection")) return [];
  const said = view.reason === "budget" ? { title: "Paused by budget", ...say("budget-paused", { chats: 1 }) } : { title: "No usable connection", ...say("no-connection", { chats: 1 }) };
  return [entry("budget", { key: `budget:${id}:${at}`, at, managerId: id, taskId: null, ...said }, `budget:${view.reason}`)];
}

function finishedEntry(f: FinishAsk): Entry {
  return entry("finished", { key: f.key, at: f.moved, managerId: f.managerId, taskId: f.id, title: line(f.title), detail: f.why, ...say("finished", { why: f.why }) }, `finished:${f.managerId ?? ""}`);
}

function browserEntry(b: NeedsSources["browsers"][number]): Entry {
  const agent = b.agent && line(b.agent);
  const base = { key: `browser:${b.id}:${b.at}`, at: b.at, managerId: b.managerId, taskId: null, title: `${line(b.name)} needs you` };
  if (b.click !== undefined) {
    const name = line(b.click);
    return entry("browser", { ...base, detail: gateQuestion(name), ...say("browser-click", { agent, name }) });
  }
  const wants = b.asked?.wants.filter(isPermissionName) ?? [];
  if (b.asked && wants.length) {
    const origin = line(b.asked.origin);
    return entry("browser", { ...base, detail: askSay(origin, wants), ...say("browser-ask", { agent, origin, wants: wants.join(",") }) });
  }
  const why = line(b.why);
  return entry("browser", { ...base, detail: why, ...say("browser", { agent, why }) });
}

/** The words of host.say.ts for what a Desktop question is about to do, and for the macOS permissions. */
const DESKTOP_VERB: Record<Act["verb"], string> = { click: "Click", drag: "Drag", scroll: "Scroll", type: "Type into", key: "Press", fill: "Fill in", hover: "Point at", draw: "Draw in", set: "Set", select: "Select text in", pick: "Choose in", choose: "Choose", window: "Close the window", file: "Use a file in", clear: "Clear all notifications" };
/** The verbs that need another word when nothing is named. */
const DESKTOP_BARE: Partial<Record<Act["verb"], string>> = { type: "Type", fill: "Type", hover: "Point", draw: "Draw", set: "Set a control", select: "Select text", pick: "Choose", window: "Close a window", file: "Use a file" };
const DESKTOP_GRANT: Record<string, string> = { ax: "Accessibility", screen: "Screen Recording" };

/** A name that is empty or only repeats the app's is left out, as in askTitle (src/server/desktop.say.ts). */
function desktopQuestion(verb: Act["verb"] | null, name: string, app: string, leads?: string): string {
  const led = leadTitle(leads, name, app, "en");
  if (led) return led;
  const word = verb ? DESKTOP_VERB[verb] : "Use";
  const own = name.trim().toLowerCase();
  if (own && own !== app.trim().toLowerCase()) return `${word} "${name}" in ${app}?`;
  return `${(verb && DESKTOP_BARE[verb]) || word} in ${app}?`;
}

function desktopEntry(n: NonNullable<NeedsSources["desktop"]>): Entry {
  const base = { key: `desktop:${n.id}`, at: n.at, managerId: n.managerId, taskId: null };
  const name = line(n.name);
  if (n.kind === "grant") {
    const lost = Object.hasOwn(DESKTOP_GRANT, name) ? { detail: `macOS turned off ${DESKTOP_GRANT[name]}.` } : {};
    return entry("desktop", { ...base, title: `${DESKTOP_NAME} needs a permission`, ...lost, ...say("desktop-grant", { which: name }) });
  }
  const agent = (n.agent && line(n.agent.name)) || null;
  const app = line(n.app);
  return entry("desktop", {
    ...base, title: `${agent ?? "An agent"} asks about this Mac`, detail: desktopQuestion(n.verb, name, app, n.leads),
    ...say("desktop-click", { agent, verb: n.verb ?? "other", name, app, ...(n.leads ? { leads: n.leads } : {}) }),
  });
}

/** A task parked on him, with no question filed; a finished one waits for his check. */
function parkedEntry(t: NeedsSources["parked"][number]): Entry {
  return entry("question", {
    key: `task:${t.id}`, at: t.at, managerId: t.managerId, taskId: t.id, title: line(t.title, TITLE_MAX), status: t.status,
    ...(t.why ? { detail: line(t.why) } : t.status === "review" ? { detail: TO_CHECK, ...say("task-to-check") } : {}), ...(t.status === "review" ? { review: true as const } : {}),
  });
}

function friendEntry(f: NeedsSources["friends"][number]): Entry {
  const name = f.name && line(f.name);
  return entry("friend", { key: `friend:${f.id}`, at: f.at, managerId: null, taskId: null, title: `${name ?? "A linked device"} asks for work`, ...say("friend-asks", { name }) });
}

/** The key names the content, so a new version or a changed one is another card. A site name is never masked and nothing is cut: his yes covers it. */
function toolEntry({ id, version, sha256, reach, purpose, at, madeIn }: NeedsSources["tools"][number]): Entry {
  return entry("tool", {
    key: `tool:${id}:${version}:${sha256.slice(0, 12)}`, at: epoch(at), managerId: null, taskId: null, title: `Let every project use ${id}?`, ...say("tool-share", { id }),
    tool: { id, version, sha256, reach: { ...reach, hosts: reach.hosts.map((h) => cleanLine(h, Infinity)) }, purpose: { en: line(purpose.en, Infinity), id: line(purpose.id, Infinity) }, ...(madeIn ? { madeIn: line(madeIn) } : {}) },
  });
}

function jobEntry(j: NeedsSources["jobs"][number]): Entry {
  const [head, code] = j.timeout ? ["Job timed out: ", "job-timeout"] : ["Job failed: ", "job-failed"];
  const title = line(`${head}${j.subject}`, JOB_MAX);
  return entry("job", { key: `job:${j.id}:${j.runId}`, at: j.at, managerId: j.managerId, taskId: null, title, ...say(code!, { job: title.slice(head!.length) }) });
}

function requestEntry(r: NeedsSources["requests"][number]): Entry {
  const why = line(r.reasons.at(-1) ?? "", TITLE_MAX);
  return entry("approval", { key: `policy:${r.id}`, at: epoch(r.createdAt), managerId: r.managerId ?? null, taskId: null, ...(why ? { title: why } : { title: "Policy change requested", ...say("policy-change") }) });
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
  if (first!.kind === "budget") return { ...card, title: `${first!.title}: ${items.length} chats`, ...say(first!.say!.code, { chats: items.length }) };
  const more = items.length - TITLES_MAX;
  return { ...card, title: `${items.length} requests look finished`, ...say("finished-many", { count: items.length }), detail: [...items.slice(0, TITLES_MAX).map((i) => i.title), ...(more > 0 ? [`+${more} more`] : [])].join("\n") };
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
    ...s.requests.map(requestEntry),
    ...s.browsers.map(browserEntry),
    ...(s.desktop ? [desktopEntry(s.desktop)] : []),
    ...s.questions.map(questionEntry),
    ...s.parked.map(parkedEntry),
    ...s.chats.flatMap(chatEntry),
    ...s.friends.map(friendEntry),
    ...s.tools.map(toolEntry),
    ...s.jobs.map(jobEntry),
    ...s.finished.map(finishedEntry),
  ];
  const until = (e: Entry) => snoozes.get(e.item.key) ?? 0;
  const items = cards(all.filter((e) => until(e) <= now)).map((item) => {
    const asks = (s.asks ?? []).filter((a) => item.keys.includes(a.key)).slice(-ASKS_SHOWN);
    return asks.length ? { ...item, asks } : item;
  });
  const laterItems = cards(all.filter((e) => until(e) > now && until(e) < DISMISSED))
    .map(({ keys, title, say: said }) => ({ keys, title, ...(said ? { say: said } : {}), until: Math.min(...keys.map((k) => snoozes.get(k)!)) })).sort((a, b) => a.until - b.until);
  return {
    at: now, count: items.length, items, later: laterItems.length, laterItems,
    partial: ORDER.filter((k) => s.partial.includes(k)), closed: s.closed, ...(s.picks?.length ? { picks: s.picks } : {}),
  };
}
