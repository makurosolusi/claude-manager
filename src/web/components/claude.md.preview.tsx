import { Component, createElement, useContext, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { FullPathContext, PathText } from "@/components/chat.path.tsx";
import { MarkdownPlaceContext, type MarkdownPlace } from "@/lib/chat.paths.context.ts";
import { PictureText } from "@/components/chat.picture.mark.tsx";
import { CodeScroll } from "@/components/code.scroll.tsx";
import { ScrollFade } from "@/components/ui/scroll.fade.tsx";
import { inlineTokens } from "@/lib/markdown.inline.ts";
import { splitSources } from "@/lib/markdown.sources.ts";
import { SourcesChip } from "@/components/sources.chip.tsx";
import { words } from "../../lang/lang.ts";

/** Deepest bold/italic/link nesting parsed; deeper text is shown as it is. */
const INLINE_DEPTH = 4;
/** Deepest quote nesting rendered as quotes; deeper lines are shown as plain text. */
export const QUOTE_DEPTH = 8;

const pathed = (words: string): ReactNode => (words.includes("/") ? <PathText text={words} /> : words);

/** A link to a dashboard page inside a sentence: same tab, underlined, with more to tap on a phone. */
export const JumpLink = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} className="rounded-sm font-medium text-primary underline underline-offset-2 focus-ring max-sm:py-2">{children}</a>
);

/** Inline markdown (`code`, **bold**, *italic*, [text](http(s) url)) to React nodes; text is always a React string child, never
 *  HTML. Bold, italic and link text are parsed again inside, so `code` in a bold list item renders as code, not backticks.
 *  `jump` also links `[text](#/page)`, for our own release notes. */
export function renderInline(s: string, depth = 0, links = true, jump = false): ReactNode[] {
  if (depth > INLINE_DEPTH) return [s];
  return inlineTokens(s, jump).map((t, k) => {
    // A path links only inside a chat reply (PathsProvider), a picture mark only where the chat knows its picture (PictureContext).
    if (t.t === "text") return t.v.includes("[") ? <PictureText key={k} text={t.v}>{pathed}</PictureText> : t.v.includes("/") ? <PathText key={k} text={t.v} /> : t.v;
    if (t.t === "code") return <code key={k} className="rounded-sm bg-muted px-1 font-mono text-[0.85em]">{t.v.includes("/") ? <PathText text={t.v} /> : t.v}</code>;
    if (t.t === "strong") return <strong key={k}>{renderInline(t.v, depth + 1, links, jump)}</strong>;
    if (t.t === "em") return <em key={k}>{renderInline(t.v, depth + 1, links, jump)}</em>;
    if (!links) return <span key={k}>{renderInline(t.v, depth + 1, links)} ({t.href})</span>; // untrusted text: the address is shown, never made clickable
    if (t.href.startsWith("#/")) return <JumpLink key={k} href={t.href}>{renderInline(t.v, depth + 1)}</JumpLink>;
    return <a key={k} href={t.href} target="_blank" rel="noopener noreferrer" className="underline">{renderInline(t.v, depth + 1)}</a>;
  });
}

/** A paragraph's or list item's text; with `sources`, a run of source links ending it becomes one chip (`chipped`: it then holds a
 *  panel, so its box must not be a `<p>` or `<span>`). */
function ending(s: string, links: boolean, jump: boolean, sources: boolean): { nodes: ReactNode[]; chipped: boolean } {
  const run = sources && links ? splitSources(s) : null;
  if (!run) return { nodes: renderInline(s, 0, links, jump), chipped: false };
  const head = renderInline(run.head, 0, links, jump);
  return { nodes: [...head, run.head ? " " : "", <SourcesChip key="sources" sources={run.sources} />, run.tail], chipped: true };
}

/** How long the code-block Copy button shows "Copied", in ms. */
const COPIED_MS = 1500;

const SAY = words(
  { copied: "Copied", copy: "Copy", copyWhat: (lang: string) => `Copy ${lang || "code"}`, done: "Done", notDone: "Not done", preview: "Preview" },
  { copied: "Tersalin", copy: "Salin", copyWhat: (lang) => `Salin ${lang || "kode"}`, done: "Selesai", notDone: "Belum selesai", preview: "Preview" },
);

/** A fenced code block with its language, Wrap lines when a line is cut, and a Copy button. */
export function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => navigator.clipboard.writeText(code).then(
    () => { setCopied(true); setTimeout(() => setCopied(false), COPIED_MS); },
    (e: unknown) => console.warn(`copy code block failed: ${e instanceof Error ? e.message : String(e)}`),
  );
  return (
    <div className="overflow-hidden rounded-md bg-foreground/[0.05]">
      <CodeScroll code={code} className="p-3 leading-5" tools={(wrap) => (
        <div className="flex h-8 items-center gap-1 px-2 text-xs text-muted-foreground">
          <span className="mr-auto font-mono">{lang || "text"}</span>
          {wrap}
          <button type="button" onClick={copy} aria-label={copied ? SAY().copied : SAY().copyWhat(lang)} className="inline-flex h-6 items-center gap-1 rounded px-1.5 outline-hidden hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:h-11">
            {copied ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}{copied ? SAY().copied : SAY().copy}
          </button>
        </div>
      )} />
    </div>
  );
}

