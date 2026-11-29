// Which owner-only actions a prompt the owner typed orders (v1.0.0): explicit English/Indonesian imperatives only
// ("push ke origin", "push dan buat release", "go ahead and deploy"). Conservative by design: questions, negations,
// hypotheticals, long or quoted text and anything the host or Claude Code delivered order nothing. Pure, node-free.
import { BRAIN_NOTICE } from "../brain/brain.inject.ts";
import { ORDER_ACTIONS, type OrderAction } from "./policy.orders.ts";
import { isRemoteName } from "./policy.orders.scope.ts";

/** Longer prompts are specs or pasted text, where an action word is far more often a mention than an order. */
export const ORDER_PROMPT_MAX_CHARS = 600;
/** A sub-clause with more words than this is a description ("push notifications are broken on iOS ..."), not an order. */
const PART_MAX_WORDS = 8;

/**
 * Turns the host writes as user messages (src/host): notes, policy answers, crash/takeover turns and worker resumes all
 * start with `[claude-manager]` (workers.control.ts PREFIX, host.policy.ts, crash.recovery.ts, host.brain.inject.ts);
 * a first turn with the brain summary prepended carries the brain header and BRAIN_NOTICE (brain.inject.ts).
 */
const HOST_MARKERS = ["[claude-manager]", "# project brain (claude-manager)", BRAIN_NOTICE.toLowerCase()];
/**
 * Claude Code also fires UserPromptSubmit for turns no human typed (hooks docs, checked 2026-11-29): a background
 * subagent's completion notification, a message from another session, a scheduled task or `/loop` iteration. Their
 * exact wrapping is undocumented, so any prompt that opens with a tag, holds a known wrapper tag, or is a slash
 * command orders nothing.
 */
const MACHINE_RE = /^\s*<[a-z][\w-]*[\s>/]|<(?:task-notification|cross-session|teammate-message|system-reminder|command-name)/i;

const VERBS: Record<string, OrderAction> = {
  push: "push", release: "release", rilis: "release", publish: "publish", publikasikan: "publish", terbitkan: "publish",
  deploy: "deploy", merge: "merge",
};
const TOOLS = new Set(["git", "gh", "npm", "bun", "yarn", "pnpm", "pr"]);
const RUN = new Set(["jalankan", "run", "lakukan", "do", "execute", "eksekusi"]);
const MAKE = new Set(["buat", "buatkan", "bikin", "bikinkan", "create", "make", "cut"]);
const ARTICLES = new Set(["a", "an", "the", "new", "baru", "sebuah"]);
const FILLERS = new Set([
  "please", "pls", "plz", "tolong", "silakan", "silahkan", "ok", "oke", "okay", "okey", "ya", "yes", "yep", "yup", "sure",
  "go", "ahead", "gas", "lanjut", "now", "sekarang", "langsung", "juga", "also", "just", "coba", "boleh", "you", "can",
  "may", "kamu", "feel", "free", "to", "sip", "mantap", "siap", "and", "dan",
]);
/** After the verb, these make it a noun or a report ("release notes look good", "merge conflict resolved"), not an order. */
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
 * Pasted content, stripped before detection (M6): `<pasted_content …>` blocks, fenced code (an unclosed fence runs to
 * the end), and lines that look like a shell, a quote, a diff, a heading or a prompt (`$ `, `> `, `+`, `#`, `PS>`,
 * `user@host:`).
 */
