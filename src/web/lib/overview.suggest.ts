import type { Approval } from "../../host/approvals.ts";
import type { NeedItem, NeedKind, NeedsView } from "../../needs/needs.types.ts";
import type { PickOption } from "../../needs/pick.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";
import { acceptAnswer, typedAnswer } from "../../tasks/questions.detect.ts";
import type { TaskStatus } from "../../tasks/tasks.types.ts";
import type { ShareAct } from "../../tools/tools.types.ts";
import { currentLang, words } from "../../lang/lang.ts";
import { KEEP_PLANNING } from "./approval.codes.ts";
import { actionWords, groupLabels,requestDetails, warningOf } from "./approval.sentence.ts";
import { PLAN_IN_CHAT, planOf, questionsOf, riskOf, type AskQuestion } from "./approval.summary.ts";
import { BUDGET_ROUTE } from "./budget.model.ts";
import { centralHref, isCentralRow } from "./central.ts";
import { fmtInt } from "./format.ts";
import { hashHref, parseHash, withParams } from "./hash.route.ts";
import type { NeedsState, OwnerAnswer } from "./needs.store.ts";
import { REQUEST_WORDS } from "./requests.words.ts";
import { settingsHref } from "./settings.routes.ts";
import { SHARE_SAY, shareLines } from "./tools.share.words.ts";
import { clockAt } from "./workspace.dock.read.ts";
import { DESKTOP_NAME } from "../../desktop/desktop.name.ts";

/** The two buttons of a plan, for the approval card and the row alike. */
export const PLAN_SAY = words({ approve: "Approve plan", keep: "Keep planning" }, { approve: "Setujui rencana", keep: "Lanjutkan merencanakan" });