const HEAD = /^(#{1,6})[ \t]+(.*)$/;
const BULLET = /^(\s*)[-*+]\s+(.*)$/;
const NUMBER = /^(\s*)\d+[.)]\s+(.*)$/;
const TASK = /^\[([ xX])\]\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const FENCE = /^\s*(`{3,})\s*([\w+#.-]*)/;
const FENCE_END = /^\s*(`{3,})\s*$/;
const SIZE = ["", "text-xl", "text-lg", "text-base", "text-sm", "text-sm", "text-sm"];

/** Id of the heading rendered from source line `line` (0-based); the outline scrolls to it. */
export const headingId = (line: number): string => `md-line-${line}`;

/** A heading's text without its optional closing #s ("## A ##" → "A"); a loop, so a long line costs one pass. */
function headText(raw: string): string {
  const t = raw.trimEnd();
  let k = t.length;
  while (k > 0 && t[k - 1] === "#") k--;
  return k < t.length && (k === 0 || /\s/.test(t[k - 1]!)) ? t.slice(0, k).trimEnd() : t;
}

/** A table row's cells: outer pipes dropped, `\|` kept as a pipe inside a cell. */
const cells = (line: string): string[] => line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
const isTable = (lines: string[], i: number) => lines[i]!.includes("|") && TABLE_SEP.test(lines[i + 1] ?? "");
const startsBlock = (lines: string[], i: number) => {
  const l = lines[i]!;
  return HEAD.test(l) || BULLET.test(l) || NUMBER.test(l) || FENCE.test(l) || QUOTE.test(l) || RULE.test(l) || isTable(lines, i);
};

function listItem(text: string, indent: number, key: number, links: boolean, jump: boolean, sources: boolean): ReactNode {
  const task = TASK.exec(text);
  const style = indent ? { marginLeft: `${Math.min(indent, 8) * 0.5}rem` } : undefined;
  if (!task) return <li key={key} style={style}>{ending(text, links, jump, sources).nodes}</li>;
  const done = task[1] !== " ";
  const said = ending(task[2]!, links, false, sources);
  return (
    <li key={key} style={style} className="flex list-none items-start gap-2 -ml-5">
      <input type="checkbox" checked={done} disabled readOnly aria-label={done ? SAY().done : SAY().notDone} className="mt-1.5 size-3.5 shrink-0 accent-primary" />
      {createElement(said.chipped ? "div" : "span", { className: done ? "text-muted-foreground line-through" : undefined }, ...said.nodes)}
    </li>
  );
}

/** Block-level markdown (headings, paragraphs, lists with task items, tables, quotes, rules, fenced code) to React nodes.
 *  `links: false` shows `text (url)` as plain text instead of an `<a>`, for text that is not ours (a remote's report).
 *  `jump` links `[text](#/page)` in paragraphs and list items.
 *  `place` puts file previews between the blocks.
 *  `sources` turns a run of source links ending a paragraph or list item into one chip; not for a streaming text.
 *  ponytail: nested lists are indented items, not nested lists; table alignment is ignored. */
