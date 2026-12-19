import { Check, CheckCheck, Clock, FileText, ImageOff } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { fmtBytes } from "@/lib/machine.ts";
import { matchParts, mediaLabel, mediaUrl, timeLabel, type ChatMsg } from "@/lib/telegram.history.client.ts";
import type { TgHistoryMedia } from "../../telegram/telegram.verbs.types.ts";

/** DOM id of a message, the target of a reply quote. */
export const msgDomId = (id: number | string) => `tg-msg-${id}`;
const WRAP = "whitespace-pre-wrap [overflow-wrap:anywhere]";

/** Text with the search matches marked. */
export function Marked({ text, q }: { text: string; q: string }) {
  return <>{matchParts(text, q).map((p, i) => (p.hit ? <mark key={i} className="rounded-sm bg-tone-warning-bg px-0.5 text-inherit">{p.text}</mark> : p.text))}</>;
}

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
        <ImageOff aria-hidden className="size-4" />{label} not kept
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

/** The corner: time, then the state (owner ✓✓ received here; bot clock queued, ✓ sent, "Not sent" dropped), and "from dashboard". */
export function TgMeta({ msg }: { msg: ChatMsg }) {
  const state = msg.from === "owner" ? <CheckCheck aria-label="Received here" className="size-3.5" />
    : msg.status === "queued" ? <Clock aria-label="Waiting to send" className="size-3" />
    : msg.status === "dropped" ? <span className={cn("font-medium opacity-100", TONE_CLASSES.danger.text)}>Not sent</span>
    : <Check aria-label="Sent" className="size-3.5" />;
  return (
    <span className="float-right ml-2 mt-1.5 inline-flex translate-y-1 items-center gap-1 text-[11px] leading-none whitespace-nowrap tabular-nums opacity-70">
      {msg.viaDashboard && <span>from dashboard ·</span>}
      <time dateTime={msg.at}>{timeLabel(msg.at)}</time>{state}
    </span>
  );
}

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
}

/** One Telegram-like bubble: the owner's on the right in the accent colour, the bot's on the left; the last of a run has the tail. */
export function TelegramBubble({ msg, tight, tail, q = "", flash, onQuote, compact }: BubbleProps) {
  const owner = msg.from === "owner";
  const failed = msg.status === "dropped";
  return (
    <li id={compact ? undefined : msgDomId(msg.id)} className={cn("flex min-w-0", owner ? "justify-end" : "justify-start", tight ? "mt-0.5" : "mt-2")}>
      <div className={cn(
        "min-w-0 rounded-2xl px-3 py-1.5 text-sm shadow-xs max-w-[88%] sm:max-w-[70%]",
        owner ? "bg-primary text-primary-foreground [&_a]:underline" : "border bg-card text-card-foreground",
        tail && (owner ? "rounded-br-md" : "rounded-bl-md"),
        failed && "border-l-4 border-l-tone-danger",
        flash && "ring-2 ring-ring ring-offset-2 ring-offset-background",
      )}>
        {msg.forwarded && <p className="text-xs italic opacity-80">Forwarded</p>}
        {msg.replyTo && !compact && (
          <button type="button" onClick={() => onQuote?.(msg.replyTo!.id)} className="mb-1 block w-full min-w-0 rounded-sm border-l-2 border-current/60 pl-2 text-left text-xs focus-ring max-sm:min-h-touch">
            <span className="block font-medium">{msg.replyTo.from === "owner" ? "You" : "Bot"}</span>
            <span className="line-clamp-1 opacity-80 [overflow-wrap:anywhere]">{msg.replyTo.text}</span>
          </button>
        )}
        {msg.media && (compact
          ? <p className="text-xs opacity-80">{mediaLabel(msg.media)}</p>
          : <div className="my-1"><TgMedia media={msg.media} /></div>)}
        {msg.text && <p className={cn(WRAP, compact && "line-clamp-2 text-xs")}><Marked text={msg.text} q={q} /></p>}
        {msg.buttons.length > 0 && !compact && (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {msg.buttons.map((b) => <span key={b} title="Answer in Telegram" aria-disabled className="max-w-full rounded-md border border-current/30 px-2 py-0.5 text-xs opacity-70 [overflow-wrap:anywhere]">{b}</span>)}
          </div>
        )}
        <TgMeta msg={msg} />
      </div>
    </li>
  );
}
