import { memo, useLayoutEffect, useMemo, useRef } from "react";
import type { Reveal } from "@/components/workspace.editor.tsx";

/** The plain view is only a first look: the editor brings the rest of a long file. */
export const PLAIN_MAX_LINES = 2000;
export const PLAIN_MAX_CHARS = 200_000;
/** The editor's gutter right of its line numbers (10 px of decorations + 16 for folding); it has no glyph margin here. */
const GUTTER_RIGHT = 26;
/** The editor keeps room for at least this many digits (Monaco's `lineNumbersMinChars`). */
const MIN_DIGITS = 5;
const NEWLINE = /\r\n|\r|\n/;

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
  useLayoutEffect(() => {
    const el = box.current;
    const row = reveal && el?.childNodes[Math.min(Math.max(reveal.line, 1), lines.length) - 1] as HTMLElement | undefined;
    if (el && row) el.scrollTop = row.offsetTop - (el.clientHeight - row.offsetHeight) / 2;
  }, [reveal, lines]);
  const gutter = { width: `calc(${GUTTER_RIGHT}px + ${digits}ch)`, paddingRight: GUTTER_RIGHT };
  return (
    <div ref={box} data-plain-text tabIndex={-1} onScroll={(e) => onScroll(e.currentTarget.scrollTop, e.currentTarget.scrollLeft)}
      style={{ fontFamily: editorFont() }}
      className="relative min-h-0 flex-1 cursor-default overflow-auto bg-[#fffffe] pt-[8px] text-[13px] leading-[20px] tracking-normal outline-hidden [font-variant-ligatures:none] [tab-size:2] dark:bg-[#1e1e1e] dark:text-[#d4d4d4]">
      {lines.map((line, i) => (
        <div key={i} className={wrap ? "flex bg-inherit" : "flex w-max min-w-full bg-inherit"}>
          <span aria-hidden style={gutter} className="sticky left-0 flex-none select-none bg-inherit text-right text-muted-foreground">{i + 1}</span>
          <span className={wrap ? "min-w-0 flex-1 whitespace-pre-wrap pr-[12px] [overflow-wrap:anywhere]" : "whitespace-pre"}>{line || <br />}</span>
        </div>
      ))}
    </div>
  );
});
