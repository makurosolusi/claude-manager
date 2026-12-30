import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Reveal } from "@/components/workspace.editor.tsx";
import { wrapColumns, wrapLine } from "../lib/workspace.editor.wrap.ts";

/** The plain view is only a first look: the editor brings the rest of a long file. */
export const PLAIN_MAX_LINES = 2000;
export const PLAIN_MAX_CHARS = 200_000;
/** The editor's gutter right of its line numbers (10 px of decorations + 16 for folding); it has no glyph margin here. */
const GUTTER_RIGHT = 26;
/** The editor keeps room for at least this many digits (Monaco's `lineNumbersMinChars`). */
const MIN_DIGITS = 5;
const NEWLINE = /\r\n|\r|\n/;
/** The editor's `tabSize`. */
const TAB_SIZE = 2;
/** The editor's type, which the measured characters need too. */
const TYPE = "text-[13px] leading-[20px] tracking-normal [font-variant-ligatures:none]";

/** Monaco's default editor font, picked by the same user-agent test it uses (vs/editor/common/config/fontInfo.js). */
function editorFont(): string {
  const agent = typeof navigator === "undefined" ? "" : navigator.userAgent ?? "";
  if (agent.includes("Macintosh")) return "Menlo, Monaco, 'Courier New', monospace";
  if (agent.includes("Windows")) return "Consolas, 'Courier New', monospace";
  return "'Droid Sans Mono', monospace";
}

/** The first lines of `text`, cut at a line end (only a single line longer than the limit is cut inside). */
export function plainLines(text: string): string[] {
  let head = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text; // without the byte order mark
  if (head.length > PLAIN_MAX_CHARS) {
    head = head.slice(0, PLAIN_MAX_CHARS);
    const end = Math.max(head.lastIndexOf("\n"), head.lastIndexOf("\r"));
    if (end > 0) head = head.slice(0, end).replace(/\r$/, "");
  }
  return head.split(NEWLINE, PLAIN_MAX_LINES);
}

/** A file's text, read-only and laid out like the editor, for as long as the editor is not there. It must not look focusable or editable. */
export const PlainText = memo(function PlainText({ text, wrap, reveal, onScroll }: { text: string; wrap: boolean; reveal?: Reveal; onScroll: (top: number, left: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => plainLines(text), [text]);
  // The gutter is as wide as the whole file needs, so the text does not move when the editor takes over.
  const digits = useMemo(() => Math.max(MIN_DIGITS, String(text.split(NEWLINE).length).length), [text]);
  const half = useRef<HTMLSpanElement>(null);
  const full = useRef<HTMLSpanElement>(null);
  /** Where the editor will wrap; no columns until the box has been measured (or while it has no size). */
  const [{ columns, fullWidth }, setFit] = useState({ columns: 0, fullWidth: 2 });
  // Before the first paint, and again when the box changes its size.
  useLayoutEffect(() => {
    const el = box.current;
    if (!wrap || !el) return;
    const measure = () => {
      const gutter = (el.childNodes[0]?.childNodes[0] as HTMLElement | undefined)?.getBoundingClientRect().width ?? 0;
      const n = half.current?.getBoundingClientRect().width ?? 0;
      const m = full.current?.getBoundingClientRect().width ?? 0;
      const next = { columns: wrapColumns(el.clientWidth - gutter, n), fullWidth: n > 0 && m > 0 ? m / n : 2 };
      setFit((was) => (was.columns === next.columns && was.fullWidth === next.fullWidth ? was : next));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [wrap, digits]);
  const rows = useMemo(() => lines.map((line) => wrapLine(line, columns, { tabSize: TAB_SIZE, fullWidth })), [lines, columns, fullWidth]);
  // Again once the lines are wrapped, which moves them; not on every later resize, which would undo his own scrolling.
  const measured = columns > 0;
  useLayoutEffect(() => {
    const el = box.current;
    const row = reveal && el?.childNodes[Math.min(Math.max(reveal.line, 1), lines.length) - 1] as HTMLElement | undefined;
    if (el && row) el.scrollTop = row.offsetTop - (el.clientHeight - row.offsetHeight) / 2;
  }, [reveal, lines, measured]);
  const gutter = { width: `calc(${GUTTER_RIGHT}px + ${digits}ch)`, paddingRight: GUTTER_RIGHT };
  const font = { fontFamily: editorFont() };
  return (
    <>
      <div ref={box} data-plain-text tabIndex={-1} onScroll={(e) => onScroll(e.currentTarget.scrollTop, e.currentTarget.scrollLeft)}
        style={font}
        className={`relative min-h-0 flex-1 cursor-default overflow-auto bg-[#fffffe] pt-[8px] ${TYPE} outline-hidden [tab-size:2] dark:bg-[#1e1e1e] dark:text-[#d4d4d4] ${wrap ? "[scrollbar-width:none]" : ""}`}>
        {rows.map(({ rows: parts, indent }, i) => (
          <div key={i} className={wrap ? "flex bg-inherit" : "flex w-max min-w-full bg-inherit"}>
            <span aria-hidden style={gutter} className="sticky left-0 flex-none select-none bg-inherit text-right text-muted-foreground">{i + 1}</span>
            <span className={wrap ? "min-w-0 flex-1 whitespace-pre" : "whitespace-pre"}>
              {parts.map((part, n) => <span key={n} className="block" style={n && indent ? { paddingLeft: `${indent}ch` } : undefined}>{part || <br />}</span>)}
            </span>
          </div>
        ))}
      </div>
      {wrap && (
        <div aria-hidden style={font} className={`absolute top-0 left-0 whitespace-pre ${TYPE} [visibility:hidden]`}>
          <span ref={half}>{"n"}</span><span ref={full}>{"ｍ"}</span>
        </div>
      )}
    </>
  );
});
