import { oneshot, type OneshotRun } from "../claude/claude.oneshot.ts";
import { maskText } from "../claude/secret.mask.ts";
import { takeMarks } from "../managers/topic.mark.ts";
import type { VoiceItem } from "./voice.types.ts";

// Turns a batch of owner notices into 2 to 4 short spoken sentences: a cheap model writes them, a fixed template covers a
// model failure. Both pass `cleanForSpeech`, so no link, path, id or credential is ever read out.

export const SPEECH_MAX_CHARS = 450;
const SUMMARY_BUDGET_USD = 0.02;
const INPUT_ITEM_CHARS = 400;

const URL_RE = /\b(?:https?:\/\/|www\.)\S+/gi;
const SEG = "[\\w.@+-]+";
// Absolute (2+ segments), `~/x`, and relative paths (2+ slashes, or one slash and a file extension), after any non-word character.
const PATH_RE = new RegExp(`(?<![\\w.])(?:(?:~|\\.{1,2})?(?:/${SEG}){2,}/?|~(?:/${SEG})+/?|(?:${SEG}/){2,}${SEG}|${SEG}/[\\w-]+\\.[a-z]\\w{0,4})`, "gi");
const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const HEX_RE = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,}\b/gi;
const ID_RE = /\b(?!ke-\d{1,3}\b)[a-z]{1,5}-(?=[0-9a-z]*\d)[0-9a-z]{2,40}\b/gi; // "ke-12" is an ordinal
/** A fenced block, or inline code with its content as the group. */
const FENCE_OR_CODE_RE = /```[\s\S]*?```|`([^`]*)`/g;
/** Inline code that is read: words and numbers, never a path, a call or an assignment; a dot only after a word, not inside one. */
const PLAIN_CODE_RE = /^(?=.*[\p{L}\p{N}])(?!.*\.\S)[\p{L}\p{M}\p{N} ,.'’-]{1,60}$/u;
/** Inline code that is read too: a keyboard shortcut or a version number. */
const KEYS_OR_VERSION_RE = /^(?:(?:(?:Control|Ctrl|Option|Alt|Command|Cmd|Shift)\+)+[A-Za-z0-9]{1,12}|[⌘⌥⌃⇧]+\+?[A-Za-z0-9]{1,12}|v?\d{1,6}(?:\.\d{1,6})+)$/;
const readableCode = (code: string) => PLAIN_CODE_RE.test(code) || KEYS_OR_VERSION_RE.test(code);
const LINK_RE = /\[([^\]\n]*)\]\((?:[^()\s]|\([^()\s]*\))*\)/g;
const LIST_MARK_RE = /^[ \t]*[-*+][ \t]+/gm;
const QUOTE_MARK_RE = /^[ \t]*>+/gm;
/** A `<` or `>` right before a number is a comparison and stays. */
const MARKUP_RE = /(?:[*_#|[\]{}`]|[<>](?!\d))+/g;

/** Plain speakable text: credentials masked; task marks, code (but plain words in backticks), links' addresses, paths and hash-like ids removed; at most `SPEECH_MAX_CHARS`, cut at a sentence end when it can. */
export function cleanForSpeech(text: string, max = SPEECH_MAX_CHARS): string {
  // The space keeps a masked value from taking the closing backtick with it.
  const spaced = text.replace(FENCE_OR_CODE_RE, (m, code?: string) => (code === undefined ? m : `\`${code} \``));
  const plain = takeMarks(maskText(spaced, { prose: true }).text).text
    .replace(FENCE_OR_CODE_RE, (_, code?: string) => (code !== undefined && readableCode(code.trim()) ? code.trim() : " "))
    .replace(LINK_RE, "$1")
    .replace(LIST_MARK_RE, "")
    .replace(URL_RE, " ")
    .replace(EMAIL_RE, " ")
    .replace(IPV4_RE, " ")
    .replace(PATH_RE, (m) => (/[a-z]/i.test(m) ? " " : m)) // a date like 12/05/2026 stays
    .replace(UUID_RE, " ")
    .replace(HEX_RE, " ")
    .replace(ID_RE, " ")
    .replace(QUOTE_MARK_RE, " ")
    .replace(MARKUP_RE, " ")
    .replace(/\(\s*\)/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return end > max / 2 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, "").trim();
}

