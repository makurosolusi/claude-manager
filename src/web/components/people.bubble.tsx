import { memo, useState, type ReactNode } from "react";
import { Ban, ChevronDown, CircleArrowUp, Paperclip, UserPlus } from "lucide-react";
import type { QuoteView } from "../../people/people.types.ts";
import { PeopleFile, PeoplePicture, type GetFile } from "@/components/people.file.tsx";
import { PeopleTick } from "@/components/people.list.tsx";
import { useLongPress } from "@/components/people.menu.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { shown } from "@/lib/inbox.thread.view.ts";
import { useLang } from "@/lib/lang.use.ts";
import { cutLong, emojiOnly, rowKey, textParts, type ShownMessage } from "@/lib/people.text.ts";
import { PEOPLE_SAY } from "@/lib/people.say.ts";
import { clock } from "@/lib/people.words.ts";

/** What a row can ask for. One object for the life of the conversation, so a row draws again only when its message changed. */
export interface BubbleActs {
  menu: (m: ShownMessage, row: HTMLElement) => void;
  jump: (q: QuoteView) => void;
  retry: (m: ShownMessage) => void;
  file: GetFile;
}

/** How much of a message its row says when the arrow keys reach it. */
const SPOKEN_CHARS = 500;
const domId =(key: string): string => `people-msg-${key}`;

/** Plain text with its addresses clickable; React writes both as text, never as markup. Nothing is fetched for a link. */
export function PlainText({ text }: { text: string }) {
  return <>{textParts(text).map((p, i) => (p.kind === "text" ? p.text : <a key={i} href={p.url} title={p.url} target="_blank" rel="noopener noreferrer" className="focus-ring rounded-xs text-tone-info-fg underline underline-offset-2 [overflow-wrap:anywhere]">{p.label}</a>))}</>;
}

/** The message an answer is about; in a bubble a click goes to it. */
export function Quote({ quote, name, onClick, className }: { quote: QuoteView; name: string; onClick?: () => void; className?: string }) {
  const t = PEOPLE_SAY();
  const who = quote.mine ? t.you : name;
  const body = (
    <>
      <span className={cn("block truncate text-xs font-semibold", quote.mine ? "text-tone-info-fg" : "text-role-4-fg")}>{who}</span>
      <span dir="auto" className="flex items-center gap-1 text-[13px] text-muted-foreground">
        {quote.fileName && !quote.gone && <Paperclip aria-hidden className="size-3 shrink-0" />}
        <span className="truncate">{quote.gone ? t.goneQuote :quote.text || shown(quote.fileName ?? "")}</span>
      </span>
    </>
  );
  const look = cn("block w-full min-w-0 rounded-md bg-foreground/5 px-2 py-1 text-left", className);
  return onClick && !quote.gone ? <button type="button" onClick={onClick} aria-label={t.goToFrom(who)} className={cn(look, "focus-ring hover:bg-foreground/10 pointer-coarse:min-h-touch")}>{body}</button> : <div className={look}>{body}</div>;
}

function Words({ text, spacer }: { text: string; spacer: ReactNode }) {
  const [open, setOpen] = useState(false);
  const cut = open ? null : cutLong(text);
  if (emojiOnly(text)) return <p className="px-0.5 pb-4 text-4xl leading-tight">{text}</p>;
  return (
    <>
      <p dir="auto" className="px-0.5 text-[15px] leading-5 whitespace-pre-wrap [overflow-wrap:anywhere] [unicode-bidi:isolate] sm:text-sm"><PlainText text={cut ?? text} />{cut !== null ? "…" : spacer}</p>
      {cut !== null && <button type="button" onClick={() => setOpen(true)} className="focus-ring mb-4 self-start rounded-sm px-0.5 text-sm font-medium text-tone-info-fg hover:underline pointer-coarse:min-h-touch">{PEOPLE_SAY().readMore}</button>}
    </>
  );
}

