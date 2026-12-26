import type { ReactNode } from "react";
import { words } from "../../lang/lang.ts";
import { Check, CheckCheck, CircleAlert, Clock } from "lucide-react";
import { Markdown } from "@/components/claude.md.preview.tsx";
import { animalOf, ManagerAvatar } from "@/components/manager.avatar.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { matchParts, timeLabel } from "@/lib/telegram.history.client.ts";

/** DOM id of a message, the target of a reply quote. */
export const msgDomId = (id: number | string) => `chat-msg-${id}`;
const FACE_PX = 28;

/** Text with the search matches marked. */
export function Marked({ text, q }: { text: string; q: string }) {
  return <>{matchParts(text, q).map((p, i) => (p.hit ? <mark key={i} className="rounded-sm bg-tone-warning-bg px-0.5 text-inherit">{p.text}</mark> : p.text))}</>;
}

const FENCE = /^\s*(`{3,})/;
const FENCE_END = /^\s*(`{3,})\s*$/;
/** List items, quotes and table rows stay with the line before them. */
const CONTINUES = /^\s*([-*+]\s|\d+[.)]\s|>)|\|/;
/** A paragraph the renderer keeps (String.trim leaves U+200B), standing for an empty line. */
const EMPTY_LINE = "​";

/** The markdown renderer joins a paragraph's lines; a chat message keeps them, so each plain line outside code becomes its own block. */
function keepBreaks(text: string): string {
  const out: string[] = [];
  let fence = 0;
  for (const line of text.trim().split("\n")) {
    if (fence) {
      out.push(line);
      if ((FENCE_END.exec(line)?.[1]!.length ?? 0) >= fence) fence = 0;
      continue;
    }
    if (out.length && !CONTINUES.test(line)) out.push("");
    out.push(line.trim() ? line : EMPTY_LINE);
    fence = FENCE.exec(line)?.[1]!.length ?? 0;
  }
  return out.join("\n");
}

export type ChatStatus = "waiting" | "sent" | "received" | "failed";
const SAY = words(
  { waiting: "Waiting to send", sent: "Sent", received: "Received here", failed: "Not sent", automatic: "Automatic reply ·" },
  { waiting: "Menunggu dikirim", sent: "Terkirim", received: "Diterima di sini", failed: "Tidak terkirim", automatic: "Balasan otomatis ·" },
);
const TICKS = {
  waiting: <Clock aria-hidden className="size-3" />,
  sent: <Check aria-hidden className="size-3.5" />,
  received: <CheckCheck aria-hidden className="size-3.5" />,
};

function Status({ status }: { status: ChatStatus }) {
  if (status === "failed") return <span className={cn("inline-flex items-center gap-1 font-medium", TONE_CLASSES.danger.text)}><CircleAlert aria-hidden className="size-3" />{SAY().failed}</span>;
  return <span role="img" aria-label={SAY()[status]} title={SAY()[status]} className="inline-flex">{TICKS[status]}</span>;
}

function Face({ name, animal }: { name: string; animal?: string | null }) {
  if (animalOf(animal)) return <ManagerAvatar animal={animal} call={name} size={FACE_PX} />;
  return <span aria-hidden title={name} className="flex size-7 items-center justify-center rounded-full border bg-muted text-xs font-semibold text-muted-foreground">{name.charAt(0).toUpperCase()}</span>;
}

export interface ChatBubbleProps {
  id?: number | string;
  /** Mine sits right in the accent colour, theirs left on a card. */
  side: "mine" | "theirs";
  text: string;
  /** ISO time. */
  at: string;
  /** Same sender just before: sits closer, without name or face. */
  tight: boolean;
  /** Last of its run: carries the tail. */
  tail: boolean;
  /** Links are clickable only in text the caller trusts; images and HTML are never rendered either way. */
  trusted?: boolean;
  /** Sender's name: shown with a face (the animal's, else the initial) on the first of a run. */
  name?: string;
  animal?: string | null;
  status?: ChatStatus;
  /** Written by no person: tagged "Automatic reply". */
  automatic?: boolean;
  /** Short words before the time, e.g. "from dashboard". */
  note?: string;
  /** Search text: the message then shows as plain text with the matches marked. */
  q?: string;
  /** The bubble flashes a ring (a reply quote jumped to it). */
  flash?: boolean;
  /** A small preview: two plain lines. */
  compact?: boolean;
  /** Above the text: forwarded line, reply quote, media. */
  children?: ReactNode;
  /** Below the text, inside the bubble. */
  footer?: ReactNode;
  /** Under the bubble: an action card. */
  action?: ReactNode;
}

/** One chat message, for Telegram and friends' conversations alike. */
export function ChatBubble(p: ChatBubbleProps) {
  const mine = p.side === "mine";
  const face = !!p.name && !p.compact && <div className="w-7 shrink-0">{!p.tight && <Face name={p.name} animal={p.animal} />}</div>;
  return (
    <li id={p.id === undefined ? undefined : msgDomId(p.id)} className={cn("flex min-w-0 gap-2", mine ? "justify-end" : "justify-start", p.tight ? "mt-0.5" : "mt-3")}>
      {!mine && face}
      <div className={cn("flex max-w-[88%] min-w-0 flex-col gap-1 sm:max-w-[70%]", mine ? "items-end" : "items-start")}>
        {face && !p.tight &&<p className="max-w-full truncate px-1 text-xs font-medium text-muted-foreground">{p.name}</p>}
        <div data-companion-row="" className={cn(
          "max-w-full min-w-0 rounded-2xl px-3 py-1.5 text-sm shadow-xs [overflow-wrap:anywhere]",
          mine ? "bg-primary text-primary-foreground [&_a]:underline [&_blockquote]:text-inherit [&_code]:bg-background/20 [&_div:has(>pre)]:bg-card [&_div:has(>pre)]:text-card-foreground" : "border bg-card text-card-foreground",
          p.tail && (mine ? "rounded-br-md" : "rounded-bl-md"),
          p.status === "failed" && "bg-tone-danger-bg text-tone-danger-fg",
          p.flash && "ring-2 ring-ring ring-offset-2 ring-offset-background",
        )}>
          {p.children}
          {p.text && (p.compact ? <p className="line-clamp-2 text-xs whitespace-pre-wrap">{p.text.replace(/\*\*|`/g, "")}</p>
            : p.q?.trim() ? <p className="whitespace-pre-wrap"><Marked text={p.text} q={p.q} /></p>
            : <div className="flex min-w-0 flex-col [&_blockquote]:my-1 [&_hr]:my-1 [&_pre]:max-w-full"><Markdown text={keepBreaks(p.text)} links={p.trusted === true} /></div>)}
          {p.footer}
          <span className="mt-0.5 flex items-center justify-end gap-1 text-[11px] leading-4 tabular-nums opacity-70">
            {p.automatic && <span>{SAY().automatic}</span>}
            {p.note && <span>{p.note} ·</span>}
            <time dateTime={p.at}>{timeLabel(p.at)}</time>
            {p.status && <Status status={p.status} />}
          </span>
        </div>
        {p.action && <div className="w-full min-w-0">{p.action}</div>}
      </div>
      {mine && face}
    </li>
  );
}