export function renderMarkdown(text: string, opts: { links?: boolean; depth?: number; jump?: boolean; place?: MarkdownPlace; sources?: boolean } = {}): ReactNode[] {
  const links = opts.links ?? true;
  const jump = opts.jump ?? false;
  const chip = opts.sources ?? false;
  const depth = opts.depth ?? 0;
  const lines = text.split("\n");
  const out: ReactNode[] = [];
  const sources: string[] = [];
  const alone = (l: string) => opts.place?.alone(l) ?? false;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const from = i;
    const h = HEAD.exec(line);
    const list = BULLET.test(line) ? BULLET : NUMBER.test(line) ? NUMBER : null;
    const fence = FENCE.exec(line);
    if (fence) {
      const code: string[] = [];
      // Only a run of backticks at least as long as the opening one closes the block, so a ``` inside a ```` block stays code.
      const closes = (l: string) => (FENCE_END.exec(l)?.[1]!.length ?? 0) >= fence[1]!.length;
      for (i++; i < lines.length && !closes(lines[i]!); i++) code.push(lines[i]!);
      i++;
      out.push(<CodeBlock key={out.length} code={code.join("\n")} lang={fence[2] ?? ""} />);
    } else if (h) {
      const n = h[1]!.length;
      out.push(createElement(`h${n}`, { key: out.length, id: headingId(i), className: `${SIZE[n]} font-semibold` }, ...renderInline(headText(h[2]!), 0, links)));
      i++;
    } else if (isTable(lines, i)) {
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i]!.includes("|") && lines[i]!.trim(); i++) rows.push(cells(lines[i]!));
      out.push(
        // The fade is the sign that a wide table goes on; its scroll bar stays, for a mouse.
        <div key={out.length} className="max-w-full rounded-md bg-foreground/[0.04]">
          <FullPathContext.Provider value><ScrollFade className="[scrollbar-width:auto] [&::-webkit-scrollbar]:block"><table className="w-full border-collapse text-sm">
            <thead className="bg-muted/60"><tr>{head.map((c, j) => <th key={j} className="border-b px-3 py-1.5 text-left font-semibold">{renderInline(c, 0, links)}</th>)}</tr></thead>
            <tbody>{rows.map((r, j) => <tr key={j} className="border-b last:border-0">{head.map((_, k) => <td key={k} className="px-3 py-1.5 align-top">{renderInline(r[k] ?? "", 0, links)}</td>)}</tr>)}</tbody>
          </table></ScrollFade></FullPathContext.Provider>
        </div>,
      );
    } else if (list) {
      const items: ReactNode[] = [];
      for (; i < lines.length && list.test(lines[i]!); i++) {
        const m = list.exec(lines[i]!)!;
        items.push(listItem(m[2]!, m[1]!.length, items.length, links, jump, chip));
      }
      out.push(createElement(list === BULLET ? "ul" : "ol", { key: out.length, className: `${list === BULLET ? "list-disc" : "list-decimal"} pl-5` }, ...items));
    } else if (QUOTE.test(line)) {
      const quote: string[] = [];
      for (; i < lines.length && QUOTE.test(lines[i]!); i++) quote.push(QUOTE.exec(lines[i]!)![1]!);
      const inner = quote.join("\n");
      out.push(<blockquote key={out.length} className="flex flex-col gap-2 border-l-2 pl-3 text-muted-foreground">{depth + 1 < QUOTE_DEPTH ? renderMarkdown(inner, { links, depth: depth + 1, sources: chip }) :<p className="whitespace-pre-wrap">{inner}</p>}</blockquote>);
    } else if (RULE.test(line)) {
      out.push(<hr key={out.length} className="border-border" />);
      i++;
    } else if (!line.trim()) i++;
    else {
      const para: string[] = [];
      const solo = alone(line);
      for (; i < lines.length && lines[i]!.trim() && (para.length === 0 || (!startsBlock(lines, i) && alone(lines[i]!) === solo)); i++) para.push(lines[i]!.trim());
      const said = ending(para.join(" "), links, jump, chip);
      out.push(createElement(said.chipped ? "div" : "p", { key: out.length }, ...said.nodes));
    }
    if (out.length > sources.length) sources.push(lines.slice(from, i).join("\n"));
  }
  return opts.place ? opts.place.wrap(out, sources) : out;
}

/** Shows the text as plain preformatted text when rendering its markdown throws, so a bad reply never blanks the page. */
export class MarkdownBoundary extends Component<{ text: string; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override componentDidCatch(e: unknown) { console.warn(`markdown render failed for a ${this.props.text.length}-character text, shown as plain text: ${e instanceof Error ? e.message : String(e)}`); }
  override componentDidUpdate(prev: { text: string }) { if (prev.text !== this.props.text && this.state.failed) this.setState({ failed: false }); }
  override render() { return this.state.failed ? <pre className="font-sans whitespace-pre-wrap">{this.props.text}</pre> : this.props.children; }
}

const Rendered = ({ text, links, jump, sources }: { text: string; links: boolean; jump?: boolean; sources?: boolean }) => <>{renderMarkdown(text, { links, jump, sources, place: useContext(MarkdownPlaceContext) })}</>;

/** Markdown rendered inside an error boundary (the way every view should show markdown); `links={false}` for text that is not ours. */
export const Markdown = ({ text, links = true, jump, sources }: { text: string; links?: boolean; jump?: boolean; sources?: boolean }) => <MarkdownBoundary text={text}><Rendered text={text} links={links} jump={jump} sources={sources} /></MarkdownBoundary>;

/** Rendered view of a markdown text; scrollable, so the outline can scroll it to a heading. */
export function Preview({ text, id }: { text: string; id?: string }) {
  return <div id={id} aria-label={SAY().preview} className="flex max-h-[32rem] min-h-64 flex-col gap-2 overflow-auto rounded-md bg-foreground/[0.04] p-3 text-sm break-words"><Markdown text={text} /></div>;
}