export interface BubbleProps {
  message: ShownMessage; name: string; /** Same sender just before. */ tight: boolean; /** Last of its run. */ tail: boolean; flash: boolean; /** The one row Tab stops on. */ stop: boolean; acts: BubbleActs;
  /** Who wrote it, where there is more than one: over the first bubble of a run, in this text colour. */
  from?: { name: string; color: string };
  /** The line that says where it was forwarded from. */
  forwarded?: string;
  /** This word before the time. */
  edited?: string;
  /** The quoted person's name, when it is not `name`. */
  quoteFrom?: string;
  /** Something that is not shown as a file: its line, and what a screen reader says for it (with a file: instead of its name). */
  media?: { said: string; line: ReactNode; /** It lies on the page itself, without a bubble: a sticker. */ free?: boolean };
  /** False: nothing can be done with this message, so it has no options button. */
  menu?: boolean;
}

/** One message. Own ones right in a soft tone, theirs left; the time and ticks sit inside, on the last line when there is room. */
export const PeopleBubble = memo(function PeopleBubble({ message: m, name, tight, tail, flash, stop, acts, from, forwarded, edited, quoteFrom, media, menu = true }: BubbleProps) {
  useLang();
  const { mine, file } = m;
  const key = rowKey(m);
  const press = useLongPress((el) => acts.menu(m, el));
  const failed = m.state === "failed";
  const picture = file?.picture === true && file.state !== "gone" && file.state !== "broken" && file.state !== "cancelled";
  const bare = m.kind === "msg" && picture && !m.text.trim();
  const asWide = bare && "w-0 min-w-full"; // a long name is cut at the picture's width and doesn't widen the bubble around it
  const now = Date.now();
  const time = (
    <span data-meta="" className={cn("absolute flex items-center gap-1 text-[11px] leading-4 tabular-nums select-none", bare ? "right-2 bottom-1.5 text-white [&_[data-tick=read]]:text-white" : "right-2 bottom-1 text-muted-foreground")}>
      {edited && <span>{edited}</span>}<time dateTime={new Date(m.at).toISOString()}>{clock(m.at)}</time>{m.state && <PeopleTick state={m.state} />}
    </span>
  );
  const spacer = <span aria-hidden className={cn("inline-block h-3", mine ? "w-15" : "w-10", edited && (mine ? "w-25" : "w-20"))} />;
  const t = PEOPLE_SAY();
  const special = m.kind === "deleted" ? { Icon: Ban, text: t.deleted } : m.kind === "unknown" ? { Icon: CircleArrowUp, text: t.unknown } : null;
  const spoken = special?.text ?? [forwarded, media?.said ?? (file ? shown(file.name) : ""), m.text.slice(0, SPOKEN_CHARS), edited].filter(Boolean).join(", ");
  return (
    <li id={domId(key)} data-people-msg={key} data-seq={m.seq} tabIndex={stop ? 0 : -1} aria-label={`${mine ? t.you : from?.name ?? name},${clock(m.at)}: ${spoken}`}
      className={cn("group/msg flex flex-col px-3 outline-hidden", mine ? "items-end" : "items-start", tight ? "pt-0.5" : "pt-2", flash && "bg-tone-info-bg motion-safe:transition-colors")}>
      {/* On a phone a little narrower, so the floating robot (60 px) fits beside it instead of on it. */}
      <div data-bubble={mine ? "mine" : "theirs"} data-companion-row="" {...(menu && press)}
        className={cn("relative flex max-w-[min(85%,36rem)] max-sm:max-w-[81%] min-w-20 flex-col gap-1 rounded-xl px-2 py-1.5 shadow-xs group-focus-visible/msg:outline-2 group-focus-visible/msg:outline-offset-2 group-focus-visible/msg:outline-ring group-focus-visible/msg:outline-solid pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none]",
          mine ? "bg-[color-mix(in_oklab,var(--tone-info-border)_45%,var(--background))]" : "bg-card dark:bg-[color-mix(in_oklab,var(--foreground)_14%,var(--background))]", tail && (mine ? "rounded-br-sm" : "rounded-bl-sm"), (picture || !m.text.trim()) && "px-1.5", bare && "p-1", edited && "min-w-28", media?.free && "bg-transparent shadow-none dark:bg-transparent")}>
        {special ? <p className="flex items-start gap-1.5 text-sm text-muted-foreground italic"><special.Icon aria-hidden className="mt-0.5 size-4 shrink-0" /><span>{special.text}{spacer}</span></p> : (
          <>
            {from && !tight && <p dir="auto" data-from="" title={from.name} className={cn("truncate px-0.5 text-xs font-semibold", from.color, asWide)}>{from.name}</p>}
            {forwarded && <p dir="auto" title={forwarded} className={cn("truncate px-0.5 text-xs text-muted-foreground italic", asWide)}>{forwarded}</p>}
            {m.quote && <Quote quote={m.quote} name={quoteFrom ?? name} onClick={m.quote.id ? () => acts.jump(m.quote!) : undefined} />}
            {media?.line}
            {file && (picture ? <PeoplePicture message={{ ...m, file }} name={name} now={now} get={acts.file} over={bare && time} /> : <PeopleFile message={{ ...m, file }} name={name} now={now} get={acts.file} />)}
            {m.text.trim() ? <Words text={m.text} spacer={spacer} /> : !bare && <span aria-hidden className="h-3.5" />}
          </>
        )}
        {!bare && time}
        {menu && <button type="button" tabIndex={-1} aria-label={t.messageOptions} onClick={(e) => acts.menu(m, e.currentTarget)}
          className={cn("absolute top-1 right-1 flex size-6 items-center justify-center rounded-full bg-popover/90 text-muted-foreground opacity-0 shadow-xs group-hover/msg:opacity-100 group-focus-visible/msg:opacity-100 hover:text-foreground pointer-coarse:hidden")}>
          <ChevronDown aria-hidden className="size-4" />
        </button>}
      </div>
      {failed && (
        <button type="button" onClick={() => acts.retry(m)} className="focus-ring mt-0.5 min-h-6 max-w-[85%] rounded-sm text-right text-xs [overflow-wrap:anywhere] text-tone-danger-fg pointer-coarse:min-h-touch">
          {m.local?.unsure && m.local.error ? m.local.error : `${t.notSent}${m.local?.error ? ` (${m.local.error.replace(/[.\s]+$/, "")})` : ""}.`}{" "}
          <span className="font-medium underline underline-offset-2">{m.local?.unsure ? t.checkNow : t.tryAgain}</span>
        </button>
      )}
      {m.state === "waiting" && m.local?.note && <p className="mt-0.5 max-w-[85%] text-right text-xs text-muted-foreground">{m.local.note}</p>}
    </li>
  );
});

