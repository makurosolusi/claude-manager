// Phone-sized replies: a long answer goes out as a first part and the rest waits for "/more". Cuts fall on a line break;
// a cut inside a code fence closes the fence in the first part and reopens it in the rest.

/** A reply longer than this is sent in parts, so one message fits a phone screen or two. */
export const PHONE_CHARS = 1500;

export interface PhoneChunk { head: string; rest: string }

interface Cut { at: number; used: number; fence: string | null }

/** Splits `text` at the last blank line outside a fence in the second half of `max`, else the last line break at or before it. */
export function phoneChunk(text: string, max = PHONE_CHARS): PhoneChunk {
  const t = text.trim();
  if (t.length <= max) return { head: t, rest: "" };
  const lines = t.split("\n");
  let used = 0;
  let fence: string | null = null; // the opening line of the fence the scan is inside
  let anyCut: Cut = { at: 1, used: 0, fence: null };
  let blankCut: Cut | null = null;
  for (const [i, ln] of lines.entries()) {
    used += ln.length + 1;
    if (used > max && i > 0) break;
    if (/^\s*(```|~~~)/.test(ln)) fence = fence === null ? ln.trim() : null;
    anyCut = { at: i + 1, used, fence };
    if (!ln.trim() && fence === null) blankCut = anyCut;
  }
  const cut = blankCut && blankCut.used > max / 2 ? blankCut : anyCut;
  const head = lines.slice(0, cut.at).join("\n").trimEnd() + (cut.fence ? `\n${cut.fence.slice(0, 3)}` : "");
  const rest = (cut.fence ? `${cut.fence}\n` : "") + lines.slice(cut.at).join("\n").trimStart();
  return { head, rest: rest.trim() };
}
