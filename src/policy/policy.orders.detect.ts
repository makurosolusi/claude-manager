// Which caps (push, control) a prompt the owner typed orders (v2.0.0): explicit English/Indonesian imperatives only
// ("push ke origin", "buat release", "izinkan edit", "sleep on"). Conservative by design: questions, negations,
// hypotheticals, long or quoted text and anything the host or Claude Code delivered order nothing. Pure, node-free.
import { BRAIN_NOTICE } from "../brain/brain.inject.ts";
import { splitReply } from "../tasks/reply.line.ts";
import { APP_MARK } from "./policy.orders.delivered.ts";
import { ORDER_CAPS, type OrderCap } from "./policy.orders.ts";

/** Longer prompts are specs or pasted text, where an action word is far more often a mention than an order. */
export const ORDER_PROMPT_MAX_CHARS = 600;
/** A sub-clause with more words than this is a description ("push notifications are broken on iOS ..."), not an order. */
const PART_MAX_WORDS = 8;

/**
 * Every turn the host itself writes as a user message (src/host) starts with APP_MARK: `RegistryDelivery.deliver` puts it
 * on, whoever wrote the text, and records the turn (policy.orders.delivered.ts); a first turn with the brain summary prepended carries the brain header and BRAIN_NOTICE (brain.inject.ts).
 */
const HOST_MARKERS = [APP_MARK, "# project brain (claude-manager)", BRAIN_NOTICE.toLowerCase()];
/**
 * Claude Code also fires UserPromptSubmit for turns no human typed (hooks docs, checked 2026-11-29): a background
 * subagent's completion notification, a message from another session, a scheduled task or `/loop` iteration. Their
 * exact wrapping is undocumented, so any prompt that opens with a tag, holds a known wrapper tag, or is a slash
 * command orders nothing.
 */
const MACHINE_RE = /^\s*<[a-z][\w-]*[\s>/]|<(?:task-notification|agent-message|cross-session|teammate-message|system-reminder|command-name)/i;

const PUSH_VERBS = new Set(["push", "release", "rilis", "publish", "publikasikan", "terbitkan", "deploy"]);
/** Control: a lead word of its own, a change verb with a policy object ("ubah matrix"), "sleep on/off", "set ... allow". */
const CONTROL_LEAD = new Set(["policy", "permission", "permissions", "izin", "izinkan", "perizinan"]);
const CHANGE = new Set(["ubah", "change", "update", "edit", "ganti", "set"]);
const CONTROL_OBJECT = new Set(["policy", "permission", "permissions", "matrix", "izin", "perizinan"]);
const CONTROL_WORDS = new Set([...CONTROL_OBJECT, "izinkan", "sleep"]);
const TOOLS = new Set(["git", "gh", "npm", "bun", "yarn", "pnpm", "pr"]);
const RUN = new Set(["jalankan", "run", "lakukan", "do", "execute", "eksekusi"]);
const MAKE = new Set(["buat", "buatkan", "bikin", "bikinkan", "create", "make", "cut"]);
const ARTICLES = new Set(["a", "an", "the", "new", "baru", "sebuah"]);
const FILLERS = new Set([
  "please", "pls", "plz", "tolong", "silakan", "silahkan", "ok", "oke", "okay", "okey", "ya", "yes", "yep", "yup", "sure",
  "go", "ahead", "gas", "lanjut", "now", "sekarang", "langsung", "juga", "also", "just", "coba", "boleh", "you", "can",
  "may", "kamu", "feel", "free", "to", "sip", "mantap", "siap", "and", "dan",
]);
/** After the verb, these make it a noun or a report ("release notes look good", "policy is broken"), not an order. */
const NOT_ORDER_NEXT = new Set([
  "notes", "note", "is", "are", "was", "were", "has", "have", "had", "looks", "look", "failed", "fails", "works", "worked",
  "berhasil", "gagal", "sudah", "udah", "tadi", "conflict", "conflicts", "sort", "script", "candidate", "notification",
  "notifications", "back", "button", "request",
]);
const NEGATION_RE = /\b(?:jangan|jgn|tidak|tdk|tak|ga|gak|nggak|ngga|enggak|belum|bukan|dont|do not|never|not|no|without|tanpa|stop|cancel|batal|batalkan|avoid|skip|hindari)\b/;
/** Conditions and deferrals cover the whole sentence: "if CI is green, push", "push after CI passes", "wait for CI, then push". */
const HYPOTHETICAL_RE = /\b(?:if|kalau|kalo|jika|bila|apabila|seandainya|andai|whether|unless|when|kapan|maybe|mungkin|perhaps|wait|tunggu|hold|nanti|later|besok|tomorrow|after|once|before|until|setelah|sesudah|habis|abis|sampai|sebelum)\b/;
/** Up to this length a negation or deferral anywhere voids every order in the prompt ("stop. push", "jangan. push"). */
export const ORDER_SHORT_MAX_CHARS = 200;
/**
 * Pasted content, stripped before detection: `<pasted_content …>` blocks, fenced code (an unclosed fence runs to the
 * end), and lines that look like a shell, a quote, a diff, a heading or a prompt (`$ `, `> `, `+`, `#`, `PS>`, `user@host:`).
 */
