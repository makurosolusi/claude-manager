// A manager starts a note with `[T-n]` to say which task it is about (docs/plans/task-markers.md), or with `[re:ab12cd]` to say
// which of the owner's mid-turn messages it answers (docs/plans/chat-reply.md). The host takes the marks off at the source, so no
// person sees or hears them; an echoed `[msg ab12cd]` goes the same way. Pure.

/** A task marker; `[T-1](…)`, `[T-1][…]` and `[T-1]: …` are markdown links. */
const TASK = String.raw`\[T-\d{1,7}\](?![(:]|\[(?!T-|re:|msg ))`;
/** A message mark, good or bad: no markdown looks like it, so it always goes. */
const REF = String.raw`\[(?:re:[^\]\n]{0,40}|msg [0-9a-fA-F]{1,40})\]:?`;

/** Marks at a line's start, alone or after a heading's `#`s. */
export const MARK = new RegExp(String.raw`^(#{1,4}[ \t]+)?((?:(?:${TASK}|${REF})[ \t]*)+)`, "gm");
const EACH = /\[(?:T-(\d{1,7})|re:([^\]\n]*)|msg [^\]\n]*)\]/g;

/** Where one task's part begins: `at` is the offset in the clean text. */
export interface TopicMark { at: number; id: number }

/** The clean text, its task marks and, when there are any, what its `[re:…]` marks name. */
export interface Unmarked { text: string; marks: TopicMark[]; refs?: string[] }

/** `text` without its markers. A heading keeps its `#`s; one that held only a marker goes with its line. */
export function takeMarks(text: string): Unmarked {
  let out = "";
  let from = 0;
  const marks: TopicMark[] = [];
  const refs: string[] = [];
  for (const m of text.matchAll(MARK)) {
    const end = m.index! + m[0].length;
    const newline = text.indexOf("\n", end);
    const bareHeading = !!m[1] && /^[ \t\r]*$/.test(text.slice(end, newline < 0 ? text.length : newline));
    out += text.slice(from, m.index);
    for (const [, task, ref] of m[2]!.matchAll(EACH)) {
      if (task) marks.push({ at: out.length, id: Number(task) });
      else if (ref !== undefined) refs.push(ref.trim().toLowerCase());
    }
    if (bareHeading) from = newline < 0 ? text.length : newline + 1;
    else {
      out += m[1] ?? "";
      from = end;
    }
  }
  return { text: out + text.slice(from), marks, ...(refs.length ? { refs } : {}) };
}

/** `takeMarks` of each content block (each begins a line of its own), joined with `sep`. */
export function takeBlockMarks(blocks: readonly string[], sep: string): Unmarked {
  let text = "";
  const marks: TopicMark[] = [];
  const refs: string[] = [];
  blocks.forEach((block, i) => {
    const clean = takeMarks(block);
    if (i) text += sep;
    marks.push(...clean.marks.map((m) => ({ ...m, at: m.at + text.length })));
    refs.push(...(clean.refs ?? []));
    text += clean.text;
  });
  return { text, marks, ...(refs.length ? { refs } : {}) };
}

/** A mark still being streamed. */
const PARTIAL = String.raw`\[(?:T(?:-\d{0,7})?|r(?:e(?::[^\]\n]{0,40})?)?|m(?:s(?:g(?: [0-9a-fA-F]{0,40})?)?)?)?`;
const HALF_MARK = new RegExp(String.raw`^(?:#{1,4}(?:[ \t]+|$))?(?:(?:\[T-\d{1,7}\]|${REF})[ \t\r]*)*(?:${PARTIAL})?$`);

/** Whether a line that begins like this could still become a marker, or a heading that holds only one. */
export const heldBack = (line: string): boolean => HALF_MARK.test(line);
