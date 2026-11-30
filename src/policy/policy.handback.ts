import type { Capability, Decision } from "./policy.types.ts";

// Hand-back detector (v2.2.0): a manager that ends its turn asking the owner for something the matrix already allows.
// Pure and light: the Stop hook loads it on every turn end.

/** Phrases that hand a decision or an action back to the owner, English and Indonesian. */
const TRIGGER_RE = new RegExp(
  [
    "should i", "shall i", "do you want me to", "would you like me to", "want me to", "may i", "can i", "please run", "you can run",
    "let me know if you want me to", "boleh saya", "mau saya", "apakah saya perlu", "apakah perlu saya", "perlu saya", "silakan jalankan",
    "jalankan sendiri", "perlu izin", "minta izin",
  ].map((p) => `\\b${p.replace(/ /g, "\\s+")}\\b`).join("|"),
  "i",
);

/** Action word → cap. `run`/`jalankan` is `test` when a test word is in the same sentence, else `shell`. */
const ACTION_CAPS: [RegExp, Capability][] = [
  [/\bpush\b/i, "push"],
  [/\b(commit|merge|rebase)\b/i, "git"],
  [/\b(install|update|upgrade|restart|host|settings)\b/i, "control"],
  [/\b(rm|delete|remove|hapus)\b/i, "delete"],
  [/\b(tests?|typecheck|lint)\b/i, "test"],
  [/\b(edit|ubah|tulis|write|modify)\b/i, "edit"],
  [/\b(fetch|browse)\b/i, "web"],
];
const RUN_RE = /\b(run|execute|jalankan)\b/i;
/** Alternatives or a condition near the question: the owner has something to decide or do first, so never pushed back. */
const CHOICE_RE = new RegExp(
  [
    String.raw`\b(or|atau|either|which|instead|prefer|rather|whether|vs|versus|options?|alternatives?|when|once|after|before|until|unless|if|first|wait|approv\w*)\b`,
    String.raw`\b(yang mana|lebih suka|opsi|pilihan|setelah|sesudah|sebelum|kalau|jika|bila|apabila|ketika|saat|sampai|hingga|begitu|tunggu|dulu)\b`,
    String.raw`\?[\s\S]*\?`, // a second question
    String.raw`(?:^|[\s(])(?:\d{1,2}|[a-z])[.):]\s`, // numbered or lettered options
    String.raw`\b[a-z]/[a-z]\b`,
  ].join("|"),
  "i",
);
/** The timing of a release, and anything on production, is always the owner's decision. */
const OWNER_ONLY_RE = /\b(releas|rilis|tag|publish|deploy|production|produksi)\w*/i;
/** The trigger phrase's own "if", not a condition. */
const POLITE_IF_RE = /\blet\s+me\s+know\s+if\b/gi;
const LIST_LINE_RE = /^\s*(?:[-*+\u2022]|\(?(?:\d{1,2}|[a-z])[.):])\s/im;
const BULLET_RE = /^\s*[-*+\u2022]\s.*$/gm;
/** How much text before the end is searched for the choice the question refers to. */
const CONTEXT_CHARS = 4000;
/** Only the end of the message is read: a hand-back is the last thing said, and this keeps a long message O(1). */
const TAIL_CHARS = 600;

/** The caps the action words in `text` name, in table order. */
export function capsIn(text: string): Capability[] {
  const caps = ACTION_CAPS.filter(([re]) => re.test(text)).map(([, cap]) => cap);
  if (RUN_RE.test(text) && !caps.includes("test")) caps.push("shell");
  return caps;
}

/** From the paragraph holding the last trigger to the end, with the list right before it and that list's lead-in. */
function questionContext(message: string): string {
  const paras = message.trimEnd().slice(-CONTEXT_CHARS).split(/\n\s*\n/);
  let from = paras.length - 1;
  while (from > 0 && !TRIGGER_RE.test(paras[from]!)) from--;
  const question = from;
  while (from > 0 && LIST_LINE_RE.test(paras[from - 1]!)) from--;
  if (from > 0 && from < question && paras[from - 1]!.trimEnd().endsWith(":")) from--;
  return paras.slice(from).join("\n\n").replace(POLITE_IF_RE, "");
}

/** True when the owner has a real decision: alternatives, a condition, owner-only work, or bullets naming the same action. */
function ownerDecides(message: string, caps: Capability[]): boolean {
  const context = questionContext(message);
  return CHOICE_RE.test(context) || OWNER_ONLY_RE.test(context) || (context.match(BULLET_RE) ?? []).some((b) => capsIn(b).some((c) => c !== "test" && caps.includes(c)));
}

/** Caps of the last sentence that hands work back to the owner; [] when the message does not end that way, names no action or leaves the owner a decision. */
export function handbackCaps(message: string): Capability[] {
  const tail = message.trimEnd().slice(-TAIL_CHARS);
  const sentences = tail.split(/(?<=[.?!])\s+|\n+/).filter((s) => s.trim());
  for (let i = sentences.length - 1; i >= Math.max(0, sentences.length - 2); i--) {
    if (!TRIGGER_RE.test(sentences[i]!)) continue;
    const caps = capsIn(sentences[i]!);
    return caps.length && ownerDecides(message, caps) ? [] : caps;
  }
  return [];
}

/** Stop-hook block reason naming the caps. */
export const handbackReason = (caps: Capability[]): string =>
  `claude-manager: ${caps.join(", ")} ${caps.length > 1 ? "are" : "is"} Allow for you in the matrix. Do it now and report the result; don't ask the owner.`;

/** The caps to push back on: every mapped cap must be Allow in the row; else null (never block on Ask/Block/default, nor on a delete: it can't be undone). */
export function handbackBlock(message: string, cell: (cap: Capability) => Decision): Capability[] | null {
  const caps = handbackCaps(message);
  return caps.length && !caps.includes("delete") && caps.every((c) => cell(c) === "allow") ? caps : null;
}
