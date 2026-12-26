// A pure check of an owner-facing reply for machine talk (ids, hashes, jargon) and for a language other than the owner's.
// Regex only, no I/O: it runs on the synchronous Stop hook, which must stay fast and sqlite-free. Fenced code, inline code,
// quoted lines and quoted labels are skipped.

import { replyPictures } from "../web/lib/picture.words.ts";

/** Different unexplained jargon terms that make a reply fire on their own. */
export const JARGON_MIN = 3;
/** The reply needs this many prose words, and this many words of the other language, before a language drift counts. */
export const DRIFT_MIN_WORDS = 12;
export const DRIFT_MIN_OTHER = 6;
/** The owner's message needs this many common words of one language to be taken as written in it. */
const OWNER_MIN_WORDS = 3;
/** The drifted language must outnumber the owner's by this factor in the reply (a few product terms never count). */
const DRIFT_RATIO = 4;
/** How far after a term an explanation ("(", "artinya", "means", "yaitu") still counts. */
const EXPLAIN_WINDOW = 60;

const HARD: [string, RegExp][] = [
  ["hash", /\b(?=[0-9a-f]*[0-9])(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/i],
  ["report id", /\br-[0-9a-f]{6,}\b/i],
  ["task id", /\bT-\d+\b/],
  ["number sign", /(?<![\w&])#\d+\b/],
  ["QC round", /\bQC\d+\b/],
  ["phase", /\bPhase \d+[A-Z]?\b/],
  ["test count", /\b\d+ (?:pass|fail)(?:ed|es)?\b/i],
  ["path:line", /\b[\w./-]+\.(?:ts|tsx|js|json|md|css):\d+\b/],
];
const JARGON: [string, RegExp][] = [
  ["merge", /\bmerge[ds]?\b/gi], ["worktree", /\bworktrees?\b/gi], ["branch", /\bbranch(?:es)?\b/gi], ["commit", /\bcommits?\b/gi],
  ["sha", /\bsha\b/gi], ["push", /\bpush(?:ed)?\b/gi], ["deploy", /\bdeploy(?:ed|ment)?\b/gi], ["CI", /\bCI\b/g], ["typecheck", /\btype-?check\b/gi],
  ["lint", /\blint\b/gi], ["wave", /\bwaves?\b/gi], ["worker", /\bworkers?\b/gi], ["subagent", /\bsub-?agents?\b/gi], ["regression", /\bregressions?\b/gi],
  ["flaky", /\bflaky\b/gi], ["refactor", /\brefactor(?:ed|ing)?\b/gi], ["schema", /\bschema\b/gi], ["migration", /\bmigrations?\b/gi],
  ["endpoint", /\bendpoints?\b/gi], ["diff", /\bdiff\b/gi], ["repo", /\brepo\b/gi], ["PR", /\bPRs?\b/g], ["e2e", /\be2e\b/gi], ["rollback", /\broll-?back\b/gi],
  ["stalled", /\bstalled\b/gi], ["targeted tests", /\btargeted tests?\b/gi],
];
const EXPLAINED = /^[^.\n]{0,60}?(?:\(|artinya|means|yaitu)/i;

const ID_WORDS = new Set(["yang", "dan", "tidak", "sudah", "belum", "sekarang", "ini", "itu", "dengan", "untuk", "bisa", "saya", "kamu", "anda", "lagi", "ada", "dari", "di", "ke", "akan", "sedang", "pada", "karena", "jadi", "atau", "juga", "sudah", "perlu", "hanya", "nanti", "kalau", "sama", "baru", "semua", "halaman", "perbaikan", "berikutnya"]);
const EN_WORDS = new Set(["the", "is", "are", "was", "were", "and", "for", "with", "this", "that", "to", "of", "in", "it", "not", "has", "have", "will", "now", "you", "your", "from", "on", "be", "can", "but", "next", "done", "still", "all", "new", "when", "then"]);

/** Prose of `text`: without fenced code, inline code, quoted ("> ") lines and quoted labels. */
const prose = (text: string): string =>
  text.replace(/```[\s\S]*?(?:```|$)/g, " ").replace(/^[ \t]*>.*$/gm, " ").replace(/`[^`\n]*`/g, " ").replace(/"[^"\n]{0,60}"|“[^”\n]{0,60}”/g, " ");

/** How many common Indonesian and English words `text` holds, and how many words in all. */
function count(text: string): { id: number; en: number; all: number } {
  const words = text.toLowerCase().match(/[a-z']+/g) ?? [];
  return { id: words.filter((w) => ID_WORDS.has(w)).length, en: words.filter((w) => EN_WORDS.has(w)).length, all: words.length };
}

/** The language `ownerText` is written in, or null when it is too short or mixed to say. */
export function ownerLangOf(ownerText: string): "id" | "en" | null {
  const c = count(prose(ownerText));
  if (c.id >= OWNER_MIN_WORDS && c.id >= c.en * 2) return "id";
  if (c.en >= OWNER_MIN_WORDS && c.en >= c.id * 2) return "en";
  return null;
}

/**
 * The language the reply drifted into (not the owner's), or null. The owner's language is `configured`, else the one
 * `ownerText` is written in. Needs a long enough reply and a clear majority of the other language.
 */
export function languageDrift(reply: string, ownerText: string, configured: "id" | "en" | "" = ""): "id" | "en" | null {
  const owner = configured || ownerLangOf(ownerText);
  if (!owner) return null;
  const c = count(prose(reply));
  if (c.all < DRIFT_MIN_WORDS) return null;
  const [mine, other] = owner === "id" ? [c.id, c.en] : [c.en, c.id];
  return other >= DRIFT_MIN_OTHER && other >= (mine + 1) * DRIFT_RATIO ? (owner === "id" ? "en" : "id") : null;
}

export interface VoiceFinding {
  fires: boolean;
  /** Hard hits (ids, hashes, counts) by name. */
  hard: string[];
  /** Different jargon terms used without an explanation. */
  jargon: string[];
  /** The language the reply is written in when it is not the owner's. */
  drift: "id" | "en" | null;
  /** A picture path is shown without words saying what it is. */
  bare: boolean;
}

/** Fires on one hard hit, on JARGON_MIN or more different unexplained jargon terms, or on a reply not in the owner's language. */
export function lintVoice(text: string, ownerText = "", configured: "id" | "en" | "" = ""): VoiceFinding {
  const t = prose(text);
  const hard = HARD.filter(([, re]) => re.test(t)).map(([name]) => name);
  const jargon = JARGON.filter(([, re]) => [...t.matchAll(re)].some((m) => !EXPLAINED.test(t.slice(m.index + m[0].length, m.index + m[0].length + EXPLAIN_WINDOW + 1)))).map(([name]) => name);
  const drift = languageDrift(text, ownerText, configured);
  const bare = replyPictures(text).bare.length > 0;
  return { fires: hard.length > 0 || jargon.length >= JARGON_MIN || drift !== null || bare, hard, jargon, drift, bare };
}

const BARE_NUDGE = "A picture in your last reply had no words: put each picture path on its own line after its title and what to look at, `Title - explanation: path`.";

/** The one-line nudge for the manager's next prompt (at most ALERT_TEXT_MAX characters). */
export function voiceNudge(f: VoiceFinding): string {
  if (f.bare && !f.drift && !f.hard.length && f.jargon.length < JARGON_MIN) return BARE_NUDGE;
  if (f.drift && !f.hard.length && f.jargon.length < JARGON_MIN) return "Plain-words check: your last reply was not in the owner's language. Write to him in the language he writes in (claude-manager guide plain-words).";
  return "Plain-words check on your last reply: it held ids, hashes or jargon (sha, worktree, merged, QC, r-…). Say what it means for the owner in plain words, no ids (claude-manager guide plain-words).";
}
