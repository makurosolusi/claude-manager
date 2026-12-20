import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { cn } from "@/lib/cn.ts";
import { conversationHref, type Conversation } from "@/lib/inbox.conversations.ts";

const ROW = "focus-ring flex min-h-11 items-center gap-3 px-3 py-2 hover:bg-accent/50 aria-[current=true]:bg-accent";

/** One conversation: an initial, the title and when it last moved, the unread and review marks. No message text: the list never shows it. */
function Row({ c, current }: { c: Conversation; current: boolean }) {
  return (
    <li>
      <a href={conversationHref(c.id)} aria-current={current ? "true" : undefined} className={ROW}>
        <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-semibold text-muted-foreground">{(c.title.trim().charAt(0) || "?").toUpperCase()}</span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className={cn("min-w-0 flex-1 truncate text-sm", c.unread > 0 ? "font-semibold" : "font-medium")}>{c.title}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{c.lastAt === null ? null : <RelativeTime iso={new Date(c.lastAt).toISOString()} />}</span>
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span className="min-w-0 truncate">{c.detail}</span>
            {c.waiting > 0 && <ToneBadge tone="warning">Waits for review</ToneBadge>}
            {c.muted && <span>Muted</span>}
            {c.paused && <span>Paused</span>}
          </span>
        </span>
        {c.unread > 0 && (
          <span aria-label={`${c.unread} unread`} className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-medium text-primary-foreground">{c.unread}</span>
        )}
      </a>
    </li>
  );
}

/** The conversation list: newest first, the open one marked with `aria-current`. */
export function InboxList({ items, current }: { items: readonly Conversation[]; current?: string }) {
  return (
    <ul aria-label="Conversations" className="divide-y overflow-hidden rounded-lg border">
      {items.map((c) => <Row key={c.id} c={c} current={c.id === current} />)}
    </ul>
  );
}
