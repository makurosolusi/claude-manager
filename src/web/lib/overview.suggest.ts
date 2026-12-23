import type { Approval } from "../../host/approvals.ts";
import type { NeedItem, NeedKind, NeedsView } from "../../needs/needs.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";
import { acceptAnswer, typedAnswer } from "../../tasks/questions.detect.ts";
import { actionWords, groupLabels, requestDetails, warningOf } from "./approval.sentence.ts";
import { PLAN_IN_CHAT, planOf, questionsOf, riskOf, type AskQuestion } from "./approval.summary.ts";
import { BUDGET_ROUTE } from "./budget.model.ts";
import { hashHref } from "./hash.route.ts";
import type { NeedsState, OwnerAnswer } from "./needs.store.ts";
import { settingsHref } from "./settings.routes.ts";
import { clockAt } from "./workspace.dock.read.ts";

// The "Needs you" list as rows with buttons: what each host item (needs.build.ts) offers the owner. Pure, fixed rules, no model.

/** What a button does; every id of a grouped card is answered by itself, and never with "always". */
export type NeedAct =
  | { kind: "answer"; id: number; answer: string }
  | { kind: "approve"; ids: string[]; allow: boolean; message?: string }
  | { kind: "policy"; ids: string[]; allow: boolean }
  | { kind: "run"; job: string }
  | { kind: "resume"; chat: string }
  | { kind: "close"; ids: number[] }
  | { kind: "accept"; task: number }
  | { kind: "back"; task: number; note: string };
export interface NeedButton { label: string; act: NeedAct; /** The manager recommends this answer. */ best?: boolean; /** It cannot be undone: it takes two presses. */ twice?: boolean }
export interface NeedRow {
  item: NeedItem;
  /** What an approval does, in a sentence, in place of the host's own title. */
  title?: string;
  /** Everything an approval asks for, under Details; `shown`: open, because the title does not say what it does. */
  details?: string;
  shown?: boolean;
  warning?: string;
  buttons: NeedButton[];
  /** The question his own words can answer; `open`: the field shows at once, because no button says it all. */
  field?: { id: number; open: boolean };
  /** A question a chat stands still for, answered with its own form. */
  ask?: { approval: string; questions: AskQuestion[] };
  /** The text of a plan or a policy change. */
  what?: string;
  /** Where it can be seen; `jump`: in the chat itself, at the question. */
  link?: { label: string; href: string; jump?: boolean };
  /** The finished task that Send back, with his words, returns to the team. */
  back?: number;
  /** The finished requests behind a grouped card, for Show. */
  tasks?: { id: number; title: string }[];
  /** Requests the host's card counts but does not name. */
  unnamed?: number;
}

export interface RowInputs {
  chats: readonly Pick<ManagerRow, "id" | "cwd" | "status" | "exit">[];
  approvals: readonly Approval[];
  requests: readonly RequestView[];
  /** Where a task opens (the Tasks tab of this chat). */
  taskHref: (stepId: string) => string;
}

/** The ids behind an item's keys of one word: "approval:a1" gives "a1". */
const idsOf = (i: NeedItem, word: string): string[] => i.keys.flatMap((k) => (k.startsWith(`${word}:`) ? [k.slice(word.length + 1)] : []));
/** An id without the time or run after its last colon ("browser:<id>:<at>"). */
const stem = (id: string): string => id.slice(0, id.lastIndexOf(":"));

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** What he could answer to `i`: its options, or Yes and No; the recommended one is marked, and joins them when it is neither. */
function answersOf(i: NeedItem): { label: string; answer: string; best: boolean }[] {
  const plain = !i.options?.length && acceptAnswer({ text: i.title, recommend: null, options: [] }) !== null;
  const options = i.options?.length ? i.options : plain ? ["Yes", "No"] : [];
  const best = i.recommend && (options.find((o) => same(o, i.recommend!)) ?? (plain ? typedAnswer({ text: i.title, recommend: null, options }, i.recommend) : null) ?? i.recommend);
  return (best && !options.includes(best) ? [best, ...options] : options).map((o) => ({ label: o, answer: o, best: o === best }));
}

const requestLines = (r: RequestView): string => r.changes.map((c) => `${c.row}.${c.capability}: ${c.before ?? "unknown"} → ${c.decision} (${riskOf(c)} risk)`).join("\n");
const KEEP_PLANNING = "The owner wants you to keep planning. Revise the plan and ask again.";

function approvalRow(item: NeedItem, x: RowInputs, link: NeedRow["link"]): NeedRow {
  const requests = x.requests.filter((r) => r.status === "pending" && idsOf(item, "policy").includes(r.id));
  if (requests.length) {
    const act = (allow: boolean): NeedAct => ({ kind: "policy", ids: requests.map((r) => r.id), allow });
    return { item, what: requests.map(requestLines).join("\n"), buttons: [{ label: "Approve", act: act(true) }, { label: "Deny", act: act(false) }], link: link ?? { label: "Open", href: hashHref("/managers/needs-you") } };
  }
  const all = x.approvals.filter((a) => a.status === "pending" && idsOf(item, "approval").includes(a.id));
  const [a] = all;
  if (!a) return { item, buttons: [], link }; // not read yet: nothing is approved unseen
  if (a.kind === "terminal") return { item, buttons: [], link: { label: "Open terminal", href: hashHref(`/managers/${encodeURIComponent(a.managerId)}`) } };
  if (a.kind === "question") {
    const questions = questionsOf(a);
    return { item, title: questions[0]?.question, buttons: [], ask: { approval: a.id, questions }, link }; // whole, so the form need not say it again
  }
  const act = (allow: boolean, message?: string): NeedAct => ({ kind: "approve", ids: all.map((y) => y.id), allow, ...(message ? { message } : {}) });
  if (a.kind === "plan") {
    const plan = planOf(a);
    return plan === PLAN_IN_CHAT ? { item, buttons: [], link } : { item, what: plan, buttons: [{ label: "Approve plan", act: act(true) }, { label: "Keep planning", act: act(false, KEEP_PLANNING) }], link };
  }
  // The host groups equal requests only (needs.build.ts), so the words of one are the words of all.
  const words = actionWords(a);
  const { allow, deny } = groupLabels(words, all.length);
  return {
    item, title: words.title, details: requestDetails(a.input), shown: words.neutral, warning: warningOf(words),
    buttons: [{ label: allow, act: act(true), ...(words.twice ? { twice: true } : {}) }, { label: deny, act: act(false) }], link,
  };
}

