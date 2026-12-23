import { normalizeText } from "../brain/brain.score.ts";
import { CliError } from "../cli.error.ts";
import type { NeedsVerbs, OwnerQuestion } from "../needs/needs.types.ts";
import { cleanLine } from "../nodes/nodes.text.ts";
import { acceptAnswer, QUESTION_MAX, typedAnswer } from "../tasks/questions.detect.ts";
import type { CallbackGrant, TelegramCallbacks } from "./telegram.contracts.ts";
import { createRedactor } from "./telegram.redact.ts";
import type { OutItem, TgButton } from "./telegram.types.ts";

// A manager's filed question on Telegram (docs/plans/improve-backbone.md §2): its message with one button per answer, the "ya semua"
// list with one Confirm, and what a press does. A button's target holds ids only; the answer is read from the open question at the press,
// so an old button answers nothing and no answer text is stored in telegram.db.

/** A question may wait for days, so its buttons do too. */
const QUESTION_TTL_MS = 7 * 24 * 60 * 60_000;
const NAME_MAX = 60;
const YES_NO = ["yes", "no"];
const YES_NO_LABELS = ["Yes", "No"];
/** His whole message, without case and punctuation. */
const YES_TO_ALL = new Set(["ya semua", "ya semuanya", "iya semua", "iya semuanya", "setuju semua", "setuju semuanya", "yes to all", "yes all", "yes to all of them"]);
export const SETTLED = "Already settled elsewhere; nothing was changed.";
/** Telegram makes "/stop" in any text a link that sends it in his name; an invisible joiner after the slash prevents that. */
const COMMAND_RE = /(?<![\w/<>])\/(?=\w{1,12}(?![\w/]))/g;
const NO_COMMAND = `/${String.fromCharCode(0x2060)}`;

/** Masks what leaves outside the outbox: button labels and changed messages. Default: the known secret shapes. */
export type Redact = (text: string) => string;
export const redactShapes: Redact = createRedactor(() => []);

/** The private-use characters, MD_MARK (telegram.text.ts) among them: it turns Markdown on. */
const PRIVATE_USE_RE = /\p{Co}/gu;

/** Text of others as one plain line that can start no message format, no second line and no command. */
const line = (s: string, max = QUESTION_MAX) => cleanLine(s.replace(PRIVATE_USE_RE, ""), max).replace(COMMAND_RE, NO_COMMAND);

/** The answers a question offers as buttons; none for a free-text one. */
const choicesOf = (q: OwnerQuestion): string[] => (q.options.length ? q.options : acceptAnswer({ ...q, recommend: null }) ? YES_NO : []);

export interface QuestionNoticeDeps {
  nameOf: (managerId: string) => string;
  issue: TelegramCallbacks["issue"];
  redact: Redact;
  /** The chat his messages go to; null or absent = not known. */
  target?: () => string | null;
}

/** The outbox's key of a question's message: sent once, and the mark that he got it. */
export const questionKey = (id: number): string => `question:${id}`;
export const isQuestionKey = (dedupe: string): boolean => dedupe.startsWith("question:");

/** The message for one filed question. Not urgent: nothing stands still without the answer. */
export function questionNotice(q: OwnerQuestion, d: QuestionNoticeDeps): Omit<OutItem, "kind"> {
  const name = line(d.nameOf(q.managerId), NAME_MAX);
  const choices = choicesOf(q);
  const best = q.recommend === null ? null : typedAnswer({ text: q.text, options: choices, recommend: null }, q.recommend);
  const target = d.target?.() ?? q.managerId;
  const lines = [`${name} asks: ${line(q.text)}`, ...(q.recommend ? [`Recommended: ${line(q.recommend)}`] : [])];
  if (!choices.length) lines.push(target === q.managerId ? "Just reply here in your own words." : `Answer it in the chat ${name}; messages here go to ${line(d.nameOf(target), NAME_MAX)}.`);
  const buttons = choices.map((c, i): TgButton => ({
    text: `${d.redact(line(q.options.length ? c : YES_NO_LABELS[i]!))}${c === best ? " (recommended)" : ""}`,
    callback_data: d.issue("question.answer", `${q.managerId}#${q.id}#${i}`, QUESTION_TTL_MS),
  }));
  return { text: lines.join("\n"), urgent: false, dedupe: questionKey(q.id), ...(buttons.length ? { buttons: q.options.length ? buttons.map((b) => [b]) : [buttons] } : {}) };
}

/** True when his whole message says yes to everything. */
export const isYesToAll = (text: string): boolean => !text.includes("?") && YES_TO_ALL.has(normalizeText(text));

/** The open questions of a chat with the answer each would get, and one Confirm for exactly these. */
export function allNotice(managerId: string, open: readonly OwnerQuestion[], d: Pick<QuestionNoticeDeps, "nameOf" | "issue">, ttlMs: number): OutItem {
  const given = open.filter((q) => acceptAnswer(q) !== null);
  const left = open.filter((q) => acceptAnswer(q) === null).map((q) => `• ${line(q.text)}`);
  const head = `${line(d.nameOf(managerId), NAME_MAX)} has ${open.length} open questions.`;
  if (!given.length) return { kind: "other", urgent: true, text: [`${head} None has a recommended answer, so choose yourself:`, ...left].join("\n") };
  const lines = [`${head} Confirm sends these answers:`, ...given.flatMap((q, i) => [`${i + 1}. ${line(q.text)}`, `   Answer: ${line(acceptAnswer(q)!)}`]), ...(left.length ? ["Left out, they need your own choice:", ...left] : [])];
  const confirm = { text: `Confirm ${given.length} answer${given.length === 1 ? "" : "s"}`, callback_data: d.issue("question.all", `${managerId}#${given.map((q) => q.id).join(",")}`, ttlMs) };
  return { kind: "other", urgent: true, text: lines.join("\n"), buttons: [[confirm]] };
}

type QuestionVerb = "questions.list" | "questions.answer";
type Call = <V extends QuestionVerb>(verb: V, args: NeedsVerbs[V]["args"]) => Promise<NeedsVerbs[V]["result"]>;

/** A redeemed `question.answer` or `question.all`: answers what is still open of the shown questions; returns the line for the message. */
export async function answerPressed(g: Pick<CallbackGrant, "action" | "target">, by: string, call: Call): Promise<string> {
  const [managerId = "", idList = "", choice] = g.target.split("#");
  const ids = idList.split(",").map(Number);
  try {
    const { items: open } = await call("questions.list", { managerId });
    const answers = open.filter((q) => ids.includes(q.id)).flatMap((q) => {
      const answer = g.action === "question.all" ? acceptAnswer(q) : choicesOf(q)[Number(choice)];
      return answer ? [{ id: q.id, answer }] : [];
    });
    if (!answers.length) return SETTLED;
    const { items } = await call("questions.answer", { answers, by });
    if (g.action === "question.answer") return `Answered: ${line(items[0]!.answer!)}`;
    return `Answered: ${items.length} question${items.length === 1 ? "" : "s"}.${items.length < ids.length ? " The rest was already settled elsewhere." : ""}`;
  } catch (err) {
    // 409: another channel was first; 404: the chat is gone. Neither is a failure for him.
    if (err instanceof CliError && (err.reason === "conflict" || err.reason === "not_found")) return SETTLED;
    throw err;
  }
}
