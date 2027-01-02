import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import type { ChatState } from "@/lib/managers.model.ts";
import { Brain, Check, ChevronRight, Copy, RotateCcw } from "lucide-react";
import type { AttachmentRef } from "../../attachments/attachments.types.ts";
import { ImageGrid } from "@/components/chat.images.tsx";
import { PictureContext } from "@/components/chat.picture.mark.tsx";
import { picturesOf } from "@/lib/picture.trail.ts";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { Markdown } from "@/components/claude.md.preview.tsx";
import { PathsProvider } from "@/components/chat.path.tsx";
import { StreamCaret } from "@/components/manager.chat.text.tsx";
import { plainMarkers } from "../../voice/voice.plain.ts";
import { useLang } from "@/lib/lang.use.ts";
import { words } from "../../lang/lang.ts";
import { thoughtLabel } from "@/lib/workspace.model.ts";

/** How long the Copy button shows "Copied", in ms. */
const COPIED_MS = 1500;

const SAY = words(
  { copyReply: "Copy reply", copy: "Copy", copied: "Copied", askAgain: "Ask again: puts your message back in the box", retry: "Retry" },
  { copyReply: "Salin jawaban", copy: "Salin", copied: "Disalin", askAgain: "Tanya lagi: pesan Anda ditaruh lagi di kotak", retry: "Coba lagi" },
);

/** A reply in the page's reading style: headings, lists and code from the dashboard's markdown renderer (text nodes only, no HTML). Its markdown is read again only when the text changes (or the page's language, for the buttons on code). */
export const Prose = memo(({ text, caret = false, quiet = false, noPreviews = false }: { text: string; caret?: boolean; quiet?: boolean; noPreviews?: boolean }) => {
  useLang();
  return (
    <div data-companion-text="" className={`flex min-w-0 flex-col break-words ${quiet ? "gap-2 text-sm leading-6 text-muted-foreground" : "gap-3 text-[15px] leading-[1.7]"} [&_code]:text-[0.9em] [&_h1]:mt-2 [&_h2]:mt-2 [&_h3]:mt-1 [&_li]:my-0.5 [&_ol]:my-0 [&_pre]:max-w-full [&_ul]:my-0`}>
      <PathsProvider text={text} caret={caret} noPreviews={noPreviews}><Markdown text={plainMarkers(text)} sources={!caret} /></PathsProvider>
      {caret && <p className="-mt-3"><StreamCaret /></p>}
    </div>
  );
});

/** What the owner said: a right-aligned bubble, with the images attached to it above, which its marks open; `owner` is the message uuid once it is stored. */
export const UserBubble = ({ children, images, owner }: { children: ReactNode; images?: readonly AttachmentRef[]; owner?: string }) => (
  <div className="flex w-full min-w-0 flex-col items-end gap-2">
    {images && images.length > 0 && <div className="max-w-[85%]"><ImageGrid images={images} align="end" owner={owner} numbered /></div>}
    <div data-companion-row="" className="max-w-[85%] rounded-[10px] bg-secondary px-3.5 py-2 text-[15px] leading-6 break-words whitespace-pre-wrap text-secondary-foreground"><PictureContext.Provider value={picturesOf(images, owner)}>{children}</PictureContext.Provider></div>
  </div>
);

/** A live message's images with the names the send answer gave (an echo carries none); either side alone when the other has none. */
export function withSentNames(live: readonly AttachmentRef[] | undefined, sent: readonly AttachmentRef[] | undefined): AttachmentRef[] | undefined {
  if (!live?.length) return sent?.length ? [...sent] : undefined;
  return live.map((r) => ({ ...r, ...(r.name ? {} : { name: sent?.find((x) => x.key === r.key)?.name }) })).map(({ name, ...r }) => (name ? { ...r, name } : r));
}

/** A reply action button: always visible on touch and under the last reply, on hover or focus with a mouse elsewhere. */
export const ACTION = "inline-flex size-8 items-center justify-center rounded-md text-muted-foreground opacity-100 outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11 [@media(hover:none)]:size-11 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/reply:opacity-100 [@media(hover:hover)]:group-hover/reply:opacity-100 [@media(hover:hover)]:group-data-[last]/reply:opacity-100";

/** Copy of a text (a whole reply, a system message); always visible on touch, on hover or focus with a mouse. */
export function CopyText({ text, label }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const t = SAY();
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => { setCopied(true); setTimeout(() => setCopied(false), COPIED_MS); },
      (e: unknown) => console.warn(`copy failed: ${(e as Error).message}`),
    );
  return (
    <Tooltip side="bottom" content={copied ? t.copied : t.copy}>
      <button type="button" onClick={copy} aria-label={copied ? t.copied : label ?? t.copyReply}className={ACTION}>
        {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
      </button>
    </Tooltip>
  );
}

/** Sends the last question again (only under the last reply, when no turn is running); `refill`: puts it back in the box, for him to send. `off`: in its place, not to be pressed. */
export const RetryReply = ({ onRetry, refill, off }: { onRetry: () => void; refill?: boolean; off?: boolean }) => (
  <Tooltip side="bottom" content={refill ? SAY().askAgain : SAY().retry}>
    <button type="button" onClick={onRetry} disabled={off} aria-label={refill ? SAY().askAgain : SAY().retry} className={`${ACTION} disabled:hover:bg-transparent disabled:hover:text-muted-foreground`}><RotateCcw aria-hidden className={off ? "size-4 opacity-50" : "size-4"} /></button>
  </Tooltip>
);

const DISCLOSURE = "group flex min-h-8 w-fit max-w-full cursor-pointer list-none items-center gap-1.5 rounded-md py-1 text-sm text-muted-foreground outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11 [&::-webkit-details-marker]:hidden";
const Chevron = () => <ChevronRight aria-hidden className="size-3.5 shrink-0 group-open:rotate-90 motion-safe:transition-transform" />;

/** How long each reply was thought about, measured on the streaming text (the finished message no longer carries its thinking). */
export function useThoughts(streaming: ChatState["streaming"]): Record<string, { ms: number; text: string }> {
  const [done, setDone] = useState<Record<string, { ms: number; text: string }>>({});
  const started = useRef<Record<string, { at: number; text: string }>>({});
  useEffect(() => {
    const now = Date.now();
    const finish = (id: string) => {
      const s = started.current[id];
      if (!s) return;
      delete started.current[id];
      setDone((d) => ({ ...d, [id]: { ms: now - s.at, text: s.text } }));
    };
    for (const [id, s] of Object.entries(streaming)) {
      if (s.thinking && !started.current[id]) started.current[id] = { at: now, text: s.thinking };
      else if (s.thinking && started.current[id]) started.current[id]!.text = s.thinking;
      if (s.text) finish(id);
    }
    for (const id of Object.keys(started.current)) if (!(id in streaming)) finish(id);
  }, [streaming]);
  return done;
}

/** Collapsed "Thought for 4s"; opens to what Claude thought, when it was captured. */
export function ThoughtRow({ ms, text }: { ms: number; text: string }) {
  return (
    <details className="min-w-0">
      <summary className={DISCLOSURE}><Chevron /><Brain aria-hidden className="size-3.5 shrink-0" />{thoughtLabel(ms)}</summary>
      {text && <p className="ml-5 border-l pl-3 text-sm leading-6 whitespace-pre-wrap text-muted-foreground">{text}</p>}
    </details>
  );
}