/** The row of one item: its buttons and where it can be seen. */
export function needRow(item: NeedItem, x: RowInputs): NeedRow {
  const chat = x.chats.find((c) => c.id === item.managerId);
  const inChat: NeedRow["link"] = item.managerId ? { label: "Open", href: hashHref("/workspace", { root: chat?.cwd, chat: item.managerId }), jump: true } : undefined;
  switch (item.kind) {
    case "approval": return approvalRow(item, x, inChat);
    case "question": {
      const [id] = idsOf(item, "question").map(Number);
      if (!id) { // a task parked on him, with no question filed
        const link = { label: "Open", href: x.taskHref(`T-${item.taskId}`) };
        return item.review && item.taskId ? { item, buttons: [{ label: "Accept", best: false, act: { kind: "accept", task: item.taskId } }], back: item.taskId, link } : { item, buttons: [], link };
      }
      const answers = answersOf(item);
      return { item, buttons: answers.map((a) => ({ label: a.label, best: a.best, act: { kind: "answer", id, answer: a.answer } })), field: { id, open: answers.length < 2 }, link: inChat };
    }
    case "browser": return { item, buttons: [], link: { label: "Take over", href: hashHref("/browser", { session: stem(idsOf(item, "browser")[0] ?? "") }) } };
    case "crash": {
      const down = chat?.status === "suspended" || chat?.status === "exited";
      return { item, buttons: down ? [{ label: "Resume", act: { kind: "resume", chat: chat.id } }] : [], link: inChat && { ...inChat, jump: false } };
    }
    case "budget": return { item, buttons: [], link: chat?.exit?.reason === "connection" || /connection/i.test(item.title)
      ? { label: "Open Connections", href: settingsHref("claude-code") } : { label: "Open budget", href: hashHref(BUDGET_ROUTE) } };
    case "friend": return { item, buttons: [], link: { label: "Open", href: hashHref("/inbox", { show: "needs" }) } };
    case "job": {
      const id = stem(idsOf(item, "job")[0] ?? "");
      return { item, buttons: [{ label: "Run again", act: { kind: "run", job: id } }], link: { label: "Open", href: hashHref(`/jobs/${id}`) } };
    }
    case "finished": {
      const ids = idsOf(item, "finished").map((k) => Number(stem(k)));
      // The card's detail names the first few, one per line in the order of the keys; the rest are a number.
      const titles = ids.length === 1 ? [item.title] : (item.detail?.split("\n") ?? []).filter((t) => !/^\+\d+ more$/.test(t));
      const tasks = titles.slice(0, ids.length).map((title, n) => ({ id: ids[n]!, title }));
      return { item, buttons: [{ label: ids.length > 1 ? `Close ${ids.length}` : "Close", act: { kind: "close", ids } }], tasks, unnamed: ids.length - tasks.length };
    }
  }
}

/** The ids ("T-12") of the finished requests that wait for his look. */
export const finishedIds = (view: NeedsView | null): Set<string> => new Set((view?.items ?? []).filter((i) => i.kind === "finished").flatMap((i) => idsOf(i, "finished").map((k) => `T-${stem(k)}`)));

export interface AcceptAll { answers: (OwnerAnswer & { question: string; /** The host's word under it: an answer is no permission. */ note?: string })[]; /** Questions with nothing to say yes to; they stay open. */ left: number }
/** What "yes to all" answers, of one chat or of all of them: the rule of the host's "ya semua". */
export function acceptAll(view: NeedsView | null, chat?: string): AcceptAll {
  const questions = (view?.items ?? []).filter((i) => i.kind === "question" && (!chat || i.managerId === chat));
  const answers = questions.flatMap((i) => {
    const [id] = idsOf(i, "question").map(Number);
    const answer = id ? acceptAnswer({ text: i.title, recommend: i.recommend ?? null, options: i.options ?? [] }) : null;
    return id && answer ? [{ id, answer, question: i.title, ...(i.detail ? { note: i.detail } : {}) }] : [];
  });
  return { answers, left: questions.length - answers.length };
}

const SOURCE: Record<NeedKind, string> = {
  approval: "approvals", question: "questions", browser: "browsers", crash: "stopped chats", budget: "paused chats", friend: "friends' requests", job: "jobs", finished: "finished requests",
};
const listed = (words: readonly string[]) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

/** The one line beside or in place of the list: how old it is, or which sources nobody could read. "All clear" only when that is known; null: nothing to add. */
export function needsNote({ view, error, fresh, allClear, count }: NeedsState): string | null {
  if (allClear) return "All clear. Nothing waits on you.";
  if (!view) return error ? "Couldn't check what waits on you." : "Checking what waits on you…";
  const old = fresh ? "" : `${count ? "This list is" : "Nothing waited on you"} as of ${clockAt(view.at)}.`;
  const missing = view.partial.length ? `Couldn't check ${listed(view.partial.map((k) => SOURCE[k]))}.` : "";
  return [old, missing].filter(Boolean).join(" ") || null;
}
