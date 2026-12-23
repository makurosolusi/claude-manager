import type { Recording, RecSummary } from "./notes.rec.types.ts";

// How a recording reads as text. Pure, so the page, the summary and an export show the same: words a forced cut repeated once, holes once.

/** Most words a forced cut (1 s of overlap) can repeat. */
export const OVERLAP_WORDS = 6;
/** Clock difference between two recorders below which the next segment still follows directly. */
const OVERLAP_SLACK_MS = 1000;
/** A hole in the audio longer than this is shown. */
export const GAP_MS = 10_000;

const wordsOf = (text: string): string[] => text.split(/\s+/).filter(Boolean);
const bareWord = (w: string): string => w.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]/gu, "");

/** `next` without the first words that repeat the last words of `prev` (at most OVERLAP_WORDS, the longest match). */
export function dropRepeated(prev: string, next: string): string {
  const before = wordsOf(prev).slice(-OVERLAP_WORDS).map(bareWord);
  const words = wordsOf(next);
  for (let n = Math.min(before.length, words.length); n > 0; n--) {
    if (before.slice(-n).every((w, i) => w !== "" && w === bareWord(words[i]!))) return words.slice(n).join(" ");
  }
  return next;
}

export type RecLine =
  /** `original`: only on a line the owner corrected, what was heard (RecSegment.text). */
  | { kind: "text"; n: number; at: number; text: string; original?: string }
  /** Recorded, but without text: not written yet or given up. */
  | { kind: "missing"; n: number; at: number }
  /** Nothing was recorded between these times. */
  | { kind: "gap"; from: number; to: number };

/** The recording in order: a paragraph per segment with its start time, what has no text, and holes. Silent segments are left out. */
export function textLines(rec: Pick<Recording, "segs">): RecLine[] {
  const out: RecLine[] = [];
  let end: number | null = null;
  rec.segs.forEach((s, i) => {
    const prev = rec.segs[i - 1];
    if (end !== null && s.at - end > GAP_MS) out.push({ kind: "gap", from: end, to: s.at });
    end = Math.max(end ?? 0, s.at + s.ms);
    if (s.state === "silent") return;
    if (s.state !== "done" || !s.text) {
      out.push({ kind: "missing", n: s.n, at: s.at });
      return;
    }
    if (s.fixed) { // the owner wrote the whole line, so nothing is cut from it; the line after it is still compared with what was heard
      out.push({ kind: "text", n: s.n, at: s.at, text: s.fixed, original: s.text });
      return;
    }
    const follows = prev?.cut === "hard" && s.at <= prev.at + prev.ms + OVERLAP_SLACK_MS;
    const text = follows && prev.text ? dropRepeated(prev.text, s.text) : s.text;
    if (text) out.push({ kind: "text", n: s.n, at: s.at, text });
  });
  return out;
}

/** A task as its bullet in the note reads: "Send the offer (Ana)". Its source names it the same way. */
export const taskLine = (t: RecSummary["tasks"][number]): string => (t.who ? `${t.text} (${t.who})` : t.text);

/** "14:02", in this computer's time zone. */
export function clockOf(ms: number): string {
  const t = new Date(ms);
  return `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
}

/** "Not recorded 14:02-14:20" */
export const gapText = (l: { from: number; to: number }): string => `Not recorded ${clockOf(l.from)}-${clockOf(l.to)}`;

/** The full text for the page: "14:02 words…" per paragraph, a blank line between them; "" when no words were heard. */
export function fullText(rec: Pick<Recording, "segs">): string {
  const lines = textLines(rec);
  if (!lines.some((l) => l.kind !== "gap")) return "";
  return lines.map((l) => (l.kind === "gap" ? gapText(l) : `${clockOf(l.at)} ${l.kind === "text" ? l.text : "(no text for this part)"}`)).join("\n\n");
}
