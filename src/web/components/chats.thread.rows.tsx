import { memo } from "react";
import { BarChart3, Contact, ExternalLink, File as FileIcon, Film, Image, MapPin, MessageSquare, Mic, Music, Smile, Video, type LucideIcon } from "lucide-react";
import type { ChatMedia } from "../../chats/chats.types.ts";
import { fmtBytes } from "@/components/chat.images.tsx";
import { StickerStill, StillSquare, useStill } from "@/components/chats.still.tsx";
import { PeopleBubble, type BubbleActs } from "@/components/people.bubble.tsx";
import type { GetFile } from "@/components/people.file.tsx";
import { faceColor } from "@/components/people.list.tsx";
import { CHATS_SAY } from "@/lib/chats.say.ts";
import type { ShownChatMessage } from "@/lib/chats.store.ts";
import { chatTitle, eventText, lengthText, mediaText } from "@/lib/chats.words.ts";
import { useLang } from "@/lib/lang.use.ts";
import { rowKey } from "@/lib/people.text.ts";
import { clock } from "@/lib/people.words.ts";

const ICONS: Record<ChatMedia["kind"], LucideIcon> = {
  photo: Image, video: Video, round: Video, voice: Mic, audio: Music, file: FileIcon, sticker: Smile, gif: Film, location: MapPin, contact: Contact, poll: BarChart3, other: MessageSquare,
};

/** A person's name as it may stand on the page; "Someone" without one. */
export const personName = (name: string | null | undefined): string => chatTitle({ name: name ?? "", kind: "person" });
/** The text colour of the same person's round picture. */
const nameColor = (id: string): string => faceColor(id).split(" ").find((c) => c.startsWith("text-"))!;
/** What the message carries that is not drawn here. A photo without its picture is told like the rest. */
export const mediaOf = (m: ShownChatMessage): ChatMedia | null => (m.file ? null : m.media);
/** A shown photo in words: its file name is ours, so nobody hears or reads that. */
export const PHOTO: Pick<ChatMedia, "kind"> = { kind: "photo" };

/**
 * Icon or still, kind and name, size or length, and the way to the real Telegram: nothing of it is played here.
 * A sticker with a still is only its picture.
 */
function MediaLine({ media, web, get }: { media: ChatMedia; web: string | undefined; get: GetFile }) {
  const Icon = ICONS[media.kind];
  const text = mediaText(media);
  const still = useStill(media.still, get);
  if (media.kind === "sticker" && still.shown) return <StickerStill boxRef={still.ref} src={still.src} alt={text} />;
  const facts = [media.seconds ? lengthText(media.seconds) : "", media.size ? fmtBytes(media.size) : ""].filter(Boolean).join(" · ");
  return (
    <div data-media={media.kind} className="flex w-68 max-w-full items-center gap-2.5 rounded-md bg-foreground/5 p-2">
      {still.shown ? <StillSquare boxRef={still.ref} src={still.src} icon={Icon} />
        : <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground"><Icon className="size-5" /></span>}
      <div className="min-w-0 flex-1">
        <p dir="auto" title={text} className="line-clamp-2 text-sm font-medium [overflow-wrap:anywhere]">{text}</p>
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          {facts && <span className="tabular-nums">{facts}</span>}
          {web && <a href={web} target="_blank" rel="noopener noreferrer" className="focus-ring inline-flex items-center gap-1 rounded-xs font-medium text-tone-info-fg hover:underline pointer-coarse:min-h-touch">{CHATS_SAY().openIn}<ExternalLink aria-hidden className="size-3 shrink-0" /></a>}
        </p>
      </div>
    </div>
  );
}

export interface ChatBubbleProps {
  message: ShownChatMessage; name: string; tight: boolean; tail: boolean; flash: boolean; stop: boolean; acts: BubbleActs;
  /** More than one person writes here, so every run says who. */
  group: boolean;
  /** This chat in the real Telegram. */
  web: string | undefined;
  /** Something can be done with this message. */
  menu: boolean;
}

/** A Telegram message in the shared bubble. Memo: its parts are new objects each time, so it must not be drawn without need. */
export const ChatBubble = memo(function ChatBubble({ message: m, group, web, ...rest }: ChatBubbleProps) {
  useLang();
  const t = CHATS_SAY();
  const { quote } = m;
  const media = mediaOf(m);
  // An answer to something without words: "Photo", "Voice message", "File · budget.pdf"; before the quoted message is here, "Message".
  const message = quote && !quote.gone && !quote.text ? { ...m, quote: { ...quote, text: mediaText({ kind: m.quoteMedia ?? "other", name: quote.fileName }), fileName: null } } : m;
  return (
    <PeopleBubble {...rest} message={message}
      from={group && !m.mine ? { name: personName(m.from?.name), color: nameColor(m.from?.id ?? "") } : undefined}
      quoteFrom={group ? personName(m.quoteFrom) : undefined}
      forwarded={m.forwarded === null ? undefined : t.forwarded(personName(m.forwarded))}
      edited={m.edited ? t.edited : undefined}
      media={media ? { said: mediaText(media), line: <MediaLine media={media} web={web} get={rest.acts.file} />, free: media.kind === "sticker" && media.still !== undefined } : m.file ? { said: mediaText(PHOTO), line: null } : undefined} />
  );
});

/** A line of Telegram itself, in the middle: "Ana joined". The arrow keys reach it, but there is nothing to do with it. */
export const ChatEventRow = memo(function ChatEventRow({ message: m, stop }: { message: ShownChatMessage; stop: boolean }) {
  useLang();
  const text = eventText(m.event!);
  return (
    <li data-people-msg={rowKey(m)} data-seq={m.seq} data-chat-event="" tabIndex={stop ? 0 : -1} aria-label={`${clock(m.at)}: ${text}`} className="group/msg flex justify-center px-3 pt-2 outline-hidden">
      <p dir="auto" className="max-w-[90%] rounded-lg bg-background px-3 py-1 text-center text-xs [overflow-wrap:anywhere] text-muted-foreground shadow-xs group-focus-visible/msg:outline-2 group-focus-visible/msg:outline-ring group-focus-visible/msg:outline-solid">{text}</p>
    </li>
  );
});