/** The English `yes` and `no` are also what is sent as the answer. */
const SAY = words(
  {
    yes: "Yes", no: "No", approve: "Approve", deny: "Deny", open: "Open", terminal: "Open terminal", takeOver: "Take over", openDesktop: `Open ${DESKTOP_NAME}`, answer: "Answer", resume: "Resume",
    connections: "Open Connections", budget: "Open budget", again: "Run again", close: (n: number) => (n > 1 ? `Close ${n}` : "Close"),
    unknown: "unknown", risk: (risk: string) => `${risk} risk`,
    source: { approval: "approvals", question: "questions", browser: "browsers", desktop: DESKTOP_NAME, crash: "stopped chats", budget: "paused chats", friend: "friends' requests", tool: "new tools", job: "jobs", finished: "finished requests" },
    listed: (names: readonly string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`),
    clear: "All clear. Nothing waits on you.", failed: "Couldn't check what waits on you.", checking: "Checking what waits on you…",
    old: (count: number, at: string) => `${count ? "This list is" : "Nothing waited on you"} as of ${at}.`, missing: (names: string) => `Couldn't check ${names}.`,
  },
  {
    yes: "Ya", no: "Tidak", approve: "Setujui", deny: "Tolak", open: "Buka", terminal: "Buka terminal", takeOver: "Ambil alih", openDesktop: `Buka ${DESKTOP_NAME}`, answer: "Jawab", resume: "Lanjutkan",
    connections: "Buka Connections", budget: "Buka Budget", again: "Jalankan lagi", close: (n) => (n > 1 ? `Tutup ${fmtInt(n)}` : "Tutup"),
    unknown: "tidak diketahui", risk: (risk) => `risiko ${({ low: "rendah", medium: "sedang", high: "tinggi" } as Record<string, string>)[risk] ?? risk}`,
    source: { approval: "persetujuan", question: "pertanyaan", browser: "browser", desktop: DESKTOP_NAME, crash: "chat yang terhenti", budget: "chat yang dijeda", friend: "permintaan teman", tool: "tool baru", job: "pekerjaan terjadwal", finished: "permintaan yang selesai" },
    listed: (names) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} dan ${names.at(-1)}`),
    clear: "Semua beres. Tidak ada yang menunggu Anda.", failed: "Tidak bisa memeriksa apa yang menunggu Anda.", checking: "Memeriksa apa yang menunggu Anda…",
    old: (count, at) => `${count ? "List ini" : "Tidak ada yang menunggu Anda"} per ${at}.`, missing: (names) => `Tidak bisa memeriksa ${names}.`,
  },
);

// The "Needs you" list as rows with buttons: what each host item (needs.build.ts) offers the owner. Pure, fixed rules, no model.

/** What a button does; every id of a grouped card is answered by itself, and never with "always". */
export type NeedAct =
  | { kind: "answer"; id: number; answer: string }
  | { kind: "approve"; ids: string[]; allow: boolean; message?: string }
  | { kind: "policy"; ids: string[]; allow: boolean }
  | { kind: "run"; job: string }
  | ({ kind: "share" } & ShareAct)
  | { kind: "resume"; chat: string }
  | { kind: "close"; ids: number[] }
  | { kind: "accept"; task: number }
  | { kind: "back"; task: number; note: string }
  /** A step he was asked to try: done, or with the team again. `from`: its status as listed. */
  | { kind: "did"; task: number; from: TaskStatus }
  | { kind: "notyet"; task: number; from: TaskStatus; note: string };
export interface NeedButton { label: string; act: NeedAct; /** The manager recommends this answer. */ best?: boolean; /** The main button, with no recommendation. */ main?: boolean; /** It cannot be undone: it takes two presses. */ twice?: boolean }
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
  /** The options of a question that have a picture each. */
  pick?: PickOption[];
  /** The href of the page a question is about. */
  place?: string;
  /** The text of a plan or a policy change. */
  what?: string;
  /** What a tool does; `short`: cut, when it is long. */
  purpose?: { whole: string; short?: string };
  /** The project a tool was made in, as a sentence. */
  madeIn?: string;
  /** Sentences under the title, in place of the host's detail. */
  lines?: string[];
  /** Where it can be seen; `jump`: in the chat itself, at the question. */
  link?: { label: string; href: string; jump?: boolean };
  /** The finished task that Send back, with his words, returns to the team. */
  back?: number;
  /** The step that "Not yet", with or without words, returns to the team. */
  notYet?: { task: number; from: TaskStatus };
  /** The finished requests behind a grouped card, for Show. */
  tasks?: { id: number; title: string }[];
  /** Requests the host's card counts but does not name. */
  unnamed?: number;
}

export interface RowInputs {
  chats: readonly (Pick<ManagerRow, "id" | "cwd" | "status" | "exit"> & Partial<Pick<ManagerRow, "central" | "agent">>)[];
  approvals: readonly Approval[];
  requests: readonly RequestView[];
  /** Where a task opens (the Tasks tab of this chat). */
  taskHref: (stepId: string) => string;
}

/** A card cuts a purpose longer than PURPOSE_CUT_OVER to PURPOSE_SHOWN letters until he asks for all of it, so a cut never hides only a little. Sites are never cut: his yes covers each one. */
const PURPOSE_SHOWN = 160;
const PURPOSE_CUT_OVER = 240;

/** The ids behind an item's keys of one word: "approval:a1" gives "a1". */
const idsOf = (i: NeedItem, word: string): string[] => i.keys.flatMap((k) => (k.startsWith(`${word}:`) ? [k.slice(word.length + 1)] : []));
/** An id without the time or run after its last colon ("browser:<id>:<at>"). */
const stem = (id: string): string => id.slice(0, id.lastIndexOf(":"));

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** What he could answer to `i`: its options, or Yes and No; the recommended one is marked, and joins them when it is neither. */
function answersOf(i: NeedItem): { label: string; answer: string; best: boolean }[] {
  const plain = !i.options?.length && acceptAnswer({ text: i.title, recommend: null, options: [] }) !== null;
  const { yes, no } = SAY("en");
  const t = SAY();
  const options = i.options?.length ? i.options : plain ? [yes, no] : [];
  const best = i.recommend && (options.find((o) => same(o, i.recommend!)) ?? (plain ? typedAnswer({ text: i.title, recommend: null, options }, i.recommend) : null) ?? i.recommend);
  const shown = (o: string) => (!plain ? o : o === yes ? t.yes : o === no ? t.no : o);
  return (best && !options.includes(best) ? [best, ...options] : options).map((o) => ({ label: shown(o), answer: o, best: o === best }));
}

const requestLines = (r: RequestView): string => r.changes.map((c) => `${c.row}.${c.capability}: ${c.before ?? SAY().unknown} → ${c.decision} (${SAY().risk(riskOf(c))})`).join("\n");

function approvalRow(item: NeedItem, x: RowInputs, link: NeedRow["link"]): NeedRow {
  const requests = x.requests.filter((r) => r.status === "pending" && idsOf(item, "policy").includes(r.id));
  if (requests.length) {
    const act = (allow: boolean): NeedAct => ({ kind: "policy", ids: requests.map((r) => r.id), allow });
    return { item, what: requests.map(requestLines).join("\n"), buttons: [{ label: SAY().approve, act: act(true) }, { label: SAY().deny, act: act(false) }], link: link ?? { label: SAY().open, href: hashHref("/managers/needs-you") } };
  }
  const all = x.approvals.filter((a) => a.status === "pending" && idsOf(item, "approval").includes(a.id));
  const [a] = all;
  if (!a) return { item, buttons: [], link }; // not read yet: nothing is approved unseen
  if (a.kind === "terminal") return { item, buttons: [], link: { label: SAY().terminal, href: hashHref(`/managers/${encodeURIComponent(a.managerId)}`) } };
  if (a.kind === "question") {
    const questions = questionsOf(a);
    return { item, title: questions[0]?.question, buttons: [], ask: { approval: a.id, questions }, link }; // whole, so the form need not say it again
  }
  const act = (allow: boolean, message?: string): NeedAct => ({ kind: "approve", ids: all.map((y) => y.id), allow, ...(message ? { message } : {}) });
  if (a.kind === "plan") {
    const plan = planOf(a);
    return plan === PLAN_IN_CHAT ? { item, buttons: [], link } : { item, what: plan, buttons: [{ label: PLAN_SAY().approve, act: act(true) }, { label: PLAN_SAY().keep, act: act(false, KEEP_PLANNING) }], link };
  }
  // The host groups equal requests only (needs.build.ts), so the words of one are the words of all.
  const words = actionWords(a);
  const { allow, deny } = groupLabels(words, all.length);
  return {
    item, title: words.title, details: requestDetails(a.input), shown: words.neutral, warning: warningOf(words),
    buttons: [{ label: allow, act: act(true), ...(words.twice ? { twice: true } : {}) }, { label: deny, act: act(false) }], link,
  };
}

/** The page a question is about. A Workspace address without a chat gets the chat that asks, so its cards are the ones he sees. */
function placeHref(place: string, chat: RowInputs["chats"][number] | undefined): string {
  const route = parseHash(place);
  return chat && route.path === "/workspace" && !route.params.get("chat") ? withParams(route, { root: chat.cwd, chat: chat.id }) : place;
}

/** The row of one item: its buttons and where it can be seen. */
export function needRow(item: NeedItem, x: RowInputs): NeedRow {
  const chat = x.chats.find((c) => c.id === item.managerId);
  const t = SAY();
  const chatHref = (id: string) => (isCentralRow(chat) ? centralHref(id) : hashHref("/workspace", { root: chat?.cwd, chat: id }));
  const inChat: NeedRow["link"] = item.managerId ? { label: t.open, href: chatHref(item.managerId), jump: true } : undefined;
  switch (item.kind) {
    case "approval": return approvalRow(item, x, inChat);
    case "question": {
      const [id] = idsOf(item, "question").map(Number);
      if (!id) { // a task parked on him, with no question filed
        const link = { label: t.open, href: x.taskHref(`T-${item.taskId}`) };
        const { taskId: task, status: from } = item;
        if (item.review && task) return { item, buttons: [{ label: REQUEST_WORDS().act.accept, best: false, act: { kind: "accept", task } }], back: task, link };
        // A host older than the page sends no status: nothing to act from.
        return task && from ? { item, buttons: [{ label: REQUEST_WORDS().step.done, main: true, act: { kind: "did", task, from } }], notYet: { task, from }, link } : { item, buttons: [], link };
      }
      const answers = answersOf(item);
      const pick = item.pictures && item.pictures.length === item.options?.length ? item.options.map((label, n) => ({ label, file: item.pictures![n]! })) : undefined;
      return { item, ...(pick ? { pick } : {}), ...(item.place ? { place: placeHref(item.place, chat) } : {}), buttons: answers.map((a) => ({ label: a.label, best: a.best, act: { kind: "answer", id, answer: a.answer } })), field: { id, open: answers.length < 2 }, link: inChat };
    }
    case "browser": return { item, buttons: [], link: { label: item.say?.code === "browser-click" || item.say?.code === "browser-ask" ? t.answer : t.takeOver, href: hashHref("/browser", { session: stem(idsOf(item, "browser")[0] ?? "") }) } };
    case "desktop": return { item, buttons: [], link: { label: item.say?.code === "desktop-click" ? t.answer : t.openDesktop, href: hashHref("/desktop") } };
    case "crash": {
      const down = chat?.status === "suspended" || chat?.status === "exited";
      return { item, buttons: down ? [{ label: t.resume, act: { kind: "resume", chat: chat.id } }] : [], link: inChat && { ...inChat, jump: false } };
    }
    case "budget": return { item, buttons: [], link: chat?.exit?.reason === "connection" || /connection/i.test(item.title)
      ? { label: t.connections, href: settingsHref("claude-code") } : { label: t.budget, href: hashHref(BUDGET_ROUTE) } };
    case "friend": return { item, buttons: [], link: { label: t.open, href: hashHref("/inbox", { show: "needs" }) } };
    case "tool": {
      const ask = item.tool;
      if (!ask) return { item, buttons: [] };
      const say = SHARE_SAY();
      const act = (action: "approve" | "refuse"): NeedAct => ({ kind: "share", action, id: ask.id, version: ask.version, sha256: ask.sha256 });
      const purpose = ask.purpose[currentLang()];
      return {
        item, lines: shareLines(ask.reach),
        purpose: { whole: purpose, ...(purpose.length > PURPOSE_CUT_OVER ? { short: `${purpose.slice(0, PURPOSE_SHOWN).trimEnd()}…` } : {}) },
        ...(ask.madeIn ? { madeIn: say.madeIn(ask.madeIn) } : {}),
        buttons: [{ label: say.yes, main: true, act: act("approve") }, { label: say.no, act: act("refuse") }],
        link: { label: t.open, href: hashHref("/tools", { tool: `toolbox/${ask.id}` }) },
      };
    }
    case "job": {
      const id = stem(idsOf(item, "job")[0] ?? "");
      return { item, buttons: [{ label: t.again, act: { kind: "run", job: id } }], link: { label: t.open, href: hashHref(`/jobs/${id}`) } };
    }
    case "finished": {
      const ids = idsOf(item, "finished").map((k) => Number(stem(k)));
      // The card's detail names the first few, one per line in the order of the keys; the rest are a number.
      const titles = ids.length === 1 ? [item.title] : (item.detail?.split("\n") ?? []).filter((t) => !/^\+\d+ more$/.test(t));
      const tasks = titles.slice(0, ids.length).map((title, n) => ({ id: ids[n]!, title }));
      return { item, buttons: [{ label: t.close(ids.length),act: { kind: "close", ids } }], tasks, unnamed: ids.length - tasks.length };
    }
    // A kind from a newer host: its plain words, and its chat when it has one.
    default: return { item, buttons: [], link: inChat };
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

/** The one line beside or in place of the list: how old it is, or which sources nobody could read. "All clear" only when that is known; null: nothing to add. */
export function needsNote({ view, error, fresh, allClear, count }: NeedsState): string | null {
  const t = SAY();
  if (allClear) return t.clear;
  if (!view) return error ? t.failed : t.checking;
  const old = fresh ? "" : t.old(count, clockAt(view.at));
  const source: Record<NeedKind, string> = t.source;
  const missing = view.partial.length ? t.missing(t.listed(view.partial.map((k) => source[k] ?? k))) : "";
  return [old, missing].filter(Boolean).join(" ") || null;
}
