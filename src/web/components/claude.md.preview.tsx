import { createElement, type ReactNode } from "react";

/** Inline tokens: `code`, **bold**, *italic*, [text](http(s) url). Anything else (including other link schemes) stays plain text. */
const INLINE = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;

/** Inline markdown to React nodes; text is always a React string child, never HTML. */
export function renderInline(s: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of s.matchAll(INLINE)) {
    if (m.index > at) out.push(s.slice(at, m.index));
    const k = out.length;
    if (m[1] !== undefined) out.push(<code key={k} className="rounded-sm bg-muted px-1 font-mono text-[0.85em]">{m[1]}</code>);
    else if (m[2] !== undefined) out.push(<strong key={k}>{m[2]}</strong>);
    else if (m[3] !== undefined) out.push(<em key={k}>{m[3]}</em>);
    else out.push(<a key={k} href={m[5]} target="_blank" rel="noopener noreferrer" className="underline">{m[4]}</a>);
    at = m.index + m[0].length;
  }
  if (at < s.length) out.push(s.slice(at));
  return out;
}

const HEAD = /^(#{1,6})\s+(.+?)\s*#*$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBER = /^\s*\d+[.)]\s+(.*)$/;
const SIZE = ["", "text-xl", "text-lg", "text-base", "text-sm", "text-sm", "text-sm"];

/** Id of the heading rendered from source line `line` (0-based); the outline scrolls to it. */
export const headingId = (line: number): string => `md-line-${line}`;

/** Block-level markdown (headings, paragraphs, lists, fenced code) to React nodes. ponytail: no nesting, tables or quotes; they render as plain paragraphs. */
export function renderMarkdown(text: string): ReactNode[] {
  const lines = text.split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const h = HEAD.exec(line);
    const list = BULLET.test(line) ? BULLET : NUMBER.test(line) ? NUMBER : null;
    if (line.trimStart().startsWith("```")) {
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trimStart().startsWith("```"); i++) code.push(lines[i]!);
      i++;
      out.push(<pre key={out.length} className="overflow-auto rounded-sm bg-muted p-2 font-mono text-xs"><code>{code.join("\n")}</code></pre>);
    } else if (h) {
      const n = h[1]!.length;
      out.push(createElement(`h${n}`, { key: out.length, id: headingId(i), className: `${SIZE[n]} font-semibold` }, ...renderInline(h[2]!)));
      i++;
    } else if (list) {
      const items: ReactNode[] = [];
      for (; i < lines.length && list.test(lines[i]!); i++) items.push(<li key={items.length}>{renderInline(list.exec(lines[i]!)![1]!)}</li>);
      out.push(createElement(list === BULLET ? "ul" : "ol", { key: out.length, className: `${list === BULLET ? "list-disc" : "list-decimal"} pl-5` }, ...items));
    } else if (!line.trim()) i++;
    else {
      const para: string[] = [];
      for (; i < lines.length && lines[i]!.trim() && !HEAD.test(lines[i]!) && !BULLET.test(lines[i]!) && !NUMBER.test(lines[i]!) && !lines[i]!.trimStart().startsWith("```"); i++) para.push(lines[i]!.trim());
      out.push(<p key={out.length}>{renderInline(para.join(" "))}</p>);
    }
  }
  return out;
}

/** Rendered view of a markdown text; scrollable, so the outline can scroll it to a heading. */
export function Preview({ text, id }: { text: string; id?: string }) {
  return <div id={id} aria-label="Preview" className="flex max-h-[32rem] min-h-64 flex-col gap-2 overflow-auto rounded-md border p-3 text-sm break-words">{renderMarkdown(text)}</div>;
}