const PASTED_RE = /<pasted_content\b[^>]*>[\s\S]*?(?:<\/pasted_content[^>]*>|$)|```[\s\S]*?(?:```|$)/gi;
const PASTED_LINE_RE = /^[ \t]*(?:\$ |> |\+|#|PS[^\n>]*>|[\w.-]+@[\w.-]+:).*$/gm;
const stripPasted = (text: string): string => text.replace(PASTED_RE, "\n.\n").replace(PASTED_LINE_RE, ".");
/** "push ke origin" / "push to origin": the remote the owner named; branch-like words are not remotes. */
const REMOTE_RE = /\bpush\b[^.!?\n;,]*?\s(?:ke|to)\s+([a-z0-9_][\w.-]*)(?![\w.:/@-])/;
const NOT_REMOTE = new Set(["main", "master", "develop", "dev", "trunk", "branch", "remote", "server", "repo", "production", "prod", "staging", "it", "the", "a"]);
/** Action words a negated clause revokes (M3), tags included. */
const ACTION_WORDS: Record<string, OrderAction> = { tag: "tags", tags: "tags" };
const QUESTION_START_RE = /^(?:apakah|apa|sudahkah|bisakah|bolehkah|haruskah|kenapa|mengapa|bagaimana|gimana|can|could|would|will|should|shall|do|does|did|is|are|was|were|have|has|had|why|how|what|which|who|where)\b/;

/** The action a sub-clause orders, from its leading words; null when it doesn't open with an imperative. */
function partAction(part: string): OrderAction[] {
  const ws = part.split(/\s+/).map((w) => w.replace(/^[^\w-]+|[^\w-]+$/g, "")).filter(Boolean);
  if (!ws.length || ws.length > PART_MAX_WORDS) return [];
  let i = 0;
  while (i < ws.length && FILLERS.has(ws[i]!)) i++;
  if (RUN.has(ws[i] ?? "")) i++;
  while (TOOLS.has(ws[i] ?? "")) i++;
  let action: OrderAction | undefined = VERBS[ws[i] ?? ""];
  if (!action && MAKE.has(ws[i] ?? "")) {
    let j = i + 1;
    while (ARTICLES.has(ws[j] ?? "")) j++;
    if (VERBS[ws[j] ?? ""] === "release") action = "release";
  }
  if (!action || NOT_ORDER_NEXT.has(ws[i + 1] ?? "")) return [];
  const tags = action === "push" && ws.slice(i + 1).some((w) => /^(?:--)?(?:follow-)?tags?$/.test(w));
  return tags ? ["push", "tags"] : [action];
}

/**
 * True when the prompt is a turn the host or Claude Code delivered, not one the owner typed. Host markers count
 * anywhere; the slash-command and tag checks run after pasted content is dropped, so a paste in front of the owner's
 * own words doesn't hide them.
 */
export function isDeliveredPrompt(prompt: string): boolean {
  const low = prompt.toLowerCase();
  const own = prompt.replace(PASTED_RE, "");
  return own.trimStart().startsWith("/") || MACHINE_RE.test(own) || HOST_MARKERS.some((m) => low.includes(m));
}

/** Lowercased prompt text without pasted content, quoted text, backticks or apostrophes. */
const flatten = (text: string): string =>
  stripPasted(text).replace(/"[^"]*"|“[^”]*”/g, " . ").replace(/`/g, "").toLowerCase().replace(/['’]/g, "");

const CLAUSE_SPLIT_RE = /,|\s(?:but|tapi|tetapi|namun|kecuali|except)\s/;

/**
 * The owner-only actions `prompt` explicitly orders, in ORDER_ACTIONS order; [] when unsure. A sentence that is a
 * question (a `?`, or a question word first) or a hypothetical or deferral (`if`, `kalau`, `when`, `after`, `setelah`)
 * orders nothing; a clause with a negation (`jangan`, `don't`, `belum`) orders nothing, and in a short prompt
 * (ORDER_SHORT_MAX_CHARS) a negation or deferral anywhere voids every order ("stop. push"). Each `and`/`dan`/`lalu`/
 * `then` part must open with the verb, after fillers ("tolong", "please", "go ahead and"), a run word ("jalankan git
 * push"), or a make word for a release ("buat release"). Pasted content and quoted text are dropped first.
 */
export function detectOrder(prompt: string): OrderAction[] {
  const text = prompt.trim();
  if (!text || text.length > ORDER_PROMPT_MAX_CHARS || isDeliveredPrompt(text)) return [];
  const flat = flatten(text);
  if (flat.length <= ORDER_SHORT_MAX_CHARS && (NEGATION_RE.test(flat) || HYPOTHETICAL_RE.test(flat))) return [];
  const found = new Set<OrderAction>();
  for (const sentence of flat.match(/[^.!?\n;]+[.!?\n;]*/g) ?? []) {
    const s = sentence.trim();
    if (s.includes("?") || QUESTION_START_RE.test(s) || HYPOTHETICAL_RE.test(s)) continue;
    for (const clause of s.replace(/[.!\n;]+$/, "").split(CLAUSE_SPLIT_RE)) {
      if (NEGATION_RE.test(clause)) continue;
      for (const part of clause.split(/\s(?:and|dan|lalu|then|terus|kemudian|&|\+)\s/)) for (const a of partAction(part.trim())) found.add(a);
    }
  }
  return ORDER_ACTIONS.filter((a) => found.has(a));
}

/** The remote a push order names ("push ke origin", "push to upstream main"), lowercased; undefined when none. */
export function detectRemote(prompt: string): string | undefined {
  const r = REMOTE_RE.exec(flatten(prompt))?.[1];
  return r && !NOT_REMOTE.has(r) && isRemoteName(r) ? r : undefined;
}

/**
 * The actions a negated clause names (M3): "jangan push dulu", "don't push yet", "stop push", "batal release". Read
 * from any prompt, typed or delivered, since revoking only takes rights away. Pasted and quoted text are dropped.
 */
export function detectRevoke(prompt: string): OrderAction[] {
  const found = new Set<OrderAction>();
  for (const clause of flatten(prompt).split(/[.!?\n;]/).flatMap((s) => s.split(CLAUSE_SPLIT_RE))) {
    if (!NEGATION_RE.test(clause)) continue;
    for (const w of clause.split(/\s+/)) {
      const k = w.replace(/^[^\w-]+|[^\w-]+$/g, "");
      const a = VERBS[k] ?? ACTION_WORDS[k];
      if (a) found.add(a);
    }
  }
  return ORDER_ACTIONS.filter((a) => found.has(a));
}
