const MARKER = /(^|\s)(\d{1,2})[.)]\s/g;
const LIST_LINE = /^\s*(?:[-*+]|\d+[.)])\s/;
const FENCE = /^\s*(```|~~~)/;

/** The text of one line with its inline "1. a 2. b" items split onto their own lines; the line itself when it has fewer than two in order. */
function splitLine(line: string): string[] {
  if (LIST_LINE.test(line)) return [line];
  const picks: { at: number; end: number; n: number }[] = [];
  for (const m of line.matchAll(MARKER)) {
    const n = Number(m[2]);
    if (n !== picks.length + 1) continue;
    const at = m.index + m[1]!.length;
    picks.push({ at, end: m.index + m[0].length, n });
  }
  if (picks.length < 2) return [line];
  const lead = line.slice(0, picks[0]!.at).trim();
  const items = picks.map((p, i) => `${p.n}. ${line.slice(p.end, picks[i + 1]?.at ?? line.length).trim()}`);
  return lead ? [lead, "", ...items] : items;
}

/** Turns an inline numbered run ("Do: 1. a 2. b 3. c") into a real markdown list; fenced code and lines already in a list stay as they are. */
export function normalizeInlineLists(text: string): string {
  let fenced = false;
  return text.split("\n").flatMap((line) => {
    if (FENCE.test(line)) { fenced = !fenced; return [line]; }
    return fenced ? [line] : splitLine(line);
  }).join("\n");
}
