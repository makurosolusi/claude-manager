import type { ReactNode } from "react";
import { FileText, ImageOff } from "lucide-react";
import { ChatBubble, type ChatStatus } from "@/components/chat.bubble.tsx";
import { fmtBytes } from "@/lib/machine.ts";
import { mediaLabel, mediaUrl, type ChatMsg } from "@/lib/telegram.history.client.ts";
import { TG_SAY } from "@/lib/telegram.words.ts";
import type { TgHistoryMedia } from "../../telegram/telegram.verbs.types.ts";

/** A photo, a video or a GIF inline (a click on a picture opens it in a new tab); a file as a chip; "not kept" as a grey box. */
export function TgMedia({ media }: { media: TgHistoryMedia }) {
  const url = mediaUrl(media);
  const label = mediaLabel(media);
  if (media.type === "document") {
    return (
      <span className="flex min-w-0 items-center gap-2 rounded-lg bg-background/20 px-2 py-1.5 text-xs">
        <FileText aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 truncate" title={media.name}>{label}</span>
        {media.bytes > 0 && <span className="shrink-0 opacity-70">{fmtBytes(media.bytes)}</span>}
      </span>
    );
  }
  if (!url) {
    return (
      <span className="flex h-24 w-48 max-w-full items-center justify-center gap-1.5 rounded-xl bg-muted text-xs text-muted-foreground">
        <ImageOff aria-hidden className="size-4" />{TG_SAY().notKept(label)}
      </span>
    );
  }
  const animation = media.type === "animation" && !/\.gif$/i.test(media.file ?? "");
  if (media.type === "video" || animation) {
    return <video src={url} controls={!animation} preload="metadata" playsInline muted={animation} loop={animation} autoPlay={animation} aria-label={label} className="max-h-80 max-w-full rounded-xl" />;
  }
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="block max-w-full focus-ring rounded-xl">
      <img src={url} alt={media.name || label} loading="lazy" className="max-h-80 max-w-full rounded-xl object-contain" />
    </a>
  );
}

/** The state: the owner's "received here"; the bot's queued, sent or dropped. */
const statusOf = (msg: ChatMsg): ChatStatus =>
  msg.from === "owner" ? "received" : msg.status === "queued" ? "waiting" : msg.status === "dropped" ? "failed" : "sent";

export interface BubbleProps {
  msg: ChatMsg;
  tight: boolean;
  tail: boolean;
  q?: string;
  /** The message flashes a ring (a reply quote jumped to it). */
  flash?: boolean;
  onQuote?: (id: number) => void;
  /** The widget's small bubbles: two lines, media as a label. */
  compact?: boolean;
  /** The bot's name and initial on the first of its run. */
  botName?: string;
  /** Under the bubble. */
  action?: ReactNode;
}

/** One Telegram message on the shared bubble: the owner's is mine, the bot's is theirs. Its text is from outside, so never trusted. */
export function TelegramBubble({ msg, tight, tail, q, flash, onQuote, compact, botName, action }: BubbleProps) {
  const owner = msg.from === "owner";
  return (
    <ChatBubble id={compact ? undefined : msg.id} side={owner ? "mine" : "theirs"} name={owner ? undefined : botName} text={msg.text} at={msg.at}
      status={statusOf(msg)} note={msg.viaDashboard ? TG_SAY().fromDashboard : undefined} tight={tight} tail={tail} q={q} flash={flash} compact={compact} action={action}
      footer={msg.buttons.length > 0 && !compact && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {msg.buttons.map((b) => <span key={b} title={TG_SAY().answerThere} aria-disabled className="max-w-full rounded-md border border-current/30 px-2 py-0.5 text-xs opacity-70 [overflow-wrap:anywhere]">{b}</span>)}
        </div>
      )}>
      {msg.forwarded && <p className="text-xs italic opacity-80">{TG_SAY().forwarded}</p>}
      {msg.replyTo && !compact && (
        <button type="button" onClick={() => onQuote?.(msg.replyTo!.id)} className="mb-1 block w-full min-w-0 rounded-sm border-l-2 border-current/60 pl-2 text-left text-xs focus-ring max-sm:min-h-touch">
          <span className="block font-medium">{msg.replyTo.from === "owner" ? TG_SAY().you : TG_SAY().bot}</span>
          <span className="line-clamp-1 opacity-80 [overflow-wrap:anywhere]">{msg.replyTo.text}</span>
        </button>
      )}
      {msg.media && (compact
        ? <p className="text-xs opacity-80">{mediaLabel(msg.media)}</p>
        : <div className="my-1"><TgMedia media={msg.media} /></div>)}
    </ChatBubble>
  );
}
