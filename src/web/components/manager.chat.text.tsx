import { useContext, useState } from "react";
import { Check, Copy } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { ChatLink } from "@/components/chat.link.tsx";
import { LinkImages } from "@/components/chat.link.images.tsx";
import { PathedText, placedBlocks } from "@/components/chat.path.tsx";
import { PictureText } from "@/components/chat.picture.mark.tsx";
import { CodeScroll } from "@/components/code.scroll.tsx";
import { imageUrls, linkify } from "@/lib/chat.links.ts";
import { PathContext, useFileInfos } from "@/lib/chat.paths.context.ts";
import { splitPaths } from "@/lib/chat.paths.ts";
import { standsAlone, textBlocks } from "@/lib/chat.paths.place.ts";
import { splitMessage } from "@/lib/message.text.ts";

/** How long the Copy button shows "Copied". */
const COPIED_MS = 1500;

const SAY = words({ code: "code", copied: "Copied", copy: "Copy" }, { code: "kode", copied: "Tersalin", copy: "Salin" });

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard.writeText(code).then(
      () => { setCopied(true); setTimeout(() => setCopied(false), COPIED_MS); },
      (e: unknown) => console.warn(`copy code block failed: ${(e as Error).message}`),
    );
  return (
    <div className="my-2 min-w-0 overflow-hidden rounded-md border bg-muted/50">
      {/* Long lines scroll inside the block, never the page. */}
      <CodeScroll code={code} className="px-3 py-2 leading-relaxed" tools={(wrap) => (
        <div className="flex items-center gap-2 border-b px-3 py-1 text-xs text-muted-foreground">
          <span className="mr-auto truncate font-mono">{lang || SAY().code}</span>
          {wrap}
          <button
            type="button"
            onClick={copy}
            className="inline-flex min-h-7 items-center gap-1 rounded-sm px-1.5 outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
          >
            {copied ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}
            {copied ? SAY().copied : SAY().copy}
          </button>
        </div>
      )} />
    </div>
  );
}

/** Message text: plain text (pre-wrap), inline code and fenced blocks with Copy. Text nodes only, so model output cannot inject markup. */
export function MessageText({ text, caret = false }: { text: string; caret?: boolean }) {
  const read = (source: string) => {
    const segments = splitMessage(source);
    return { segments, parts: segments.map((s) => (s.kind === "text" ? linkify(s.text) : [])) };
  };
  const whole = read(text);
  // File paths in the text and in inline code; the server says which exist (not while the text still streams).
  const paths = whole.segments.flatMap((s, i) => (s.kind === "code" ? splitPaths(s.text) : s.kind === "text" ? whole.parts[i]!.flatMap((p) => (p.kind === "text" ? splitPaths(p.text) : [])) : []));
  const infos = useFileInfos(paths, useContext(PathContext).root, !caret);
  const draw = ({ segments, parts }: ReturnType<typeof read>) => segments.map((s, i) =>
    s.kind === "fence" ? <CodeBlock key={i} lang={s.lang} code={s.code} />
    : s.kind === "code" ? <code key={i} className="rounded-sm bg-muted px-1 py-px font-mono text-[0.9em]"><PathedText parts={splitPaths(s.text)} infos={infos} /></code>
    : <span key={i}>{parts[i]!.map((p, j) => (p.kind === "link" ? <ChatLink key={j} url={p.url} label={p.label} /> : <PictureText key={j} text={p.text}>{(t) => <PathedText parts={splitPaths(t)} infos={infos} />}</PictureText>))}</span>,
  );
  const blocks = infos.size ? textBlocks(text, (line) => standsAlone(line, infos)) : [];
  return (
    <div className="min-w-0 text-sm leading-relaxed break-words whitespace-pre-wrap">
      {/* A preview is a block of its own, so the line breaks that ended a block's text are dropped. */}
      {blocks.length ? placedBlocks(blocks.map((b, i) => <div key={i}>{draw(read(b.replace(/\n$/, "")))}</div>), blocks, infos) : draw(whole)}
      <LinkImages urls={imageUrls(whole.parts.flat())} />
      {caret && <StreamCaret />}
    </div>
  );
}

/** Blinking caret while text streams; steady under prefers-reduced-motion. */
export const StreamCaret = () => (
  <span aria-hidden className="ml-0.5 inline-block h-[1.1em] w-1.5 translate-y-0.5 bg-foreground/70 motion-safe:animate-pulse" />
);
