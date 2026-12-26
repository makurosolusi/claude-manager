// A manager starts a note with `[T-n]` to say which task it is about (docs/plans/task-markers.md), or with `[re:ab12cd]` to say
// which of the owner's mid-turn messages it answers (docs/plans/chat-reply.md). The host takes the marks off at the source, so no
// person sees or hears them; an echoed `[msg ab12cd]` goes the same way. Nothing inside a fenced code block is a mark. Pure.

/** A task marker; `[T-1](…)`, `[T-1][…]` and `[T-1]: …` are markdown links. */
const TASK = String.raw`\[T-\d{1,7}\](?![(:]|\[(?!T-|re:|msg ))`;
/** A message mark, in its exact form only: anything looser is the answer's own text. */
const REF_FORM = String.raw`\[(?:re:|msg )[0-9a-fA-F]{6}\]`;
const REF = String.raw`${REF_FORM}(?!\(|\[(?!T-|re:|msg )):?`;

const HEADING = String.raw`#{1,4}[ \t]+`;
const BULLET = String.raw`(?:[-*+]|\d{1,3}[.)])`;
const BOLD = String.raw`\*\*|__`;

/**
 * Marks at a line's start, alone or after a heading's `#`s. A message mark also goes after a list bullet or inside bold (a task marker
 * there is a list of tasks); bold that held only the mark (`shut`) goes with it.
 */
const MARK = new RegExp(
  String.raw`^(?:(?<head>${HEADING})?(?<marks>(?:(?:${TASK}|${REF})[ \t]*)+)` +
    String.raw`|(?<lead>(?:${HEADING})?(?:[ \t]*${BULLET}[ \t]+)?)(?<bold>${BOLD})?(?<refs>(?:${REF}[ \t]*)+)(?<shut>\k<bold>:?[ \t]*)?)`,
  "gm",
);
const EACH = /\[(?:T-(\d{1,7})|re:([0-9a-fA-F]{6})|msg [0-9a-fA-F]{6})\]/g;

/** The fence that is open after `line`, given the one open before it; undefined outside a code block. */
export function fenceAfter(line: string, open: string | undefined): string | undefined {
  const m = /^[ \t]*(?:(?:[-*+]|\d{1,3}[.)])[ \t]+)?(`{3,}|~{3,})(.*)$/.exec(line.replace(/\r?\n?$/, ""));
  if (!m) return open;
  const [, fence, rest] = m as unknown as [string, string, string];
  if (!open) return fence.startsWith("`") && rest.includes("`") ? undefined : fence;
  return fence.startsWith(open) && !rest.trim() ? undefined : open;
}

/** Where each line that stands inside a code block begins. */
function fencedLines(text: string): Set<number> {
  const out = new Set<number>();
  let open: string | undefined;
  let at = 0;
  for (const line of text.split("\n")) {
    if (open) out.add(at);
    open = fenceAfter(line, open);
    at += line.length + 1;
  }
  return out;
}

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
  const fenced = fencedLines(text);
  for (const m of text.matchAll(MARK)) {
    if (fenced.has(m.index!)) continue;
    const g = m.groups!;
    const end = m.index! + m[0].length;
    const newline = text.indexOf("\n", end);
    const before = g.head ?? (g.lead || "");
    const open = g.shut ? "" : (g.bold ?? "");
    const bare = !!before && !open && /^[ \t\r]*$/.test(text.slice(end, newline < 0 ? text.length : newline));
    out += text.slice(from, m.index);
    for (const [, task, ref] of (g.marks ?? g.refs!).matchAll(EACH)) {
      if (task) marks.push({ at: out.length, id: Number(task) });
      else if (ref !== undefined) refs.push(ref.toLowerCase());
    }
    if (bare) from = newline < 0 ? text.length : newline + 1;
    else {
      out += before + open;
      from = end;
    }
  }
  return { text: out + text.slice(from), marks, ...(refs.length ? { refs } : {}) };
}

/** `text` cut where each marked task's part begins; what stands before the first mark has no `id`. Empty parts are left out. */
export function sectionsOf(text: string, marks: readonly TopicMark[]): { id?: number; text: string }[] {
  const cuts: { at: number; id?: number }[] = [{ at: 0 }, ...marks];
  return cuts.flatMap((c, i) => {
    const part = text.slice(c.at, cuts[i + 1]?.at).trim();
    return part ? [{ ...(c.id === undefined ? {} : { id: c.id }), text: part }] : [];
  });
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
const PARTIAL = String.raw`\[(?:T(?:-\d{0,7})?|r(?:e(?::[0-9a-fA-F]{0,6})?)?|m(?:s(?:g(?: [0-9a-fA-F]{0,6})?)?)?)?`;
const HEADING_HELD = String.raw`(?:#{1,4}(?:[ \t]+|$))?`;
// What follows a complete mark is not known yet, so no look ahead here: `takeMarks` judges the line once it is let go.
const REF_HELD = String.raw`${REF_FORM}:?`;
const HALF_MARK = new RegExp(
  String.raw`^${HEADING_HELD}(?:(?:(?:\[T-\d{1,7}\]|${REF_HELD})[ \t\r]*)*` +
    String.raw`|[ \t]*(?:${BULLET}(?:[ \t]+|$)|\d{1,3}$)?(?:\*{1,2}|_{1,2})?(?:${REF_HELD}[ \t\r]*)*(?:[*_]{1,2}:?[ \t\r]*)?)(?:${PARTIAL})?$`,
);

/** Whether a line that begins like this could still become a marker, or a heading that holds only one. */
export const heldBack = (line: string): boolean => HALF_MARK.test(line);
