import { createElement, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";

/** Inline tokens: `code`, **bold**, *italic*, [text](http(s) url). Anything else (including other link schemes) stays plain text. */
const INLINE = /`([^`]+)`|\*\*(.+?)\*\*(?!\*)|\*([^*\s][^*]*)\*|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;

/** Inline markdown to React nodes; text is always a React string child, never HTML. Bold, italic and link text are parsed
 *  again inside, so `code` in a bold list item renders as code instead of showing its backticks. */
export function renderInline(s: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of s.matchAll(INLINE)) {
    if (m.index > at) out.push(s.slice(at, m.index));
    const k = out.length;
    if (m[1] !== undefined) out.push(<code key={k} className="rounded-sm bg-muted px-1 font-mono text-[0.85em]">{m[1]}</code>);
    else if (m[2] !== undefined) out.push(<strong key={k}>{renderInline(m[2])}</strong>);
    else if (m[3] !== undefined) out.push(<em key={k}>{renderInline(m[3])}</em>);
    else out.push(<a key={k} href={m[5]} target="_blank" rel="noopener noreferrer" className="underline">{renderInline(m[4]!)}</a>);
    at = m.index + m[0].length;
  }
  if (at < s.length) out.push(s.slice(at));
  return out;
}

/** How long the code-block Copy button shows "Copied", in ms. */
const COPIED_MS = 1500;

/** A fenced code block with its language and a Copy button. */
export function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => navigator.clipboard.writeText(code).then(
    () => { setCopied(true); setTimeout(() => setCopied(false), COPIED_MS); },
    (e: unknown) => console.warn(`copy code block failed: ${e instanceof Error ? e.message : String(e)}`),
  );
  return (
    <div className="overflow-hidden rounded-md border bg-muted/60">
      <div className="flex h-8 items-center justify-between border-b px-2 text-xs text-muted-foreground">
        <span className="font-mono">{lang || "text"}</span>
        <button type="button" onClick={copy} aria-label={copied ? "Copied" : `Copy ${lang || "code"}`} className="inline-flex h-6 items-center gap-1 rounded px-1.5 outline-hidden hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:h-11">
          {copied ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}{copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-auto p-3 font-mono text-xs leading-5"><code>{code}</code></pre>
    </div>
  );
}

const HEAD = /^(#{1,6})\s+(.+?)\s*#*$/;
const BULLET = /^(\s*)[-*+]\s+(.*)$/;
const NUMBER = /^(\s*)\d+[.)]\s+(.*)$/;
const TASK = /^\[([ xX])\]\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const FENCE = /^\s*```\s*([\w+#.-]*)/;
const SIZE = ["", "text-xl", "text-lg", "text-base", "text-sm", "text-sm", "text-sm"];

/** Id of the heading rendered from source line `line` (0-based); the outline scrolls to it. */
export const headingId = (line: number): string => `md-line-${line}`;

/** A table row's cells: outer pipes dropped, `\|` kept as a pipe inside a cell. */
const cells = (line: string): string[] => line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
const isTable = (lines: string[], i: number) => lines[i]!.includes("|") && TABLE_SEP.test(lines[i + 1] ?? "");
const startsBlock = (lines: string[], i: number) => {
  const l = lines[i]!;
  return HEAD.test(l) || BULLET.test(l) || NUMBER.test(l) || FENCE.test(l) || QUOTE.test(l) || RULE.test(l) || isTable(lines, i);
};

function listItem(text: string, indent: number, key: number): ReactNode {
  const task = TASK.exec(text);
  const style = indent ? { marginLeft: `${Math.min(indent, 8) * 0.5}rem` } : undefined;
  if (!task) return <li key={key} style={style}>{renderInline(text)}</li>;
  const done = task[1] !== " ";
  return (
    <li key={key} style={style} className="flex list-none items-start gap-2 -ml-5">
      <input type="checkbox" checked={done} disabled readOnly aria-label={done ? "Done" : "Not done"} className="mt-1.5 size-3.5 shrink-0 accent-primary" />
      <span className={done ? "text-muted-foreground line-through" : undefined}>{renderInline(task[2]!)}</span>
    </li>
  );
}

/** Block-level markdown (headings, paragraphs, lists with task items, tables, quotes, rules, fenced code) to React nodes.
 *  ponytail: nested lists are indented items, not nested lists; table alignment is ignored. */
export function renderMarkdown(text: string): ReactNode[] {
  const lines = text.split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const h = HEAD.exec(line);
    const list = BULLET.test(line) ? BULLET : NUMBER.test(line) ? NUMBER : null;
    const fence = FENCE.exec(line);
    if (fence) {
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trimStart().startsWith("```"); i++) code.push(lines[i]!);
      i++;
      out.push(<CodeBlock key={out.length} code={code.join("\n")} lang={fence[1] ?? ""} />);
    } else if (h) {
      const n = h[1]!.length;
      out.push(createElement(`h${n}`, { key: out.length, id: headingId(i), className: `${SIZE[n]} font-semibold` }, ...renderInline(h[2]!)));
      i++;
    } else if (isTable(lines, i)) {
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i]!.includes("|") && lines[i]!.trim(); i++) rows.push(cells(lines[i]!));
      out.push(
        <div key={out.length} className="max-w-full overflow-x-auto rounded-md border">
          <table className="w-full border-collapse text-sm">
            <thead className="bg-muted/60"><tr>{head.map((c, j) => <th key={j} className="border-b px-3 py-1.5 text-left font-semibold">{renderInline(c)}</th>)}</tr></thead>
            <tbody>{rows.map((r, j) => <tr key={j} className="border-b last:border-0">{head.map((_, k) => <td key={k} className="px-3 py-1.5 align-top">{renderInline(r[k] ?? "")}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
    } else if (list) {
      const items: ReactNode[] = [];
      for (; i < lines.length && list.test(lines[i]!); i++) {
        const m = list.exec(lines[i]!)!;
        items.push(listItem(m[2]!, m[1]!.length, items.length));
      }
      out.push(createElement(list === BULLET ? "ul" : "ol", { key: out.length, className: `${list === BULLET ? "list-disc" : "list-decimal"} pl-5` }, ...items));
    } else if (QUOTE.test(line)) {
      const quote: string[] = [];
      for (; i < lines.length && QUOTE.test(lines[i]!); i++) quote.push(QUOTE.exec(lines[i]!)![1]!);
      out.push(<blockquote key={out.length} className="flex flex-col gap-2 border-l-2 pl-3 text-muted-foreground">{renderMarkdown(quote.join("\n"))}</blockquote>);
    } else if (RULE.test(line)) {
      out.push(<hr key={out.length} className="border-border" />);
      i++;
    } else if (!line.trim()) i++;
    else {
      const para: string[] = [];
      for (; i < lines.length && lines[i]!.trim() && (para.length === 0 || !startsBlock(lines, i)); i++) para.push(lines[i]!.trim());
      out.push(<p key={out.length}>{renderInline(para.join(" "))}</p>);
    }
  }
  return out;
}

/** Rendered view of a markdown text; scrollable, so the outline can scroll it to a heading. */
export function Preview({ text, id }: { text: string; id?: string }) {
  return <div id={id} aria-label="Preview" className="flex max-h-[32rem] min-h-64 flex-col gap-2 overflow-auto rounded-md border p-3 text-sm break-words">{renderMarkdown(text)}</div>;
}
