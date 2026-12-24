// A manager starts a note with `[T-n]` to say which task it is about (docs/plans/task-markers.md). The host takes the
// marker off at the source, so no person sees or hears it. Pure.

/** A marker at a line's start, alone or after a heading's `#`s; `[T-1](…)`, `[T-1][…]` and `[T-1]: …` are markdown links. */
export const MARK = /^(#{1,4}[ \t]+)?\[T-(\d{1,7})\](?![(\[:])[ \t]*/gm;

/** Where one task's part begins: `at` is the offset in the clean text. */
export interface TopicMark { at: number; id: number }

/** `text` without its markers. A heading keeps its `#`s; one that held only a marker goes with its line. */
export function takeMarks(text: string): { text: string; marks: TopicMark[] } {
  let out = "";
  let from = 0;
  const marks: TopicMark[] = [];
  for (const m of text.matchAll(MARK)) {
    const end = m.index! + m[0].length;
    const newline = text.indexOf("\n", end);
    const bareHeading = !!m[1] && /^[ \t\r]*$/.test(text.slice(end, newline < 0 ? text.length : newline));
    out += text.slice(from, m.index);
    marks.push({ at: out.length, id: Number(m[2]) });
    if (bareHeading) from = newline < 0 ? text.length : newline + 1;
    else {
      out += m[1] ?? "";
      from = end;
    }
  }
  return { text: out + text.slice(from), marks };
}

/** `takeMarks` of each content block (each begins a line of its own), joined with `sep`. */
export function takeBlockMarks(blocks: readonly string[], sep: string): { text: string; marks: TopicMark[] } {
  let text = "";
  const marks: TopicMark[] = [];
  blocks.forEach((block, i) => {
    const clean = takeMarks(block);
    if (i) text += sep;
    marks.push(...clean.marks.map((m) => ({ ...m, at: m.at + text.length })));
    text += clean.text;
  });
  return { text, marks };
}

const HALF_MARK = /^(?:#{1,4}(?:[ \t]+|$))?(?:\[(?:T(?:-(?:\d{0,7}|\d{1,7}\][ \t\r]*))?)?)?$/;

/** Whether a line that begins like this could still become a marker, or a heading that holds only one. */
export const heldBack = (line: string): boolean => HALF_MARK.test(line);