const PASTED_RE = /<pasted_content\b[^>]*>[\s\S]*?(?:<\/pasted_content[^>]*>|$)|```[\s\S]*?(?:```|$)/gi;
const PASTED_LINE_RE = /^[ \t]*(?:\$ |> |\+|#|PS[^\n>]*>|[\w.-]+@[\w.-]+:).*$/gm;
export const stripPasted = (text: string): string => text.replace(PASTED_RE, "\n.\n").replace(PASTED_LINE_RE, ".");
const QUESTION_START_RE = /^(?:apakah|apa|sudahkah|bisakah|bolehkah|haruskah|kenapa|mengapa|bagaimana|gimana|can|could|would|will|should|shall|do|does|did|is|are|was|were|have|has|had|why|how|what|which|who|where)\b/;

/** The caps a sub-clause orders, from its leading words; [] when it doesn't open with an imperative. */
function partCaps(part: string): OrderCap[] {
  const ws = part.split(/\s+/).map((w) => w.replace(/^[^\w-]+|[^\w-]+$/g, "")).filter(Boolean);
  if (!ws.length || ws.length > PART_MAX_WORDS) return [];
  let i = 0;
  while (i < ws.length && FILLERS.has(ws[i]!)) i++;
  if (RUN.has(ws[i] ?? "")) i++;
  while (TOOLS.has(ws[i] ?? "")) i++;
  const lead = ws[i] ?? "", next = ws[i + 1] ?? "", rest = ws.slice(i + 1);
  if (NOT_ORDER_NEXT.has(next)) return [];
  if (PUSH_VERBS.has(lead)) return ["push"];
  if (MAKE.has(lead)) {
    let j = i + 1;
    while (ARTICLES.has(ws[j] ?? "")) j++;
    return ws[j] === "release" ? ["push"] : [];
  }
  if (CONTROL_LEAD.has(lead)) return ["control"];
  if (lead === "sleep" && (next === "on" || next === "off")) return ["control"];
  if (CHANGE.has(lead) && (rest.some((w) => CONTROL_OBJECT.has(w)) || (lead === "set" && rest.includes("allow")))) return ["control"];
  return [];
}

/**
 * True when the prompt is a turn the host or Claude Code delivered, not one the owner typed. Host markers count
 * anywhere; the slash-command and tag checks run after pasted content is dropped, so a paste in front of the owner's
 * own words doesn't hide them.
 */
export function isDeliveredPrompt(prompt: string): boolean {
  const words = splitReply(prompt).text; // a reply's quote is not this turn's text
  const low = words.toLowerCase();
  const own = words.replace(PASTED_RE, "");
  return own.trimStart().startsWith("/") || MACHINE_RE.test(own) || HOST_MARKERS.some((m) => low.includes(m));
}

/** Lowercased prompt text without pasted content, quoted text, backticks or apostrophes. */
const flatten = (text: string): string =>
  stripPasted(text).replace(/"[^"]*"|“[^”]*”/g, " . ").replace(/`/g, "").toLowerCase().replace(/['’]/g, "");

const CLAUSE_SPLIT_RE = /,|\s(?:but|tapi|tetapi|namun|kecuali|except)\s/;

/**
 * The caps `prompt` explicitly orders, in ORDER_CAPS order; [] when unsure. A sentence that is a question (a `?`, or a
 * question word first) or a hypothetical or deferral (`if`, `kalau`, `when`, `after`, `setelah`) orders nothing; a clause
 * with a negation (`jangan`, `don't`, `belum`) orders nothing, and in a short prompt (ORDER_SHORT_MAX_CHARS) a negation
 * or deferral anywhere voids every order ("stop. push"). Each `and`/`dan`/`lalu`/`then` part must open with the verb,
 * after fillers ("tolong", "please", "go ahead and"), a run word ("jalankan git push") or a make word ("buat release").
 * Pasted content, quoted text and a leading reply block are dropped first, so the length limits count his own words.
 */
export function detectOrder(prompt: string): OrderCap[] {
  const text = splitReply(prompt).text.trim();
  if (!text || text.length > ORDER_PROMPT_MAX_CHARS || isDeliveredPrompt(text)) return [];
  const flat = flatten(text);
  if (flat.length <= ORDER_SHORT_MAX_CHARS && (NEGATION_RE.test(flat) || HYPOTHETICAL_RE.test(flat))) return [];
  const found = new Set<OrderCap>();
  for (const sentence of flat.match(/[^.!?\n;]+[.!?\n;]*/g) ?? []) {
    const s = sentence.trim();
    if (s.includes("?") || QUESTION_START_RE.test(s) || HYPOTHETICAL_RE.test(s)) continue;
    for (const clause of s.replace(/[.!\n;]+$/, "").split(CLAUSE_SPLIT_RE)) {
      if (NEGATION_RE.test(clause)) continue;
      for (const part of clause.split(/\s(?:and|dan|lalu|then|terus|kemudian|&|\+)\s/)) for (const c of partCaps(part.trim())) found.add(c);
    }
  }
  return ORDER_CAPS.filter((c) => found.has(c));
}

/**
 * The caps a negated clause names: "jangan push dulu", "don't push yet", "stop release", "jangan ubah policy". Callers
 * drop turns the host delivered first (`wasDelivered`); a marker in the text hides nothing here. Pasted and quoted text
 * are dropped, and so is a leading reply or matter block.
 */
export function detectRevoke(prompt: string): OrderCap[] {
  const found = new Set<OrderCap>();
  for (const clause of flatten(splitReply(prompt).text).split(/[.!?\n;]/).flatMap((s) => s.split(CLAUSE_SPLIT_RE))) {
    if (!NEGATION_RE.test(clause)) continue;
    for (const w of clause.split(/\s+/)) {
      const k = w.replace(/^[^\w-]+|[^\w-]+$/g, "");
      if (PUSH_VERBS.has(k)) found.add("push");
      else if (CONTROL_WORDS.has(k)) found.add("control");
    }
  }
  return ORDER_CAPS.filter((c) => found.has(c));
}