/** Sentences of `text`, each with its end mark, none empty. */
export function splitSentences(text: string): string[] {
  return (text.match(/[^.!?]+(?:[.!?]+|$)/g) ?? []).map((s) => s.trim()).filter((s) => /[\p{L}\p{N}]/u.test(s));
}

const LEAD: Record<"id" | "en", Record<VoiceItem["kind"], string>> = {
  id: { done: "Kabar dari", ask: "Butuh jawabanmu dari", alert: "Ada masalah di" },
  en: { done: "Update from", ask: "Your answer is needed by", alert: "Problem at" },
};

/** The fixed spoken text for a batch when the model is not available: who, then the first line of the most urgent item. */
function template(items: VoiceItem[], lang: "id" | "en"): string {
  const rank = { alert: 0, ask: 1, done: 2 } as const;
  const top = [...items].sort((a, b) => rank[a.kind] - rank[b.kind])[0]!;
  const first = cleanForSpeech(top.text.split("\n").find((l) => l.trim()) ?? "", 200);
  const more = items.length > 1 ? (lang === "id" ? ` Ada ${items.length - 1} kabar lain.` : ` Plus ${items.length - 1} more.`) : "";
  return cleanForSpeech(`${LEAD[lang][top.kind]} ${cleanForSpeech(top.who, 40)}: ${first}${/[.!?]$/.test(first) ? "" : "."}${more}`);
}

const KEEP_NAMES =
  "Never translate names: keep device, node, computer, project, manager, agent, app, product, service and feature names exactly as written (office stays office, Settings stays Settings), and keep English technical words the owner wrote in English.";

const SYSTEM = (lang: "id" | "en") =>
  [
    `You write what a manager says aloud to its owner. Write ${lang === "id" ? "Indonesian" : "English"}, 2 to 4 short sentences, at most ${SPEECH_MAX_CHARS} characters.`,
    "Say who it is about and what the owner must do, if anything. Spell numbers in words.",
    "Write it the way a person says it: everyday words, sentences that lead into each other, no official language.",
    "Never read out code, file paths, links, ids, hashes or secrets. Plain speech only, no lists or markup.",
    KEEP_NAMES,
    'Reply as JSON: {"speech": "..."}.',
  ].join(" ");

export interface SpeechOptions {
  model: string;
  claudeBin: string;
  run?: OneshotRun;
  signal?: AbortSignal;
}
export interface Spoken {
  text: string;
  costUsd: number;
  via: "model" | "template";
}

/** The spoken summary of `items`. Never throws: a model failure gives the template (with the cost the failed run still had). */
export async function spokenSummary(items: VoiceItem[], lang: "id" | "en", o: SpeechOptions): Promise<Spoken> {
  const prompt = items.map((i) => `[${i.kind}] ${cleanForSpeech(i.who, 40)}: ${cleanForSpeech(i.text, INPUT_ITEM_CHARS)}`).join("\n");
  let costUsd = 0;
  try {
    const r = await oneshot({ purpose: "voice_summary", prompt, systemPrompt: SYSTEM(lang), schema: { type: "object", properties: { speech: { type: "string" } }, required: ["speech"] }, model: o.model, budgetUsd: SUMMARY_BUDGET_USD, claudeBin: o.claudeBin, run: o.run, signal: o.signal });
    costUsd = r.costUsd;
    const speech = (r.value as { speech?: unknown } | null)?.speech;
    const text = typeof speech === "string" ? cleanForSpeech(speech) : "";
    if (text) return { text, costUsd, via: "model" };
  } catch (err) {
    costUsd = (err as { costUsd?: number }).costUsd ?? 0; // the failed run may still have cost; the template speaks instead
  }
  return { text: template(items, lang), costUsd, via: "template" };
}
