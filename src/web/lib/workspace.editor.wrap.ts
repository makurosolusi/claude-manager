// Where the editor breaks a wrapped line, so that the first look at a file breaks it at the same places. Follows `createLineBreaks` in
// monaco-editor (vs/editor/common/viewModel/monospaceLineBreaksComputer.js, MIT, Microsoft) for the options the editor here uses:
// no injected text, wordBreak "normal", wrappingIndent "same". The page must not import Monaco, hence the copy;
// test/web.workspace.editor.wrap.test.ts compares it with Monaco's own.

/** The editor's vertical scroll bar, which wrapped text leaves room for (workspace.monaco.ts uses it too). */
export const EDITOR_SCROLLBAR = 10;
/** Room the editor leaves for the cursor after the last character. */
const CURSOR_ROOM = 2;

/** Monaco's defaults for `wordWrapBreakAfterCharacters` and `wordWrapBreakBeforeCharacters`. */
const BREAK_AFTER = new Set(" \t})]?|/&.,;¢°′″‰℃、。｡､￠，．：；？！％・･ゝゞヽヾーァィゥェォッャュョヮヵヶぁぃぅぇぉっゃゅょゎゕゖㇰㇱㇲㇳㇴㇵㇶㇷㇸㇹㇺㇻㇼㇽㇾㇿ々〻ｧｨｩｪｫｬｭｮｯｰ”〉》」』】〕）］｝｣");
const BREAK_BEFORE = new Set("([{‘“〈《「『【〔（［｛｢£¥＄￡￥+＋");

type CharClass = "none" | "before" | "after" | "ideograph";
const TAB = 9;
const SPACE = 32;

function classOf(code: number): CharClass {
  if ((code >= 0x3040 && code <= 0x30ff) || (code >= 0x3400 && code <= 0x4dbf) || (code >= 0x4e00 && code <= 0x9fff)) return "ideograph";
  const ch = String.fromCharCode(code);
  return BREAK_AFTER.has(ch) ? "after" : BREAK_BEFORE.has(ch) ? "before" : "none";
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isFullWidth = (code: number) => (code >= 0x2e80 && code <= 0xd7af) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xff01 && code <= 0xff5e);

/** May a row end between these two characters? */
function canBreak(prev: CharClass, code: number, next: CharClass): boolean {
  return code !== SPACE && ((prev === "after" && next !== "after") || (prev !== "before" && next === "before") ||
    (prev === "ideograph" && next !== "after") || (next === "ideograph" && prev !== "before"));
}

export interface WrapOptions { tabSize: number; /** How many columns a full-width character takes in this font. */ fullWidth: number }
/** A line as the editor shows it: its rows, and the columns every row after the first is indented by. */
export interface Wrapped { rows: string[]; indent: number }

const widthOf = (code: number, column: number, { tabSize, fullWidth }: WrapOptions): number =>
  code === TAB ? tabSize - (column % tabSize) : isFullWidth(code) || code < SPACE ? fullWidth : 1;

/** The line's own indent, which wrapped rows repeat; none when not even one full-width character would fit behind it. */
function indentOf(line: string, columns: number, opts: WrapOptions): number {
  const first = line.search(/[^ \t]/);
  let indent = 0;
  for (let i = 0; i < first; i++) indent += line.charCodeAt(i) === TAB ? opts.tabSize - (indent % opts.tabSize) : 1;
  return indent + opts.fullWidth > columns ? 0 : indent;
}

/** Breaks one line at `columns`, in one pass. No columns (a hidden box) means no wrapping. */
export function wrapLine(line: string, columns: number, opts: WrapOptions): Wrapped {
  if (!(columns >= 1) || line.length <= 1) return { rows: [line], indent: 0 };
  const indent = indentOf(line, columns, opts);
  const breaks: number[] = [];
  let prevCode = line.charCodeAt(0);
  let width = widthOf(prevCode, 0, opts);
  let start = 1;
  if (isHighSurrogate(prevCode)) {
    // A surrogate pair is one unit of two columns.
    width += 1;
    prevCode = line.charCodeAt(1);
    start = 2;
  }
  let prevClass = classOf(prevCode);
  let limit = columns;
  let breakAt = 0;
  let breakWidth = 0;
  for (let i = start; i < line.length; i++) {
    const at = i;
    const code = line.charCodeAt(i);
    let cls: CharClass = "none";
    let w = 2;
    if (isHighSurrogate(code)) i++;
    else {
      cls = classOf(code);
      w = widthOf(code, width, opts);
    }
    if (canBreak(prevClass, code, cls)) { breakAt = at; breakWidth = width; }
    width += w;
    if (width > limit) {
      // The last word does not move down whole when it would not fit on a row of its own either.
      if (breakAt === 0 || width - breakWidth > columns - indent) { breakAt = at; breakWidth = width - w; }
      if (breakAt > (breaks.at(-1) ?? 0)) {
        breaks.push(breakAt);
        limit = breakWidth + columns - indent;
        breakAt = 0;
      }
    }
    prevClass = cls;
  }
  if (!breaks.length) return { rows: [line], indent: 0 };
  return { rows: [0, ...breaks].map((from, n) => line.slice(from, breaks[n])), indent };
}

/** The columns the editor wraps at, for a box `width` px wide right of the line numbers; 0 while there is nothing to measure. */
export function wrapColumns(width: number, charWidth: number): number {
  if (!(width > 0) || !(charWidth > 0)) return 0;
  return Math.max(1, Math.floor((width - EDITOR_SCROLLBAR - CURSOR_ROOM) / charWidth));
}