/** The date over the messages of a day. It stays in sight while he scrolls; one that then lies over a message goes (`useChatScroll` marks it). */
export const DayLabel = ({ children }: { children: string }) => (
  <h3 data-day="" className="pointer-events-none sticky top-2 z-(--z-raised) mx-auto mt-3 mb-1 rounded-lg bg-popover px-3 py-1 text-xs text-muted-foreground shadow-md data-over:opacity-0 motion-safe:transition-opacity motion-safe:duration-200">{children}</h3>
);

/** "Ana joined with your code.": what happened, in the middle, not something they wrote. The buttons go once the owner wrote back. */
export function JoinedRow({ message: m, name, stop, onHello, onBlock }: { message: ShownMessage; name: string; stop: boolean; onHello?: () => void; onBlock?: () => void }) {
  const key = rowKey(m);
  const t = PEOPLE_SAY();
  const words = t.joined(shown(m.text) || name); // the row keeps the name their device had then
  return (
    <li id={domId(key)} data-people-msg={key} data-seq={m.seq} tabIndex={stop ? 0 : -1} aria-label={`${clock(m.at)}: ${words}`} className="group/msg flex justify-center px-3 pt-2 outline-hidden">
      <div data-bubble="joined" data-companion-row="" className="flex max-w-[90%] flex-col items-center gap-2 rounded-xl border bg-card px-4 py-2.5 text-center text-sm shadow-xs group-focus-visible/msg:outline-2 group-focus-visible/msg:outline-ring group-focus-visible/msg:outline-solid">
        <p className="flex items-center gap-2 [overflow-wrap:anywhere]"><UserPlus aria-hidden className="size-4 shrink-0 text-muted-foreground" />{words}</p>
        {(onHello || onBlock) && (
          <div className="flex flex-wrap justify-center gap-2">
            {onHello && <Button type="button" size="sm" onClick={onHello}>{t.sayHello}</Button>}
            {onBlock && <Button type="button" size="sm" variant="ghost" className="text-tone-danger-fg" onClick={onBlock}>{t.block}</Button>}
          </div>
        )}
      </div>
    </li>
  );
}

export const bubbleElement = (key: string): HTMLElement | null => document.getElementById(domId(key));
