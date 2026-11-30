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
  [/\b(push|publish|release|tag|deploy)\b/i, "push"],
  [/\b(commit|merge|rebase)\b/i, "git"],
  [/\b(install|update|upgrade|restart|host|settings)\b/i, "control"],
  [/\b(rm|delete|remove|hapus)\b/i, "delete"],
  [/\b(tests?|typecheck|lint)\b/i, "test"],
  [/\b(edit|ubah|tulis|write|modify)\b/i, "edit"],
  [/\b(fetch|browse)\b/i, "web"],
];
const RUN_RE = /\b(run|execute|jalankan)\b/i;
/** A real choice or a step that waits on the owner ("…, or do you prefer X?", "once you rotate the token"): never pushed back. */
const CHOICE_RE = /\s(or|atau)\s|\b(which|either|instead|prefer|once you|after you|yang mana|setelah anda|lebih suka)\b/i;
/** Only the end of the message is read: a hand-back is the last thing said, and this keeps a long message O(1). */
const TAIL_CHARS = 600;

/** The caps the action words in `text` name, in table order. */
export function capsIn(text: string): Capability[] {
  const caps = ACTION_CAPS.filter(([re]) => re.test(text)).map(([, cap]) => cap);
  if (RUN_RE.test(text) && !caps.includes("test")) caps.push("shell");
  return caps;
}

/** Caps of the last sentence that hands work back to the owner; [] when the message does not end that way, names no action or offers a choice. */
export function handbackCaps(message: string): Capability[] {
  const tail = message.trimEnd().slice(-TAIL_CHARS);
  const sentences = tail.split(/(?<=[.?!])\s+|\n+/).filter((s) => s.trim());
  for (let i = sentences.length - 1; i >= Math.max(0, sentences.length - 2); i--) {
    if (TRIGGER_RE.test(sentences[i]!)) return CHOICE_RE.test(sentences[i]!) ? [] : capsIn(sentences[i]!);
  }
  return [];
}

/** Stop-hook block reason naming the caps. */
export const handbackReason = (caps: Capability[]): string =>
  `claude-manager: ${caps.join(", ")} ${caps.length > 1 ? "are" : "is"} Allow for you in the matrix. Do it now and report the result; don't ask the owner.`;

/** The caps to push back on: every mapped cap must be Allow in the row; else null (never block on Ask/Block/default). */
export function handbackBlock(message: string, cell: (cap: Capability) => Decision): Capability[] | null {
  const caps = handbackCaps(message);
  return caps.length && caps.every((c) => cell(c) === "allow") ? caps : null;
}
