import { oneshot, type OneshotRun } from "../claude/claude.oneshot.ts";
import { maskText } from "../claude/secret.mask.ts";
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
const ID_RE = /\b[a-z]{1,5}-(?=[0-9a-z]*\d)[0-9a-z]{2,40}\b/gi;
const CODE_RE = /```[\s\S]*?```|`[^`]*`/g;
const MARKUP_RE = /[*_#>|[\]{}<]+/g;

/** Plain speakable text: credentials masked; code, links, paths and hash-like ids removed; at most `SPEECH_MAX_CHARS`, cut at a sentence end when it can. */
export function cleanForSpeech(text: string, max = SPEECH_MAX_CHARS): string {
  const plain = maskText(text, { prose: true }).text
    .replace(CODE_RE, " ")
    .replace(URL_RE, " ")
    .replace(EMAIL_RE, " ")
    .replace(IPV4_RE, " ")
    .replace(PATH_RE, (m) => (/[a-z]/i.test(m) ? " " : m)) // a date like 12/05/2026 stays
    .replace(UUID_RE, " ")
    .replace(HEX_RE, " ")
    .replace(ID_RE, " ")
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

/** Most characters of a manager's reply that go to the model for a spoken version. */
const REPLY_INPUT_CHARS = 4000;
const REPLY_SYSTEM = (lang: "id" | "en") =>
  [
    `You turn a manager's written reply to its owner into what it says aloud. Write ${lang === "id" ? "Indonesian" : "English"}, first person, at most ${SPEECH_MAX_CHARS} characters.`,
    "Keep the answer and what the owner must do; drop details meant for reading. Spell numbers in words.",
    "Never read out code, file paths, links, ids, hashes or secrets. Plain speech only, no lists or markup.",
    KEEP_NAMES,
    'Reply as JSON: {"speech": "..."}.',
  ].join(" ");

/**
 * The spoken version of a manager's reply. A short reply that is already plain speech is spoken as it is (no model run);
 * otherwise the model writes a first-person version; a model failure gives the cleaned text. Never throws.
 */
export async function spokenReply(text: string, lang: "id" | "en", o: SpeechOptions): Promise<Spoken> {
  const flat = text.replace(/\s+/g, " ").trim();
  const clean = cleanForSpeech(text, Number.MAX_SAFE_INTEGER);
  if (clean === flat && clean.length <= SPEECH_MAX_CHARS) return { text: clean, costUsd: 0, via: "template" };
  let costUsd = 0;
  try {
    const r = await oneshot({ prompt: text.slice(0, REPLY_INPUT_CHARS), systemPrompt: REPLY_SYSTEM(lang), schema: { type: "object", properties: { speech: { type: "string" } }, required: ["speech"] }, model: o.model, budgetUsd: SUMMARY_BUDGET_USD, claudeBin: o.claudeBin, run: o.run, signal: o.signal });
    costUsd = r.costUsd;
    const speech = (r.value as { speech?: unknown } | null)?.speech;
    const out = typeof speech === "string" ? cleanForSpeech(speech) : "";
    if (out) return { text: out, costUsd, via: "model" };
  } catch (err) {
    costUsd = (err as { costUsd?: number }).costUsd ?? 0; // the failed run may still have cost; the cleaned text speaks instead
  }
  return { text: cleanForSpeech(text), costUsd, via: "template" };
}

/** The spoken summary of `items`. Never throws: a model failure gives the template (with the cost the failed run still had). */
export async function spokenSummary(items: VoiceItem[], lang: "id" | "en", o: SpeechOptions): Promise<Spoken> {
  const prompt = items.map((i) => `[${i.kind}] ${cleanForSpeech(i.who, 40)}: ${cleanForSpeech(i.text, INPUT_ITEM_CHARS)}`).join("\n");
  let costUsd = 0;
  try {
    const r = await oneshot({ prompt, systemPrompt: SYSTEM(lang), schema: { type: "object", properties: { speech: { type: "string" } }, required: ["speech"] }, model: o.model, budgetUsd: SUMMARY_BUDGET_USD, claudeBin: o.claudeBin, run: o.run, signal: o.signal });
    costUsd = r.costUsd;
    const speech = (r.value as { speech?: unknown } | null)?.speech;
    const text = typeof speech === "string" ? cleanForSpeech(speech) : "";
    if (text) return { text, costUsd, via: "model" };
  } catch (err) {
    costUsd = (err as { costUsd?: number }).costUsd ?? 0; // the failed run may still have cost; the template speaks instead
  }
  return { text: template(items, lang), costUsd, via: "template" };
}
